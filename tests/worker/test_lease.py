"""Lease lifecycle and billing with a fake clock and a fake model (no torch work)."""

import os
import threading
import time
from types import SimpleNamespace

import boto3
from omp_worker import Worker
from worker_helpers import Env


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


def fake_worker(store, clock, loads=None):
    def loader(model_id, device):
        if loads is not None:
            loads.append(model_id)
        return SimpleNamespace(id=model_id)

    return Worker(
        store=store, clock=clock, tick_every=None, poll=0.01, first_job_wait=0, loader=loader
    )


def start(w, env, clock, load_s=60):
    """What serve() does up to ready, with `load_s` seconds of loading."""
    env.lease(created=int(clock.t) - 100)
    w.reset_lease(env.uid, env.lease_id)
    w.created = env.lease_item()["created"]
    w.touch()
    assert env.lease_item()["last_active"] == int(clock.t)
    clock.t += load_s
    w.load("inkling-2-mini")
    assert env.lease_item()["stage"] == "load"
    w.adopt()
    lease = env.lease_item()
    assert lease["status"] == "ready"
    assert lease["ready_at"] == lease["billed_until"] == int(clock.t)


def test_billing_until_credits_run_out(store):
    env, clock = Env(store, credits=100), Clock()
    w = fake_worker(store, clock)
    start(w, env, clock)  # 60 s of loading are not billed
    clock.t += 15
    w.tick()
    assert env.profile()["credits"] == 85
    assert env.lease_item()["billed_until"] == env.lease_item()["last_active"] == 1075
    clock.t += 25.7  # whole seconds only
    w.tick()
    assert env.profile()["credits"] == 60 and env.lease_item()["billed_until"] == 1100
    assert w.reason is None
    clock.t += 100
    w.tick()
    assert w.reason == "credits"
    assert env.profile()["credits"] == 0
    w.finish()
    lease = env.lease_item()
    assert (lease["status"], lease["reason"], lease["ended"]) == ("ended", "credits", 1200)
    assert env.count() == 0
    [entry] = env.ledger()
    assert (entry["kind"], entry["credits"], entry["ref"]) == ("usage", -100, env.lease_id)
    assert entry["SK"].startswith("LEDGER#1970-01-01T00:20:00.700Z#")


def test_rate_and_remainder(store):
    env, clock = Env(store, credits=1000), Clock()
    w = fake_worker(store, clock)
    w.rate = 3
    start(w, env, clock)
    clock.t += 10
    w.tick()
    assert env.profile()["credits"] == 970
    clock.t += 4
    w.reason = "stopped"
    w.finish()  # bills the remainder
    assert env.profile()["credits"] == 958
    assert [e["credits"] for e in env.ledger()] == [-42]


def test_idle_timeout(store):
    env, clock = Env(store, idle=30), Clock()
    w = fake_worker(store, clock)
    start(w, env, clock)
    clock.t += 20
    w.tick()
    assert w.reason is None
    w.busy = True  # a running job is never idle
    clock.t += 20
    w.tick()
    assert w.reason is None
    w.busy, w.last_job_end = False, int(clock.t) - 5
    w.tick()
    assert w.reason is None
    clock.t += 25
    w.tick()
    assert w.reason == "idle"
    w.finish()
    assert env.lease_item()["reason"] == "idle"
    assert env.profile()["credits"] == 100_000 - 65


def test_stop_flag(store):
    env, clock = Env(store), Clock()
    w = fake_worker(store, clock)
    start(w, env, clock)
    store.set(f"USER#{env.uid}", "LEASE", {"stop": True})
    clock.t += 3
    w.tick()
    assert w.reason == "stopped"
    w.finish()
    assert env.lease_item()["status"] == "ended" and env.lease_item()["reason"] == "stopped"


def test_count_never_negative(store):
    env, clock = Env(store), Clock()
    w = fake_worker(store, clock)
    start(w, env, clock)
    store.put({"PK": "LEASES", "SK": "COUNT", "active": 0})
    clock.t += 5
    w.reason = "stopped"
    w.finish()
    assert env.count() == 0
    assert env.lease_item()["status"] == "ended"
    assert [e["credits"] for e in env.ledger()] == [-5]


