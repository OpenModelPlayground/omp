"""One GPU lease: load the model, mark the lease ready, run queued jobs, bill, and end it."""

import gc
import json
import logging
import os
import threading
import time
from pathlib import Path

import boto3
import omp_edits

from . import cache, jobs
from .store import Store, iso_ms, new_id

log = logging.getLogger("omp_worker")

DEFAULT_MODEL = "inkling-2-mini"
IDLE_TIMEOUT = 300
STOP_EVERY = 1.0  # seconds between reads of the lease's stop flag
LIVE = ("starting", "ready")
GALLERY = Path(__file__).resolve().parents[2] / "api" / "omp_api" / "gallery.json"


class Cancelled(Exception):
    pass


class Worker:
    def __init__(
        self,
        store: Store | None = None,
        clock=time.time,
        tick_every: float | None = 15.0,
        poll: float = 0.3,
        first_job_wait: float = 10.0,
        loader=None,
    ):
        self.store = store or Store()
        self.clock = clock
        self.tick_every = tick_every
        self.poll = poll
        self.first_job_wait = first_job_wait
        self.device = os.environ.get("OMP_DEVICE") or _default_device()
        default_rate = 3 if self.device.startswith("cuda") else 2
        self.rate = int(os.environ.get("OMP_CREDITS_PER_SECOND") or default_rate)
        self.gallery_file = os.environ.get("OMP_GALLERY_FILE") or str(GALLERY)
        self.loader = loader
        self.m = None
        self.applied = None  # fingerprint of the toml applied to self.m
        self.baselines = {}  # model id -> bench.Baseline
        self.directions = {}  # (model, probe fp) -> Tensor
        self.lock = threading.Lock()
        self.halt = threading.Event()  # SIGTERM in local waiting mode
        self.uid = self.lease_id = None

    # Lease lifecycle

    def now(self) -> int:
        return int(self.clock())

    def lease_key(self):
        return f"USER#{self.uid}", "LEASE"

    def reset_lease(self, uid, lease_id):
        self.uid, self.lease_id = uid, lease_id
        self.ready = False
        self.stage = None
        self.reason = None
        self.busy = False
        self.charged = 0
        self.billed_until = None
        self.last_job_end = None
        self.created = None
        self._stop_at = 0.0
        self.ended = threading.Event()

    def run_forever(self) -> None:
        lease_id, uid = os.environ.get("OMP_LEASE_ID"), os.environ.get("OMP_USER_ID")
        if lease_id:
            self.serve(uid, lease_id)
            return
        log.info("waiting for a starting lease")
        while not self.halt.is_set():
            found = self.store.scan(
                "SK = :sk AND #s = :st", {"#s": "status"}, {":sk": "LEASE", ":st": "starting"}
            )
            if found:
                lease = min(found, key=lambda x: x.get("created", 0))
                self.serve(lease["PK"].removeprefix("USER#"), lease["lease_id"])
            else:
                self.halt.wait(1.0)

    def stop(self, reason: str = "stopped") -> None:
        """From a signal handler: end the lease being served, or stop waiting for one."""
        self.halt.set()
        if self.lease_id and self.reason is None:
            self.reason = reason

    def serve(self, uid: str, lease_id: str) -> str | None:
        """Serve one lease until it ends; returns the reason."""
        self.reset_lease(uid, lease_id)
        lease = self.store.get(*self.lease_key())
        if not lease or lease.get("lease_id") != lease_id or lease.get("status") != "starting":
            log.warning("lease %s is not starting", lease_id)
            return None
        self.created = lease.get("created") or self.now()
        log.info("serving lease %s for %s", lease_id, uid)
        if os.environ.get("OMP_SECRETS_ID") and not os.environ.get("HF_TOKEN"):
            self.hf_token()
        ticker = None
        if self.tick_every:
            ticker = threading.Thread(target=self.tick_loop, daemon=True)
            ticker.start()
        try:
            self.touch()
            self.load(self.first_model())
        except Exception:
            log.exception("loading failed")
            self.reason = self.reason or "error"
        if self.reason is None:
            self.adopt()
        while self.reason is None:
            if not self.step():
                self.check_stop()
                time.sleep(self.poll)
        self.ended.set()
        if ticker:
            ticker.join()
        self.finish()
        return self.reason

    def hf_token(self) -> None:
        try:
            raw = boto3.client("secretsmanager").get_secret_value(
                SecretId=os.environ["OMP_SECRETS_ID"]
            )
            token = json.loads(raw["SecretString"]).get("hf_token")
            if token:
                os.environ["HF_TOKEN"] = token
        except Exception:
            log.exception("could not read the secret")

    def touch(self) -> None:
        """Keep a starting lease alive while the model loads."""
        cond = "lease_id = :lid AND #s = :st"
        vals = {":lid": self.lease_id, ":st": "starting"}
        fields = {"last_active": self.now()} | ({"stage": self.stage} if self.stage else {})
        ok = self.store.set(*self.lease_key(), fields, cond, {"#s": "status"}, vals)
        if not ok:
            self.reason = self.reason or "gone"

    def adopt(self) -> None:
        t = self.now()
        fields = {"status": "ready", "ready_at": t, "billed_until": t, "last_active": t}
        cond = "lease_id = :lid AND #s = :st"
        vals = {":lid": self.lease_id, ":st": "starting"}
        if not self.store.set(*self.lease_key(), fields, cond, {"#s": "status"}, vals):
            self.reason = "gone"
            return
        with self.lock:
            self.ready, self.billed_until, self.last_job_end = True, t, t
        log.info("lease %s ready", self.lease_id)

    def check_stop(self) -> None:
        """Read the lease's stop flag about once a second, so a stop does not wait for the tick."""
        t = time.monotonic()
        if not self.ready or self.reason is not None or t - self._stop_at < STOP_EVERY:
            return
        self._stop_at = t
        lease = self.store.get(*self.lease_key()) or {}
        if lease.get("lease_id") == self.lease_id and lease.get("stop"):
            self.reason = self.reason or "stopped"

    def set_stage(self, stage: str, write: bool = True) -> None:
        """What a starting worker is doing, shown on the page: `download`, `download:NN`, `load`."""
        if self.lease_id is None or self.ready or stage == self.stage:
            return
        self.stage = stage
        if write:
            self.touch()

    def fetch(self, model_id: str, hub) -> str:
        self.set_stage("download")

        def on_bytes(done, total):
            if total:
                self.set_stage(f"download:{min(99, done * 100 // total)}", write=False)

        path = cache.fetch(self.store, model_id, hub, on_bytes)
        self.set_stage("load")
        return path

    def tick_loop(self) -> None:
        while not self.ended.wait(self.tick_every):
            if self.reason is None:
                try:
                    self.tick()
                except Exception:
                    log.exception("tick failed")

    def tick(self) -> None:
        """Every 15 s: bill, heartbeat, metric, stop flag, idle timeout."""
        if not self.ready:
            self.touch()
            return
        lease = self.store.get(*self.lease_key()) or {}
        if lease.get("lease_id") != self.lease_id or lease.get("status") != "ready":
            self.reason = self.reason or "gone"
            return
        if lease.get("stop"):
            self.reason = self.reason or "stopped"
        t = self.now()
        if self.bill(t):
            self.reason = self.reason or "credits"
        profile = self.store.get(f"USER#{self.uid}", "PROFILE") or {}
        idle = profile.get("idle_timeout_s") or IDLE_TIMEOUT
        with self.lock:
            if not self.busy and t - self.last_job_end >= idle:
                self.reason = self.reason or "idle"
        self.metric(t)

    def metric(self, t: int) -> None:
        try:
            boto3.client("cloudwatch").put_metric_data(
                Namespace="OMP",
                MetricData=[
                    {"MetricName": "LeaseAgeSeconds", "Value": t - self.created, "Unit": "Seconds"}
                ],
            )
        except Exception:
            log.debug("metric not published", exc_info=True)

    def bill(self, t: int) -> bool:
        """Charge whole seconds since billed_until; True when the credits ran out."""
        with self.lock:
            secs = t - self.billed_until
            if secs <= 0:
                return False
            amount, out = secs * self.rate, False
            for _ in range(3):
                codes = self.store.transact(
                    [
                        self.store.tx_update(
                            f"USER#{self.uid}",
                            "PROFILE",
                            "SET credits = credits - :amt",
                            {":amt": amount},
                            cond="credits >= :amt",
                        ),
                        self.store.tx_update(
                            *self.lease_key(),
                            "SET billed_until = :new, last_active = :t",
                            {":new": t, ":t": t, ":old": self.billed_until}
                            | {":lid": self.lease_id, ":ready": "ready"},
                            {"#s": "status"},
                            "lease_id = :lid AND billed_until = :old AND #s = :ready",
                        ),
                    ]
                )
                if codes is None:
                    self.charged += amount
                    self.billed_until = t
                    return out
                if codes[1] == "ConditionalCheckFailed":
                    self.reason = self.reason or "gone"
                    return False
                # the balance cannot cover it: take what is left
                profile = self.store.get(f"USER#{self.uid}", "PROFILE") or {}
                amount, out = min(amount, max(0, int(profile.get("credits", 0)))), True
            return True

    def finish(self) -> None:
        reason = self.reason
        if reason == "gone":
            log.warning("lease %s was ended elsewhere", self.lease_id)
            self.ledger_only()
            return
        if self.ready:
            self.bill(self.now())
        t = self.now()
        lease = self.store.tx_update(
            *self.lease_key(),
            "SET #s = :ended, ended = :t, reason = :r",
            {":ended": "ended", ":t": t, ":r": reason, ":lid": self.lease_id}
            | {":a": "starting", ":b": "ready"},
            {"#s": "status"},
            "lease_id = :lid AND #s IN (:a, :b)",
        )
        count = self.store.tx_update(
            "LEASES", "COUNT", "ADD active :m", {":m": -1, ":zero": 0}, cond="active > :zero"
        )
        items = [lease, count] + ([self.ledger(t)] if self.charged else [])
        codes = self.store.transact(items)
        if codes and codes[0] == "ConditionalCheckFailed":
            self.ledger_only()
        elif codes and codes[1] == "ConditionalCheckFailed":
            self.store.transact([lease] + items[2:])
        log.info("lease %s ended: %s, %s credits", self.lease_id, reason, self.charged)

    def ledger(self, t: int) -> dict:
        item = {"PK": f"USER#{self.uid}", "SK": f"LEDGER#{iso_ms(self.clock())}#{new_id('')}"}
        item |= {"kind": "usage", "credits": -self.charged, "ref": self.lease_id, "created": t}
        return self.store.tx_put(item)

    def ledger_only(self) -> None:
        if self.charged:
            self.store.transact([self.ledger(self.now())])

    # Models

    def first_model(self) -> str:
        deadline = time.monotonic() + self.first_job_wait
        while time.monotonic() < deadline and self.reason is None:
            queued = self.queued(limit=1)
            if queued:
                try:
                    return self.model_of(queued[0])
                except (omp_edits.EditsError, jobs.JobError, KeyError):
                    break
            time.sleep(self.poll)
        return DEFAULT_MODEL

    def model_of(self, job: dict) -> str:
        text = job.get("input", {}).get("toml") or ""
        if text:
            return omp_edits.parse(text)["model"]
        return self.project(job)["model"]

    def project(self, job: dict) -> dict:
        item = self.store.get(f"USER#{job['uid']}", f"PROJECT#{job['pid']}")
        if not item:
            raise jobs.JobError("project not found")
        return item

    def load(self, model_id: str):
        if self.m is not None and self.m.id == model_id:
            return self.m
        if self.m is not None:
            self.m = None
            self.applied = None
            gc.collect()
            _empty_cache()
        log.info("loading %s on %s", model_id, self.device)
        _threads(self.device)
        self.set_stage("load")
        if self.loader:
            self.m = self.loader(model_id, self.device)
        else:
            from omp_engine import Model
            from omp_engine import model as engine_model

            if os.environ.get("OMP_MODEL_BUCKET_CACHE", "1") != "0":
                engine_model.resolver = lambda mid: self.fetch(mid, engine_model.hub)
            self.m = Model.load(model_id, device=self.device)
        self.applied = jobs.BASE
        return self.m

    # Jobs

    def queued(self, limit=None) -> list[dict]:
        return self.store.query(
            f"LEASE#{self.lease_id}",
            "JOB#",
            "#s = :q",
            {"#s": "status"},
            {":q": "queued"},
            limit=limit,
        )

    def step(self) -> bool:
        """Claim and run the oldest queued job; False if there was none."""
        queued = self.queued(limit=1)
        if not queued:
            return False
        job = queued[0]
        claimed = self.store.set(
            job["PK"],
            job["SK"],
            {"status": "running", "updated": self.now()},
            "#s = :q",
            {"#s": "status"},
            {":q": "queued"},
        )
        if claimed:
            with self.lock:
                self.busy = True
            try:
                self.run_job(job)
            finally:
                with self.lock:
                    self.busy = False
                    self.last_job_end = self.now()
                self.store.set(
                    *self.lease_key(),
                    {"last_active": self.now()},
                    "lease_id = :lid",
                    values={":lid": self.lease_id},
                )
        return True

    def run_job(self, job: dict) -> None:
        ctx = jobs.Context(self, job)
        try:
            result = jobs.HANDLERS[job["kind"]](ctx, job.get("input") or {})
            ctx.check()
            fields = {"status": "done", "result": result}
            if len(json.dumps(result)) > jobs.MAX_RESULT:
                fields = {"status": "error", "error": "result too large"}
        except Cancelled:
            fields = {"status": "error", "error": "cancelled"}
        except (jobs.JobError, omp_edits.EditsError) as err:
            fields = {"status": "error", "error": str(err)[:300]}
        except Exception as err:
            log.exception("job %s failed", job["SK"])
            fields = {"status": "error", "error": f"internal error ({type(err).__name__})"}
        fields["updated"] = self.now()
        self.store.set(job["PK"], job["SK"], fields)
        log.info("job %s %s: %s", job["SK"], job["kind"], fields["status"])


def _threads(device: str) -> None:
    """On CPU, one thread per physical core: hyperthreads slow matrix maths down."""
    if device.startswith("cuda") or os.environ.get("OMP_NUM_THREADS"):
        return
    import torch

    torch.set_num_threads(max(1, (os.cpu_count() or 2) // 2))


def _default_device() -> str:
    try:
        import torch

        return "cuda" if torch.cuda.is_available() else "cpu"
    except ImportError:
        return "cpu"


def _empty_cache() -> None:
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except ImportError:
        pass
