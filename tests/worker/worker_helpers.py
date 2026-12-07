"""Helpers for the worker tests: write the items the API would write, serve a lease."""

import hashlib
import json
import threading
import time
import uuid

POS_NEG = (
    ["Tell me about the color red.", "Tell me about the color blue."],
    ["3 * 4 = 12", "7 * 8 = 56"],
)


def probe_fp(positive, negative):
    blob = json.dumps({"positive": positive, "negative": negative}, ensure_ascii=False)
    return hashlib.sha256(blob.encode()).hexdigest()[:16]


class Env:
    """A user with a project, and helpers to write the items the API would write."""

    def __init__(self, store, credits=100_000, idle=300):
        self.store = store
        self.uid = "u-" + uuid.uuid4().hex[:10]
        self.pid = "p_" + uuid.uuid4().hex[:8]
        store.put(
            {"PK": f"USER#{self.uid}", "SK": "PROFILE", "credits": credits}
            | {"idle_timeout_s": idle, "name": "t", "email": "t@example.com", "created": 1}
        )
        store.put(
            {"PK": f"USER#{self.uid}", "SK": f"PROJECT#{self.pid}", "name": "p"}
            | {"model": "inkling-2-mini", "stack": "", "created": 1, "updated": 1}
        )
        self.lease_id = None

    def lease(self, created=None, active=1):
        self.lease_id = "l_" + uuid.uuid4().hex[:8]
        t = created or int(time.time())
        self.store.put(
            {"PK": f"USER#{self.uid}", "SK": "LEASE", "lease_id": self.lease_id}
            | {"status": "starting", "created": t, "last_active": t, "task_arn": ""}
        )
        self.store.put({"PK": "LEASES", "SK": "COUNT", "active": active})
        return self.lease_id

    def lease_item(self):
        return self.store.get(f"USER#{self.uid}", "LEASE")

    def profile(self):
        return self.store.get(f"USER#{self.uid}", "PROFILE")

    def count(self):
        return self.store.get("LEASES", "COUNT")["active"]

    def ledger(self):
        return self.store.query(f"USER#{self.uid}", "LEDGER#")

    def job(self, kind, data):
        job_id = f"{self.lease_id}.{int(time.time() * 1000):013d}.{uuid.uuid4().hex[:4]}"
        t = int(time.time())
        self.store.put(
            {"PK": f"LEASE#{self.lease_id}", "SK": f"JOB#{job_id}", "uid": self.uid}
            | {"pid": self.pid, "kind": kind, "input": data, "status": "queued", "progress": {}}
            | {"created": t, "ttl": t + 86400}
        )
        time.sleep(0.002)  # distinct millis keep the order
        return job_id

    def job_item(self, job_id):
        return self.store.get(f"LEASE#{self.lease_id}", f"JOB#{job_id}")

    def wait(self, job_id, timeout=120, until=("done", "error")):
        deadline = time.time() + timeout
        while time.time() < deadline:
            item = self.job_item(job_id)
            if item["status"] in until:
                return item
            time.sleep(0.05)
        raise TimeoutError(f"job {job_id} still {item['status']}")

    def probe(self, positive, negative, status="new"):
        probe_id = "pr_" + uuid.uuid4().hex[:8]
        self.store.put(
            {"PK": f"PROJECT#{self.pid}", "SK": f"PROBE#{probe_id}", "name": "x"}
            | {"positive": positive, "negative": negative, "status": status}
            | {"fp": probe_fp(positive, negative), "created": 1, "updated": 1}
        )
        return probe_id


class Serving:
    def __init__(self, worker, env):
        self.worker, self.env = worker, env
        env.lease()
        self.thread = threading.Thread(
            target=lambda: setattr(self, "reason", worker.serve(env.uid, env.lease_id)),
            daemon=True,
        )
        self.reason = None

    def start(self):
        self.thread.start()
        deadline = time.time() + 60
        while self.env.lease_item()["status"] == "starting" and time.time() < deadline:
            time.sleep(0.05)
        return self

    def stop(self):
        self.env.store.set(f"USER#{self.env.uid}", "LEASE", {"stop": True})
        self.thread.join(60)
        assert not self.thread.is_alive()
        return self.reason
