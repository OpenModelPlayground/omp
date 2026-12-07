"""Jobs, leases, credits and the fake worker."""

import ssl
import time
import urllib.request

import boto3
import omp_stack
from api_helpers import run_parallel, sign_up
from omp_api import db, leases

CHAT = {"messages": [{"role": "user", "content": "hello"}], "stack": ""}


def stack_with(probe):
    return f"""version = 1
model = "inkling-2-mini"

[[edit]]
id = "e1"
type = "direction"
probe = "{probe}"
mode = "remove"
strength = 1.0
layers = [1, 2]
"""


def wait_job(api, job_id, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = api.get(f"/v1/jobs/{job_id}")
        assert r.status == 200, r
        if r["status"] in ("done", "error"):
            return r.body
        time.sleep(0.3)
    raise AssertionError(f"job {job_id} did not finish: {r.body}")


def start(api, pid, kind, data):
    return api.post(f"/v1/projects/{pid}/jobs", {"kind": kind, "input": data})


def pool():
    return (db.get("LEASES", "COUNT") or {}).get("active", 0)


def test_job_lifecycle(emu, user, project, workers):
    api, pid = user.api, project["id"]
    probe = api.post(
        f"/v1/projects/{pid}/probes", {"name": "p", "positive": ["a"], "negative": ["b"]}
    ).body
    r = start(api, pid, "probe", {"probe_id": probe["id"]})
    assert r.status == 201 and r["status"] == "queued" and r["lease"]["status"] == "starting"
    assert api.get("/v1/me")["lease"]["status"] == "starting"
    worker = workers(user.uid)
    job = wait_job(api, r["job_id"])
    assert job["status"] == "done" and len(job["result"]["separation"]) == 4
    assert api.get("/v1/lease")["lease"]["status"] == "ready"
    stored = api.get(f"/v1/projects/{pid}/probes")["probes"][0]
    assert stored["status"] == "ready" and stored["separation"] == job["result"]["separation"]

    stack = stack_with(probe["id"])
    results = {}
    for kind, data in [
        ("humps", {"probe_id": probe["id"], "stack": stack}),
        ("chat", CHAT | {"stack": stack, "max_tokens": 16}),
        ("chat", CHAT | {"compare": True}),
        ("agent", CHAT),
        ("tune", {"stack": stack, "edit_id": "e1", "method": "sweep", "trials": 8}),
        ("export", {"stack": stack, "name": "my export"}),
    ]:
        r = start(api, pid, kind, data)
        assert r.status == 201, (kind, r)
        results[kind] = wait_job(api, r["job_id"])
        assert results[kind]["status"] == "done", results[kind]
        assert results[kind]["kind"] == kind
    assert results["chat"]["result"]["original"] == "echo: hello"
    assert results["agent"]["result"]["steps"]
    assert results["tune"]["result"]["front"]
    assert "hist" in results["humps"]["result"]

    # Bench: first run computes, the same stack later comes from the cache without a job.
    r = start(api, pid, "bench", {"tier": "instant", "stack": stack})
    assert r.status == 201
    bench = wait_job(api, r["job_id"])
    fp = api.get(f"/v1/projects/{pid}")["fp"]
    api.patch(f"/v1/projects/{pid}", {"stack": stack})
    assert api.get(f"/v1/projects/{pid}")["fp"] != fp
    fp = api.get(f"/v1/projects/{pid}")["fp"]
    jobs_before = len(worker.done_jobs)
    renamed = stack.replace('id = "e1"', 'id = "renamed"')
    r = start(api, pid, "bench", {"tier": "instant", "stack": renamed})
    assert r.status == 200 and r.body == {"cached": True, "result": bench["result"]}
    assert len(worker.done_jobs) == jobs_before
    assert start(api, pid, "bench", {"tier": "quick", "stack": stack}).status == 201
    res = api.get(f"/v1/projects/{pid}/results?fp={fp}")
    assert res["results"][0]["tier"] == "instant"
    assert res["results"][0]["result"] == bench["result"]
    assert api.get(f"/v1/projects/{pid}/results?fp=bad").status == 400

    # Exports: list, serve on/off, download links, delete.
    xid = results["export"]["result"]["export_id"]
    exports = api.get(f"/v1/projects/{pid}/exports")["exports"]
    assert [x["id"] for x in exports] == [xid] and exports[0]["served"] is False
    assert api.patch(f"/v1/projects/{pid}/exports/{xid}", {"served": True})["served"] is True
    files = api.get(f"/v1/projects/{pid}/exports/{xid}/files")
    assert files["expires_in"] == 900
    assert sorted(f["name"] for f in files["files"]) == ["manifest.json", "stack.toml"]
    ctx = ssl.create_default_context(cafile=emu["ca_bundle"])
    url = next(f["url"] for f in files["files"] if f["name"] == "stack.toml")
    assert "X-Amz-Expires=900" in url
    with urllib.request.urlopen(url, context=ctx) as body:
        assert body.read().decode() == omp_stack.dump(omp_stack.parse(stack))
    prefix = exports[0]["prefix"]
    assert api.delete(f"/v1/projects/{pid}/exports/{xid}").status == 200
    assert api.get(f"/v1/projects/{pid}/exports")["exports"] == []
    s3 = boto3.client("s3")
    assert s3.list_objects_v2(Bucket=emu["bucket"], Prefix=prefix).get("KeyCount", 0) == 0


def test_bad_job_inputs(user, project):
    api, pid = user.api, project["id"]
    cases = [
        ("probe", {"probe_id": "pr_missing"}),
        ("chat", {"messages": [], "stack": ""}),
        ("chat", CHAT | {"max_tokens": 5000}),
        ("agent", CHAT | {"max_tokens": 5000}),
        ("chat", CHAT | {"stack": stack_with("pr_missing")}),
        ("bench", {"tier": "custom", "stack": ""}),
        ("tune", {"stack": stack_with("gallery:refusal"), "edit_id": "e9", "method": "tpe"}),
        ("tune", {"stack": stack_with("gallery:refusal"), "edit_id": "e1", "method": "tpe"}),
        ("teleport", {}),
    ]
    for kind, data in cases:
        r = start(api, pid, kind, data)
        assert r.status == 400, (kind, r)
    assert api.get("/v1/lease")["lease"] is None


def test_cancel_and_stop_starting_lease(user, project):
    api, pid = user.api, project["id"]
    job = start(api, pid, "chat", CHAT).body
    assert pool() == 1
    r = api.delete(f"/v1/jobs/{job['job_id']}")
    assert r.status == 200 and r["status"] == "error" and r["error"] == "cancelled"
    r = api.delete("/v1/lease")
    assert r["lease"]["status"] == "ended" and r["lease"]["reason"] == "stopped"
    assert pool() == 0
    assert api.get("/v1/lease")["lease"]["status"] == "ended"
    # A queued job whose lease ended reads as failed.
    job = start(api, pid, "chat", CHAT).body
    api.delete("/v1/lease")
    assert api.get(f"/v1/jobs/{job['job_id']}")["status"] == "error"


def test_stop_ready_lease_bills_usage(user, project, workers):
    api, pid = user.api, project["id"]
    assert start(api, pid, "chat", CHAT).status == 201
    w = workers(user.uid, bill_every=1)
    deadline = time.time() + 10
    while api.get("/v1/lease")["lease"]["status"] != "ready" and time.time() < deadline:
        time.sleep(0.2)
    time.sleep(2.5)
    r = api.delete("/v1/lease")
    assert r["lease"]["stop"] is True
    w.join(10)
    assert w.reason == "stopped"
    lease = api.get("/v1/lease")["lease"]
    assert lease["status"] == "ended" and lease["reason"] == "stopped"
    credits = api.get("/v1/credits")
    used = 600 - credits["credits"]
    assert used >= 2 and used == w.used
    usage = [e for e in credits["ledger"] if e["kind"] == "usage"]
    assert usage == [
        {"kind": "usage", "credits": -used, "ref": lease["lease_id"]}
        | {"created": usage[0]["created"]}
    ]
    assert pool() == 0


def test_worker_ends_lease_when_credits_run_out(user, project, workers):
    api, pid = user.api, project["id"]
    db.set_fields(f"USER#{user.uid}", "PROFILE", {"credits": 2})
    assert start(api, pid, "chat", CHAT).status == 201
    w = workers(user.uid, bill_every=1)
    w.join(15)
    assert w.reason == "credits"
    assert api.get("/v1/me")["credits"] == 0
    assert api.get("/v1/lease")["lease"]["reason"] == "credits"
    r = start(api, pid, "chat", CHAT)
    assert r.status == 402 and r.body == {"error": "out of credits"}
    assert pool() == 0


def test_no_credits_402_but_cache_still_served(user, project, workers):
    api, pid = user.api, project["id"]
    stack = stack_with("gallery:refusal")
    r = start(api, pid, "bench", {"tier": "quick", "stack": stack})
    workers(user.uid)
    wait_job(api, r["job_id"])
    api.delete("/v1/lease")
    db.set_fields(f"USER#{user.uid}", "PROFILE", {"credits": 0})
    assert start(api, pid, "chat", CHAT).status == 402
    assert start(api, pid, "bench", {"tier": "quick", "stack": stack})["cached"] is True


def test_start_lease_without_a_job(emu, user, workers):
    api = user.api
    r = api.post("/v1/lease")
    assert r.status == 200 and r["lease"]["status"] == "starting"
    assert api.post("/v1/lease")["lease"]["lease_id"] == r["lease"]["lease_id"]
    assert pool() == 1
    workers(user.uid)
    deadline = time.time() + 10
    while api.get("/v1/lease")["lease"]["status"] != "ready" and time.time() < deadline:
        time.sleep(0.3)
    assert api.post("/v1/lease")["lease"]["status"] == "ready"
    others = [sign_up(emu) for _ in range(2)]
    assert others[0].api.post("/v1/lease").status == 200
    assert others[1].api.post("/v1/lease").status == 429
    db.set_fields(f"USER#{others[1].uid}", "PROFILE", {"credits": 0})
    assert others[1].api.post("/v1/lease").status == 402


def test_pool_count_never_below_zero(user):
    api = user.api
    assert api.post("/v1/lease").status == 200
    db.put({"PK": "LEASES", "SK": "COUNT", "active": 0})
    r = api.delete("/v1/lease")
    assert r["lease"]["status"] == "ended" and pool() == 0


def test_one_lease_per_user_under_concurrency(user, project):
    api, pid = user.api, project["id"]
    out = run_parallel([lambda: start(api, pid, "chat", CHAT) for _ in range(6)])
    assert all(r.status == 201 for r in out), out
    assert len({r["job_id"].split(".")[0] for r in out}) == 1
    assert len({r["job_id"] for r in out}) == 6
    assert pool() == 1


def test_lease_cap_and_dead_lease_recovery(emu, user, project):
    others = [sign_up(emu) for _ in range(2)]
    pids = []
    for o in others:
        o.api.get("/v1/me")
        pids.append(o.api.post("/v1/projects", {"name": "x", "model": "inkling-2-mini"})["id"])
    assert start(others[0].api, pids[0], "chat", CHAT).status == 201
    assert start(others[1].api, pids[1], "chat", CHAT).status == 201
    r = start(user.api, project["id"], "chat", CHAT)
    assert r.status == 429 and r.headers.get("retry-after")
    assert user.api.get("/v1/lease")["lease"] is None

    # The first worker went silent long ago: the next request reclaims its slot.
    old = int(time.time()) - 1000
    db.set_fields(
        f"USER#{others[0].uid}",
        "LEASE",
        {"status": "ready", "ready_at": old, "billed_until": old, "last_active": old},
    )
    r = start(user.api, project["id"], "chat", CHAT)
    assert r.status == 201, r
    lease = others[0].api.get("/v1/lease")["lease"]
    assert lease["status"] == "ended" and lease["reason"] == "dead"
    assert pool() == 2

    # A ready lease that stopped billing 2+ minutes ago is ended when its owner looks.
    t = int(time.time()) - 130
    db.set_fields(
        f"USER#{others[1].uid}",
        "LEASE",
        {"status": "ready", "ready_at": t, "billed_until": t, "last_active": t},
    )
    assert others[1].api.get("/v1/me")["lease"]["reason"] == "dead"
    assert pool() == 1


def test_billing_never_goes_negative(user):
    uid = user.uid
    db.set_fields(f"USER#{uid}", "PROFILE", {"credits": 10})

    def spend():
        return db.update(
            f"USER#{uid}", "PROFILE", "SET credits = credits - :a", {":a": 3}, cond="credits >= :a"
        )

    out = run_parallel([spend for _ in range(8)])
    assert sum(1 for r in out if r) == 3
    assert db.get(f"USER#{uid}", "PROFILE")["credits"] == 1

    # The worker's billing transaction: one period is billed once, partial when credits run out.
    t0 = int(time.time()) - 5
    db.put(
        {"PK": f"USER#{uid}", "SK": "LEASE", "lease_id": "l_test", "status": "ready"}
        | {"created": t0, "ready_at": t0, "billed_until": t0, "last_active": t0}
    )
    db.set_fields(f"USER#{uid}", "PROFILE", {"credits": 100})

    def bill():
        try:
            return leases.bill(uid, "l_test", t0, t0 + 3, rate=1)
        except RuntimeError:
            return None

    out = run_parallel([bill for _ in range(6)])
    assert [r for r in out if r] == [(3, t0 + 3, False)]
    assert db.get(f"USER#{uid}", "PROFILE")["credits"] == 97
    db.set_fields(f"USER#{uid}", "PROFILE", {"credits": 2})
    assert leases.bill(uid, "l_test", t0 + 3, t0 + 10, rate=1) == (2, t0 + 5, True)
    assert db.get(f"USER#{uid}", "PROFILE")["credits"] == 0
    assert leases.bill(uid, "l_test", t0 + 5, t0 + 10, rate=1) == (0, t0 + 5, True)
    db.delete(f"USER#{uid}", "LEASE")
