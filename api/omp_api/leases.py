"""GPU leases: one per user, a global cap, dead-worker detection, billing helpers."""

import logging

from . import db
from .util import ApiError, client, env, env_int, iso, new_id, now

log = logging.getLogger(__name__)

LIVE = ("starting", "ready")
DEAD_AFTER = 120
# ECS may need minutes to place a GPU task before the worker can write anything.
STARTING_GRACE = 900
COUNT = ("LEASES", "COUNT")
# Credits per second by worker device; prices are set so both earn a little over AWS cost.
RATES = {"cpu": 2, "gpu": 3}


def device():
    return "gpu" if env("OMP_DEVICE", "cpu").startswith(("cuda", "gpu")) else "cpu"


def per_second():
    return env_int("OMP_CREDITS_PER_SECOND", RATES[device()])


PUBLIC = ("lease_id", "status", "created", "ready_at", "billed_until", "last_active")
PUBLIC += ("ended", "reason", "stop", "stage")


def summary(lease):
    if not lease:
        return None
    return {k: lease[k] for k in PUBLIC if k in lease}


def is_dead(lease, t=None):
    if lease.get("status") not in LIVE:
        return False
    ready = lease["status"] == "ready"
    keys = ("ready_at", "last_active", "billed_until") if ready else ("created", "last_active")
    heard = ready or (lease.get("last_active") or 0) > (lease.get("created") or 0)
    last = max(lease.get(k) or 0 for k in keys)
    return (t or now()) - last > (DEAD_AFTER if heard else STARTING_GRACE)


def end(uid, lease_id, reason, used=0):
    """End a live lease once and release its slot; `used` credits go to a usage ledger entry."""
    t = now()
    items = [
        db.tx_update(
            f"USER#{uid}",
            "LEASE",
            "SET #s = :ended, ended = :t, reason = :r",
            {":ended": "ended", ":t": t, ":r": reason, ":lid": lease_id, ":a": "starting"}
            | {":b": "ready"},
            {"#s": "status"},
            "lease_id = :lid AND #s IN (:a, :b)",
        ),
        db.tx_update(*COUNT, "ADD active :m", {":m": -1, ":z": 0}, cond="active > :z"),
    ]
    if used:
        items.append(ledger_put(uid, "usage", -used, lease_id, t))
    codes = db.transact(items)
    if codes and codes[0] != "ConditionalCheckFailed" and codes[1] == "ConditionalCheckFailed":
        # The pool count is already zero: end the lease without taking it below zero.
        codes = db.transact(items[:1] + items[2:])
    return codes is None


def ledger_put(uid, kind, credits, ref, t=None):
    item = {"PK": f"USER#{uid}", "SK": f"LEDGER#{iso()}#{new_id('')}"}
    item |= {"kind": kind, "credits": credits, "ref": ref, "created": t or now()}
    return db.tx_put(item)


def current(uid):
    """The user's lease item, after ending it if its worker is dead."""
    lease = db.get(f"USER#{uid}", "LEASE")
    if lease and is_dead(lease):
        end(uid, lease["lease_id"], "dead")
        lease = db.get(f"USER#{uid}", "LEASE")
    return lease


def reap_dead():
    """End every dead lease in the table. Only runs when the pool looks full."""
    found = db.scan(
        "SK = :sk AND #s IN (:a, :b)",
        {"#s": "status"},
        {":sk": "LEASE", ":a": "starting", ":b": "ready"},
    )
    ended = 0
    for lease in found:
        if is_dead(lease):
            ended += end(lease["PK"].removeprefix("USER#"), lease["lease_id"], "dead")
    return ended


