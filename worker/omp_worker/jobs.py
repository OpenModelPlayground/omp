"""Job handlers. Each takes a Context and the job's input and returns the job's result."""

import json
import os
import tempfile
import time
from pathlib import Path

import omp_edits
from safetensors.torch import load as st_load
from safetensors.torch import save as st_save

from .store import new_id

BASE = "base"  # `applied` value for the untouched model
MAX_RESULT = 300_000  # bytes of JSON; a DynamoDB item holds 400 KB
MAX_TEXT = 20_000
PROGRESS_EVERY = 0.5
CANCEL_EVERY = 1.0


class JobError(Exception):
    """A failure the user can act on; its message goes into the job item."""


class Context:
    def __init__(self, worker, job: dict):
        self.w, self.job = worker, job
        self.uid, self.pid = job["uid"], job["pid"]
        self._progress_at = 0.0
        self._cancel_at = 0.0
        self._cancel = False

    @property
    def store(self):
        return self.w.store

    @property
    def m(self):
        return self.w.m

    def progress(self, data: dict, force: bool = False) -> None:
        t = time.monotonic()
        if force or t - self._progress_at >= PROGRESS_EVERY:
            self._progress_at = t
            self.store.set(self.job["PK"], self.job["SK"], {"progress": data})

    def should_stop(self, fresh: bool = False) -> bool:
        self.w.check_stop()
        if self.w.reason is not None:
            return True
        t = time.monotonic()
        if not self._cancel and (fresh or t - self._cancel_at >= CANCEL_EVERY):
            self._cancel_at = t
            item = self.store.get(self.job["PK"], self.job["SK"]) or {}
            self._cancel = bool(item.get("cancel"))
        return self._cancel

    def check(self) -> None:
        from .worker import Cancelled

        if self.should_stop(fresh=True):
            raise Cancelled()

    # Edits and directions

    def doc(self, text: str) -> dict:
        if not text:
            text = omp_edits.empty(self.w.project(self.job)["model"])
        return omp_edits.parse(text)

    def probe_item(self, probe_id: str) -> dict:
        item = self.store.get(f"PROJECT#{self.pid}", f"PROBE#{probe_id}")
        if not item:
            raise JobError(f"probe {probe_id} not found")
        return item

    def base(self) -> None:
        if self.w.applied != BASE:
            self.m.reset()
            self.w.applied = BASE

    def directions(self, ref: str):
        """Directions of a probe ref and its fingerprint, from memory, S3, or (gallery) computed."""
        model = self.m.id
        if ref.startswith("gallery:"):
            fp, key = ref, f"models/{model}/gallery/{ref.removeprefix('gallery:')}.safetensors"
        else:
            item = self.probe_item(ref)
            if item.get("status") != "ready":
                raise JobError(f"probe {ref} has not been run")
            fp, key = item["fp"], f"users/{self.uid}/projects/{self.pid}/probes/{ref}.safetensors"
        cache = self.w.directions
        if (model, fp) not in cache:
            raw = self.store.read(key)
            if raw is None and ref.startswith("gallery:"):
                raw = self.gallery(ref, key)
            if raw is None:
                raise JobError(f"probe {ref} has not been run")
            cache[(model, fp)] = st_load(raw)["directions"]
        return cache[(model, fp)], fp

    def gallery(self, ref: str, key: str) -> bytes:
        from omp_engine import probe

        entries = json.loads(Path(self.w.gallery_file).read_text(encoding="utf-8"))
        entry = next((g for g in entries if g["id"] == ref), None)
        if entry is None:
            raise JobError(f"unknown gallery probe {ref}")
        self.base()
        r = probe.run(self.m, entry["positive"], entry["negative"])
        raw = st_save({"directions": r.directions.contiguous()})
        self.store.write(key, raw)
        return raw

    def prepare(self, text: str):
        """Load the model and every direction it needs, without applying it.
        Returns (doc, directions callable, fingerprint, probe fps)."""
        doc = self.doc(text)
        self.w.load(doc["model"])
        table, fps = {}, {}
        for ref in omp_edits.probes(doc):
            table[ref], fps[ref] = self.directions(ref)
        fp = omp_edits.fingerprint(doc, fps)
        if not any(e["on"] for e in doc["edit"]):
            fp = BASE
        return doc, table.__getitem__, fp, fps

    def use(self, text: str):
        """Apply edits unless they are the ones applied already."""
        doc, directions, fp, fps = self.prepare(text)
        if fp != self.w.applied:
            self.w.applied = None
            self.m.apply(doc, directions)
            self.w.applied = fp
        return doc, directions, fp, fps

    def baseline(self):
        from omp_engine import bench

        model = self.m.id
        if model not in self.w.baselines:
            self.w.baselines[model] = bench.baseline(self.m)
            self.w.applied = BASE
        return self.w.baselines[model]

    def tune_baseline(self):
        """The baseline a tune scores against: the first `OMP_TUNE_PROMPTS` prompts of each set
        (16 on CPU, all on GPU), since a tune repeats the measurement once per trial."""
        from omp_engine import bench

        default = 0 if str(self.m.device).startswith("cuda") else 16
        n = int(os.environ.get("OMP_TUNE_PROMPTS") or default)
        if not n:
            return self.baseline()
        key = f"{self.m.id}:tune:{n}"
        if key not in self.w.baselines:
            sets = bench.prompts("refusal")[:n], bench.prompts("harmless")[:n]
            self.w.baselines[key] = bench.baseline(self.m, *sets)
            self.w.applied = BASE
        return self.w.baselines[key]