def test_lease_ended_elsewhere(store):
    env, clock = Env(store), Clock()
    w = fake_worker(store, clock)
    start(w, env, clock)
    clock.t += 15
    w.tick()
    store.set(f"USER#{env.uid}", "LEASE", {"status": "ended", "reason": "dead"})
    store.put({"PK": "LEASES", "SK": "COUNT", "active": 0})
    clock.t += 15
    w.tick()
    assert w.reason == "gone"
    w.finish()
    assert env.lease_item()["reason"] == "dead"
    assert [e["credits"] for e in env.ledger()] == [-15]


def test_adopt_only_a_starting_lease(store):
    env, clock = Env(store), Clock()
    w = fake_worker(store, clock)
    env.lease()
    store.set(f"USER#{env.uid}", "LEASE", {"status": "ended"})
    assert w.serve(env.uid, env.lease_id) is None
    assert env.lease_item()["status"] == "ended"


def test_models_load_lazily(store):
    loads = []
    w = fake_worker(store, Clock(), loads)
    w.load("inkling-2-mini")
    w.applied = "abc"
    w.load("inkling-2-mini")
    assert loads == ["inkling-2-mini"] and w.applied == "abc"
    w.load("caveling-2-mini")
    assert loads == ["inkling-2-mini", "caveling-2-mini"] and w.applied == "base"


def test_local_mode_adopts_and_waits_again(store):
    for lease in store.scan(
        "SK = :sk AND #s = :st", {"#s": "status"}, {":sk": "LEASE", ":st": "starting"}
    ):
        store.set(lease["PK"], "LEASE", {"status": "ended"})
    env = Env(store)
    env.lease()
    w = Worker(
        store=store,
        tick_every=0.1,
        poll=0.02,
        first_job_wait=0.1,
        loader=lambda i, d: SimpleNamespace(id=i),
    )
    t = threading.Thread(target=w.run_forever, daemon=True)
    t.start()
    deadline = time.time() + 20
    while env.lease_item()["status"] != "ready" and time.time() < deadline:
        time.sleep(0.05)
    assert env.lease_item()["status"] == "ready"
    store.set(f"USER#{env.uid}", "LEASE", {"stop": True})
    while env.lease_item()["status"] != "ended" and time.time() < deadline:
        time.sleep(0.05)
    assert env.lease_item()["reason"] == "stopped" and env.count() == 0
    assert t.is_alive()  # back to waiting
    w.stop()
    t.join(5)
    assert not t.is_alive()


def test_hf_token_from_secret(store, monkeypatch):
    sm = boto3.client("secretsmanager")
    name = "omp-worker-tests"
    try:
        sm.create_secret(Name=name, SecretString='{"hf_token": "hf_test"}')
    except sm.exceptions.ResourceExistsException:
        sm.put_secret_value(SecretId=name, SecretString='{"hf_token": "hf_test"}')
    monkeypatch.setenv("OMP_SECRETS_ID", name)
    monkeypatch.delenv("HF_TOKEN", raising=False)
    fake_worker(store, Clock()).hf_token()
    assert os.environ["HF_TOKEN"] == "hf_test"


def test_stop_flag_does_not_wait_for_the_tick(store):
    env = Env(store)
    env.lease()
    w = Worker(
        store=store,
        tick_every=60,
        poll=0.02,
        first_job_wait=0,
        loader=lambda i, d: SimpleNamespace(id=i),
    )
    t = threading.Thread(target=w.serve, args=(env.uid, env.lease_id), daemon=True)
    t.start()
    deadline = time.time() + 20
    while env.lease_item()["status"] != "ready" and time.time() < deadline:
        time.sleep(0.05)
    asked = time.time()
    store.set(f"USER#{env.uid}", "LEASE", {"stop": True})
    t.join(70)
    assert env.lease_item()["reason"] == "stopped"
    assert time.time() - asked < 5