def acquire(uid):
    """The user's live lease, or a new one if the pool has room (else 429)."""
    for _ in range(4):
        lease = current(uid)
        if lease and lease.get("status") in LIVE:
            return lease
        t = now()
        lease = {"PK": f"USER#{uid}", "SK": "LEASE", "lease_id": new_id("l_")}
        lease |= {"status": "starting", "created": t, "last_active": t, "task_arn": ""}
        codes = db.transact(
            [
                db.tx_update(
                    *COUNT,
                    "ADD active :one",
                    {":one": 1, ":max": env_int("OMP_MAX_LEASES", 2)},
                    cond="attribute_not_exists(active) OR active < :max",
                ),
                db.tx_put(
                    lease,
                    "attribute_not_exists(PK) OR NOT #s IN (:a, :b)",
                    {"#s": "status"},
                    {":a": "starting", ":b": "ready"},
                ),
            ]
        )
        if codes is None:
            return launch(uid, lease)
        pool_full = codes[0] == "ConditionalCheckFailed" and codes[1] != "ConditionalCheckFailed"
        if pool_full and not reap_dead():
            raise ApiError(429, "all workers are busy, try again later", {"Retry-After": "60"})
    raise ApiError(503, "busy, try again", {"Retry-After": "2"})


def launch(uid, lease):
    if env("OMP_WORKER_LAUNCH", "none") != "ecs":
        return lease
    args = {
        "cluster": env("OMP_ECS_CLUSTER"),
        "taskDefinition": env("OMP_ECS_TASK_DEFINITION"),
        "count": 1,
        "overrides": {
            "containerOverrides": [
                {
                    "name": "worker",
                    "environment": [
                        {"name": "OMP_LEASE_ID", "value": lease["lease_id"]},
                        {"name": "OMP_USER_ID", "value": uid},
                    ],
                }
            ]
        },
    }
    if env("OMP_ECS_CAPACITY_PROVIDER"):
        args["capacityProviderStrategy"] = [{"capacityProvider": env("OMP_ECS_CAPACITY_PROVIDER")}]
    try:
        r = client("ecs").run_task(**args)
        arn = r["tasks"][0]["taskArn"] if r.get("tasks") else ""
    except Exception:
        log.exception("run_task failed")
        arn = ""
    if not arn:
        end(uid, lease["lease_id"], "launch_failed")
        raise ApiError(503, "could not start a GPU, try again later", {"Retry-After": "60"})
    vals = {":lid": lease["lease_id"]}
    db.set_fields(f"USER#{uid}", "LEASE", {"task_arn": arn}, "lease_id = :lid", values=vals)
    return lease | {"task_arn": arn}


def stop(uid):
    """Ask the worker to stop; a lease that never became ready is ended here."""
    lease = current(uid)
    if not lease or lease.get("status") not in LIVE:
        return lease
    cond = "lease_id = :lid AND #s = :ready"
    vals = {":lid": lease["lease_id"], ":ready": "ready"}
    if lease["status"] == "ready":
        db.set_fields(f"USER#{uid}", "LEASE", {"stop": True}, cond, {"#s": "status"}, vals)
    elif end(uid, lease["lease_id"], "stopped") and lease.get("task_arn"):
        try:
            client("ecs").stop_task(cluster=env("OMP_ECS_CLUSTER"), task=lease["task_arn"])
        except Exception:
            log.exception("stop_task failed")
    return db.get(f"USER#{uid}", "LEASE")


def bill(uid, lease_id, billed_until, t=None, rate=None):
    """Worker side: charge whole seconds since billed_until in one conditional transaction.

    Returns (charged credits, new billed_until, out_of_credits).
    """
    t = t or now()
    rate = rate or per_second()
    secs = t - billed_until
    if secs <= 0:
        return 0, billed_until, False
    out = False
    for _ in range(3):
        amount = secs * rate
        codes = db.transact(
            [
                db.tx_update(
                    f"USER#{uid}",
                    "PROFILE",
                    "SET credits = credits - :amt",
                    {":amt": amount},
                    cond="credits >= :amt",
                ),
                db.tx_update(
                    f"USER#{uid}",
                    "LEASE",
                    "SET billed_until = :new",
                    {":new": billed_until + secs, ":old": billed_until, ":lid": lease_id},
                    cond="lease_id = :lid AND billed_until = :old",
                ),
            ]
        )
        if codes is None:
            return amount, billed_until + secs, out
        if codes[1] == "ConditionalCheckFailed":
            raise RuntimeError("lease changed under the worker")
        profile = db.get(f"USER#{uid}", "PROFILE") or {}
        secs = min(secs, max(0, int(profile.get("credits", 0)) // rate))
        out = True
        if secs == 0:
            return 0, billed_until, True
    return 0, billed_until, True