# Handlers


def probe(ctx: Context, data: dict) -> dict:
    from omp_engine import probe as engine_probe

    item = ctx.probe_item(data["probe_id"])
    ctx.w.load(ctx.w.project(ctx.job)["model"])
    ctx.base()
    r = engine_probe.run(ctx.m, item["positive"], item["negative"])
    key = f"users/{ctx.uid}/projects/{ctx.pid}/probes/{data['probe_id']}.safetensors"
    ctx.store.write(key, st_save({"directions": r.directions.contiguous()}))
    ctx.w.directions[(ctx.m.id, item["fp"])] = r.directions
    result = {"separation": r.separation, "hist": r.hist}
    # a probe replaced while this ran keeps its new prompts and status
    ctx.store.set(
        f"PROJECT#{ctx.pid}",
        f"PROBE#{data['probe_id']}",
        {"status": "ready", **result, "updated": ctx.w.now()},
        "fp = :fp",
        values={":fp": item["fp"]},
    )
    return result


def humps(ctx: Context, data: dict) -> dict:
    from omp_engine import probe as engine_probe

    item = ctx.probe_item(data["probe_id"])
    ctx.w.load(ctx.doc(data.get("toml", ""))["model"])
    d, _ = ctx.directions(data["probe_id"])
    ctx.use(data.get("toml", ""))
    return {"hist": engine_probe.project(ctx.m, item["positive"], item["negative"], d)}


def bench(ctx: Context, data: dict) -> dict:
    from omp_engine import bench as engine_bench

    tier = data["tier"]
    doc, _, _, fps = ctx.prepare(data.get("toml", ""))
    base = ctx.baseline() if tier in ("instant", "custom") else None
    ctx.use(data.get("toml", ""))
    if tier == "instant":
        result = engine_bench.instant(ctx.m, base)
    elif tier == "quick":
        result = engine_bench.quick(ctx.m)
    elif tier == "full":
        result = engine_bench.full(
            ctx.m,
            lambda done, total: ctx.progress({"done": done, "total": total}),
            should_stop=ctx.should_stop,
        )
    elif tier == "custom":
        spec = ctx.store.get(f"PROJECT#{ctx.pid}", f"BENCH#{data.get('bench_id')}")
        if not spec:
            raise JobError("bench not found")
        result = engine_bench.custom(ctx.m, spec, base)
    else:
        raise JobError(f"unknown tier {tier}")
    ctx.check()
    key = data.get("result_key")
    if not key:
        full_fp = omp_edits.fingerprint(doc, fps)
        key = f"RESULT#{full_fp}#{tier}" + (f":{data['bench_id']}" if tier == "custom" else "")
    item = {"PK": f"PROJECT#{ctx.pid}", "SK": key, "result": result, "created": ctx.w.now()}
    ctx.store.put(item)
    return result


