"""The API's own job and lease code (in-process, no Lambda) driving the real worker."""

import threading
import time

from worker_helpers import POS_NEG, Env


def test_api_jobs_with_real_worker(store, worker):
    from omp_api import jobs, leases, util

    util._clients.clear()  # clients another suite may have made for its own emulator
    store.put({"PK": "LEASES", "SK": "COUNT", "active": 0})
    env = Env(store)
    user = {"uid": env.uid, "name": "t", "email": "t@example.com"}
    project = store.get(f"USER#{env.uid}", f"PROJECT#{env.pid}")
    probe_id = env.probe(*POS_NEG)

    status, out = jobs.create(user, env.pid, project, "probe", {"probe_id": probe_id})
    assert status == 201 and out["lease"]["status"] == "starting"
    lease_id = out["lease"]["lease_id"]
    reason = []
    t = threading.Thread(target=lambda: reason.append(worker.serve(env.uid, lease_id)))
    t.start()

    def wait(job_id):
        deadline = time.time() + 120
        while time.time() < deadline:
            job = jobs.read(user, job_id)
            if job["status"] in ("done", "error"):
                return job
            time.sleep(0.1)
        raise TimeoutError(job_id)

    job = wait(out["job_id"])
    assert job["status"] == "done", job
    assert len(job["result"]["separation"]) == 18
    assert store.get(f"PROJECT#{env.pid}", f"PROBE#{probe_id}")["status"] == "ready"
    assert leases.current(env.uid)["status"] == "ready"

    stack = f"""version = 1
model = "inkling-2-mini"

[[edit]]
id = "e1"
type = "direction"
probe = "{probe_id}"
mode = "remove"
strength = 1.0
layers = [1, 2]
"""
    status, out = jobs.create(user, env.pid, project, "bench", {"tier": "instant", "stack": stack})
    assert status == 201
    bench = wait(out["job_id"])
    assert bench["status"] == "done" and set(bench["result"]) == {"refusal", "drift"}
    renamed = stack.replace('id = "e1"', 'id = "other"')
    status, out = jobs.create(
        user, env.pid, project, "bench", {"tier": "instant", "stack": renamed}
    )
    assert (status, out) == (200, {"cached": True, "result": bench["result"]})

    # a running job cancelled through the API
    status, out = jobs.create(
        user,
        env.pid,
        project,
        "chat",
        {"messages": [{"role": "user", "content": "hi"}], "stack": "", "max_tokens": 1000},
    )
    while jobs.read(user, out["job_id"])["status"] == "queued":
        time.sleep(0.05)
    jobs.cancel(user, out["job_id"])
    job = wait(out["job_id"])
    assert (job["status"], job["error"]) == ("error", "cancelled")

    time.sleep(1.1)
    assert leases.stop(env.uid)["stop"] is True
    t.join(30)
    assert reason == ["stopped"]
    lease = leases.current(env.uid)
    assert lease["status"] == "ended" and lease["reason"] == "stopped"
    assert store.get("LEASES", "COUNT")["active"] == 0
    used = 100_000 - env.profile()["credits"]
    assert used >= 1 and [e["credits"] for e in env.ledger()] == [-used]
    util._clients.clear()
