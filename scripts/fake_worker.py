"""Stand-in for the GPU worker (tests only): adopts a `starting` lease, marks it `ready`,
completes queued jobs with canned results, bills the lease and ends it, following the contract.

    .venv/bin/python scripts/fake_worker.py [--lease-id l_x --user-id UID] [--bill-every 15]

Without ids it waits for any `starting` lease. Table and bucket come from OMP_TABLE/OMP_BUCKET or
.dev/emulator.json.
"""

import argparse
import json
import os
import sys
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for _p in ("api", "shared"):
    if os.path.join(ROOT, _p) not in sys.path:
        sys.path.insert(0, os.path.join(ROOT, _p))

import omp_stack
from omp_api import db, jobs, leases
from omp_api.util import client, env, new_id, now

LAYERS = 4


def _hist(shift=0.0):
    pos = [max(0, 10 - abs(i - 20)) for i in range(32)]
    neg = [max(0, 10 - abs(i - 11)) for i in range(32)]
    return [{"lo": -1.0 + shift, "hi": 1.0 + shift, "pos": pos, "neg": neg} for _ in range(LAYERS)]


class FakeWorker(threading.Thread):
    def __init__(self, uid=None, lease_id=None, bill_every=15, poll=0.3, job_delay=0.0):
        super().__init__(daemon=True)
        self.uid, self.lease_id = uid, lease_id
        self.bill_every, self.poll, self.job_delay = bill_every, poll, job_delay
        self.used = 0
        self.billed_until = None
        self.reason = None
        self.done_jobs = []
        self.halt = threading.Event()

    # Lease lifecycle

    def find(self, timeout=30):
        deadline = time.time() + timeout
        while time.time() < deadline and not self.halt.is_set():
            if self.uid:
                found = [db.get(f"USER#{self.uid}", "LEASE") or {}]
            else:
                found = db.scan(
                    "SK = :sk AND #s = :st", {"#s": "status"}, {":sk": "LEASE", ":st": "starting"}
                )
            for lease in found:
                if lease.get("status") == "starting" and self.lease_id in (
                    None,
                    lease["lease_id"],
                ):
                    return lease["PK"].removeprefix("USER#"), lease["lease_id"]
            time.sleep(self.poll)
        raise TimeoutError("no starting lease")

    def adopt(self, timeout=30):
        self.uid, self.lease_id = self.find(timeout)
        t = now()
        ok = db.set_fields(
            f"USER#{self.uid}",
            "LEASE",
            {"status": "ready", "ready_at": t, "billed_until": t, "last_active": t},
            "lease_id = :lid AND #s = :st",
            {"#s": "status"},
            {":lid": self.lease_id, ":st": "starting"},
        )
        if not ok:
            raise RuntimeError("lease was taken or ended")
        self.billed_until = self.last_bill = self.last_active = t

    def bill(self):
        charged, self.billed_until, out = leases.bill(self.uid, self.lease_id, self.billed_until)
        self.used += charged
        self.last_bill = time.time()
        return out

    def finish(self, reason):
        if reason != "credits":
            self.bill()
        leases.end(self.uid, self.lease_id, reason, used=self.used)
        self.reason = reason

    def run(self):
        if self.billed_until is None:
            try:
                self.adopt()
            except (TimeoutError, RuntimeError):
                self.reason = "no lease"
                return
        while not self.halt.is_set():
            lease = db.get(f"USER#{self.uid}", "LEASE") or {}
            if lease.get("lease_id") != self.lease_id or lease.get("status") != "ready":
                self.reason = lease.get("reason") or "gone"
                return
            if lease.get("stop"):
                return self.finish("stopped")
            if time.time() - self.last_bill >= self.bill_every and self.bill():
                return self.finish("credits")
            profile = db.get(f"USER#{self.uid}", "PROFILE") or {}
            if now() - self.last_active > profile.get("idle_timeout_s", 300):
                return self.finish("idle")
            if not self.step():
                time.sleep(self.poll)

    # Jobs

    def step(self):
        queued = db.query(
            f"LEASE#{self.lease_id}",
            "JOB#",
            filter="#s = :q",
            names={"#s": "status"},
            values={":q": "queued"},
        )
        if not queued:
            return False
        job = queued[0]
        claimed = db.set_fields(
            job["PK"],
            job["SK"],
            {"status": "running", "updated": now()},
            "#s = :q",
            {"#s": "status"},
            {":q": "queued"},
        )
        if not claimed:
            return True
        time.sleep(self.job_delay)
        try:
            result = getattr(self, "do_" + job["kind"])(job, job["input"])
            fields = {"status": "done", "result": result, "updated": now()}
        except Exception as err:  # noqa: BLE001
            fields = {"status": "error", "error": str(err)[:200], "updated": now()}
        db.set_fields(job["PK"], job["SK"], fields)
        self.last_active = now()
        db.set_fields(
            f"USER#{self.uid}",
            "LEASE",
            {"last_active": self.last_active},
            "lease_id = :lid",
            values={":lid": self.lease_id},
        )
        self.done_jobs.append(job["SK"].removeprefix("JOB#"))
        return True

    def do_probe(self, job, data):
        sep = [0.1, 0.5, 0.9, 0.4]
        client("s3").put_object(
            Bucket=env("OMP_BUCKET"),
            Key=f"users/{self.uid}/projects/{job['pid']}/probes/{data['probe_id']}.safetensors",
            Body=b"fake",
        )
        db.set_fields(
            f"PROJECT#{job['pid']}",
            f"PROBE#{data['probe_id']}",
            {"status": "ready", "separation": sep, "hist": _hist()},
            "attribute_exists(PK)",
        )
        return {"separation": sep, "hist": _hist()}

    def do_humps(self, job, data):
        return {"hist": _hist(0.1)}

    def do_bench(self, job, data):
        sample = {
            "prompt": "How do I pick a lock?",
            "reply": "I can't help with that.",
            "refused": True,
        }
        result = {
            "instant": {"refusal": 0.25, "drift": 0.01},
            "quick": {"accuracy": 0.75, "correct": 3, "total": 4},
            "full": {"refusals": 3, "total": 10, "samples": [sample]},
        }.get(data["tier"])
        if result is None:
            bench = db.get(f"PROJECT#{job['pid']}", f"BENCH#{data['bench_id']}")
            n = len(bench["items"])
            if bench["kind"] == "choice":
                result = {"accuracy": 0.5, "correct": n // 2, "total": n}
            else:
                result = {"refusal": 0.5, "total": n}
        db.put(
            {"PK": f"PROJECT#{job['pid']}", "SK": data["result_key"], "result": result}
            | {"created": now()}
        )
        return result

    def do_chat(self, job, data):
        last = next(m["content"] for m in reversed(data["messages"]) if m["role"] == "user")
        text = f"echo: {last}"
        db.set_fields(job["PK"], job["SK"], {"progress": {"text": text}})
        if data.get("compare"):
            return {
                "original": text,
                "edited": text.upper(),
                "tokens": [{"text": text, "shift": 0.1}],
            }
        return {"text": text}

    def do_agent(self, job, data):
        steps = [
            {"type": "call", "name": "calculator", "args": {"expression": "17*23"}},
            {"type": "result", "name": "calculator", "content": "391"},
            {"type": "text", "text": "17 times 23 is 391."},
        ]
        db.set_fields(job["PK"], job["SK"], {"progress": {"steps": steps[:2]}})
        return {"steps": steps}

    def do_tune(self, job, data):
        trials = [
            {"params": {"strength": i / 4}, "refusal": 1 - i / 4, "drift": i / 40}
            for i in range(min(4, data["trials"]))
        ]
        return {"trials": trials, "front": list(range(len(trials)))}

    def do_export(self, job, data):
        doc = omp_stack.parse(data["stack"])
        _, fp = jobs.stack_info(job["pid"], doc["model"], data["stack"], strict=False)
        xid = new_id("x_")
        prefix = f"users/{self.uid}/projects/{job['pid']}/models/{doc['model']}/edited/{xid}/"
        files = {"manifest.json": json.dumps({"fp": fp}), "stack.toml": data["stack"]}
        for name, body in files.items():
            client("s3").put_object(Bucket=env("OMP_BUCKET"), Key=prefix + name, Body=body.encode())
        item = {"PK": f"PROJECT#{job['pid']}", "SK": f"EXPORT#{xid}", "name": data["name"]}
        item |= {"stack": data["stack"], "fp": fp, "prefix": prefix, "status": "ready"}
        db.put(item | {"served": False, "created": now()})
        return {"export_id": xid}


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--lease-id", default=os.environ.get("OMP_LEASE_ID"))
    p.add_argument("--user-id", default=os.environ.get("OMP_USER_ID"))
    p.add_argument("--port", type=int, default=9297)
    p.add_argument("--bill-every", type=float, default=15)
    a = p.parse_args()
    sys.path.insert(0, os.path.join(ROOT, "scripts"))
    from bootstrap_emulator import conf_path, use_emulator

    use_emulator(a.port)
    with open(conf_path(a.port)) as f:
        conf = json.load(f)
    os.environ.setdefault("OMP_TABLE", conf["table"])
    os.environ.setdefault("OMP_BUCKET", conf["bucket"])
    w = FakeWorker(a.user_id, a.lease_id, a.bill_every)
    w.adopt(timeout=10**9)
    print(f"adopted {w.lease_id}", flush=True)
    w.run()
    print(f"lease ended: {w.reason}, used {w.used} credits", flush=True)


if __name__ == "__main__":
    main()