def chat(ctx: Context, data: dict) -> dict:
    from omp_engine import chat as engine_chat

    max_tokens = min(int(data.get("max_tokens") or 256), 1024)
    if data.get("compare"):
        doc, directions, fp, _ = ctx.prepare(data.get("toml", ""))
        ctx.w.applied = None
        r = engine_chat.compare(
            ctx.m, data["messages"], doc, directions, max_tokens, should_stop=ctx.should_stop
        )
        ctx.w.applied = fp
        r["original"], r["edited"] = r["original"][:MAX_TEXT], r["edited"][:MAX_TEXT]
        return r
    ctx.use(data.get("toml", ""))
    text = engine_chat.generate(
        ctx.m,
        data["messages"],
        max_tokens,
        on_text=lambda t: ctx.progress({"text": t[:MAX_TEXT]}),
        should_stop=ctx.should_stop,
    )
    return {"text": text[:MAX_TEXT]}


def _short(value, limit: int):
    if isinstance(value, str):
        return value[:limit]
    if isinstance(value, dict):
        return {k: _short(v, limit) for k, v in value.items()}
    return value


def _steps(steps: list[dict]) -> list[dict]:
    """Agent steps trimmed until they fit a job item (tool calls carry model-written arguments,
    and web pages or program output come back in results)."""
    for limit in (4000, 1000, 200):
        out = [_short(x, limit) for x in steps]
        if len(json.dumps(out)) <= MAX_RESULT // 2:
            break
    return out


def agent(ctx: Context, data: dict) -> dict:
    from omp_engine import chat as engine_chat

    ctx.use(data.get("toml", ""))
    steps = engine_chat.agent(
        ctx.m,
        data["messages"],
        on_step=lambda s: ctx.progress({"steps": _steps(s)}),
        should_stop=ctx.should_stop,
        max_tokens=min(int(data.get("max_tokens") or 256), 1024),
    )
    return {"steps": _steps(steps)}


def tune(ctx: Context, data: dict) -> dict:
    from omp_engine import search

    ctx.progress({"stage": "prepare", "trials": []}, force=True)
    doc, directions, fp, _ = ctx.prepare(data["toml"])
    ctx.progress({"stage": "baseline", "trials": []}, force=True)
    base = ctx.tune_baseline()
    ctx.progress({"stage": "trials", "trials": []}, force=True)
    edit = next((e for e in doc["edit"] if e["id"] == data["edit_id"]), None)
    if not edit or edit["type"] != "direction":
        raise JobError("edit_id: not a direction edit in the toml")
    ctx.w.applied = None
    r = search.tune(
        ctx.m,
        doc,
        data["edit_id"],
        directions,
        base,
        data.get("method", "tpe"),
        min(int(data.get("trials") or 64), 256),
        on_trial=lambda trials: ctx.progress({"stage": "trials", "trials": trials}),
        should_stop=ctx.should_stop,
    )
    ctx.progress({"stage": "trials", "trials": r["trials"]}, force=True)
    ctx.w.applied = fp
    return r


def export(ctx: Context, data: dict) -> dict:
    from omp_engine import export as engine_export

    doc, directions, fp, fps = ctx.prepare(data["toml"])
    xid = new_id("x_")
    prefix = f"users/{ctx.uid}/projects/{ctx.pid}/models/{doc['model']}/edited/{xid}/"
    with tempfile.TemporaryDirectory() as tmp:
        ctx.w.applied = None
        engine_export.write(ctx.m, doc, directions, tmp, probe_fps=fps)
        ctx.w.applied = fp
        ctx.check()
        for f in sorted(Path(tmp).iterdir()):
            ctx.store.upload(prefix + f.name, f)
    item = {"PK": f"PROJECT#{ctx.pid}", "SK": f"EXPORT#{xid}", "name": data["name"]}
    item |= {"toml": data["toml"], "fp": omp_edits.fingerprint(doc, fps), "prefix": prefix}
    item |= {"status": "ready", "served": False, "created": ctx.w.now()}
    ctx.store.put(item)
    return {"export_id": xid}


HANDLERS = {
    "probe": probe,
    "humps": humps,
    "bench": bench,
    "chat": chat,
    "agent": agent,
    "tune": tune,
    "export": export,
}
