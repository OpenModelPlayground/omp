"""Job inputs, stack checks, fingerprints and the job lifecycle on the API side."""

import json
import os

import omp_stack

from . import auth, db, leases
from .schema import ID, NAME, check, obj
from .util import ApiError, new_job_id, not_found, now

with open(os.path.join(os.path.dirname(__file__), "gallery.json"), encoding="utf-8") as f:
    GALLERY = json.load(f)
GALLERY_IDS = {g["id"] for g in GALLERY}

MAX_MESSAGE_CHARS = 32_000
STACK = {"type": "string", "maxLength": 100_000}
MESSAGES = {
    "type": "array",
    "minItems": 1,
    "maxItems": 200,
    "items": obj(
        {
            "role": {"type": "string", "enum": ["system", "user", "assistant"]},
            "content": {"type": "string", "maxLength": MAX_MESSAGE_CHARS},
        },
        ["role", "content"],
    ),
}
MAX_TOKENS = {"type": "integer", "minimum": 1, "maximum": 1024}
TIERS = ["instant", "quick", "full", "custom"]
INPUTS = {
    "probe": obj({"probe_id": ID}, ["probe_id"]),
    "humps": obj({"probe_id": ID, "stack": STACK}, ["probe_id", "stack"]),
    "bench": obj(
        {"tier": {"type": "string", "enum": TIERS}, "stack": STACK, "bench_id": ID},
        ["tier", "stack"],
    ),
    "chat": obj(
        {
            "messages": MESSAGES,
            "stack": STACK,
            "compare": {"type": "boolean"},
            "max_tokens": MAX_TOKENS,
        },
        ["messages", "stack"],
    ),
    "agent": obj(
        {"messages": MESSAGES, "stack": STACK, "max_tokens": MAX_TOKENS}, ["messages", "stack"]
    ),
    "tune": obj(
        {
            "stack": STACK,
            "edit_id": {"type": "string", "minLength": 1, "maxLength": 40},
            "method": {"type": "string", "enum": ["tpe", "sweep"]},
            "trials": {"type": "integer", "minimum": 1, "maximum": 256},
        },
        ["stack", "edit_id", "method", "trials"],
    ),
    "export": obj({"stack": STACK, "name": NAME}, ["stack", "name"]),
}


def probe_fp(pid, ref):
    if ref.startswith("gallery:"):
        return ref if ref in GALLERY_IDS else None
    item = db.get(f"PROJECT#{pid}", f"PROBE#{ref}")
    return item.get("fp") if item else None


def stack_info(pid, model, text, strict=True):
    """Parse a stack for this project; returns (doc, fp). Strict mode rejects unknown probes."""
    try:
        doc = omp_stack.parse(text)
    except omp_stack.StackError as err:
        raise ApiError(400, f"edits: {err}") from None
    if doc["model"] != model:
        raise ApiError(400, "edits: model does not match the project")
    fps = {}
    for ref in omp_stack.probes(doc):
        fps[ref] = probe_fp(pid, ref)
        if fps[ref] is None:
            if strict:
                raise ApiError(400, f"edits: unknown probe {ref}")
            fps[ref] = ""
    return doc, omp_stack.fingerprint(doc, fps)


def result_sk(fp, tier, bench_id=None):
    return f"RESULT#{fp}#{tier}" + (f":{bench_id}" if tier == "custom" else "")


def check_input(pid, project, kind, data, strict=True):
    if kind not in INPUTS:
        raise ApiError(400, "kind: must be one of " + ", ".join(INPUTS))
    data = dict(check(INPUTS[kind], data))
    if "messages" in data and sum(len(m["content"]) for m in data["messages"]) > MAX_MESSAGE_CHARS:
        raise ApiError(400, "messages: too long")
    if "probe_id" in data:
        probe = db.get(f"PROJECT#{pid}", f"PROBE#{data['probe_id']}")
        if not probe:
            raise ApiError(400, "probe_id: no such probe")
        if not probe.get("positive") or not probe.get("negative"):
            raise ApiError(400, "probe needs positive and negative prompts")
    if data.get("stack", "") == "":
        if kind in ("tune", "export"):
            raise ApiError(400, "edits: must not be empty")
        doc = omp_stack.parse(omp_stack.empty(project["model"]))
        fp = omp_stack.fingerprint(doc)
    else:
        doc, fp = stack_info(pid, project["model"], data["stack"], strict)
        data["stack"] = omp_stack.dump(doc)
    if kind == "tune":
        edit = next((e for e in doc["edit"] if e["id"] == data["edit_id"]), None)
        if not edit or edit["type"] != "direction":
            raise ApiError(400, "edit_id: not a direction edit in these edits")
    if kind == "bench":
        if data["tier"] == "custom":
            bench_id = data.get("bench_id")
            if not bench_id or not db.get(f"PROJECT#{pid}", f"BENCH#{bench_id}"):
                raise ApiError(400, "bench_id: no such bench")
        else:
            data.pop("bench_id", None)
        data["fp"] = fp
        data["result_key"] = result_sk(fp, data["tier"], data.get("bench_id"))
    return data


def create(user, pid, project, kind, data, export_id=None):
    """Start a job. From the serve endpoint (export_id set) the stack is the export's frozen one,
    and no job is written until the lease is ready."""
    data = check_input(pid, project, kind, data, strict=export_id is None)
    if export_id:
        data["export_id"] = export_id
    if kind == "bench":
        cached = db.get(f"PROJECT#{pid}", data["result_key"])
        if cached:
            return 200, {"cached": True, "result": cached.get("result")}
    if auth.profile(user).get("credits", 0) <= 0:
        raise ApiError(402, "out of credits")
    lease = leases.acquire(user["uid"])
    if export_id and lease.get("status") != "ready":
        return 503, {"lease": leases.summary(lease)}
    job_id = new_job_id(lease["lease_id"])
    t = now()
    item = {"PK": f"LEASE#{lease['lease_id']}", "SK": f"JOB#{job_id}", "uid": user["uid"]}
    item |= {"pid": pid, "kind": kind, "input": data, "status": "queued", "progress": {}}
    item |= {"created": t, "ttl": t + 86400}
    db.put(item)
    return 201, {"job_id": job_id, "status": "queued", "lease": leases.summary(lease)}


def _key(job_id):
    lease_id = job_id.split(".")[0]
    if not lease_id.startswith("l_"):
        raise not_found()
    return f"LEASE#{lease_id}", f"JOB#{job_id}", lease_id


def view(job, lease=None):
    out = {"job_id": job["SK"].removeprefix("JOB#")}
    for k in ("pid", "kind", "status", "progress", "result", "error", "created", "updated"):
        if k in job:
            out[k] = job[k]
    if out["status"] in ("queued", "running") and lease is not None:
        live = (
            lease.get("lease_id") == job["PK"].removeprefix("LEASE#")
            and lease.get("status") in leases.LIVE
        )
        if not live:
            out["status"], out["error"] = "error", "the GPU lease ended"
    return out


def get(user, job_id):
    pk, sk, _ = _key(job_id)
    job = db.get(pk, sk)
    if not job or job.get("uid") != user["uid"]:
        raise not_found()
    return job


def read(user, job_id):
    job = get(user, job_id)
    return view(job, leases.current(user["uid"]) or {})


def cancel(user, job_id):
    pk, sk, _ = _key(job_id)
    get(user, job_id)
    done = db.set_fields(
        pk,
        sk,
        {"status": "error", "error": "cancelled", "cancel": True, "updated": now()},
        "#s = :q",
        {"#s": "status"},
        {":q": "queued"},
    )
    if not done:
        db.set_fields(pk, sk, {"cancel": True}, "#s = :r", {"#s": "status"}, {":r": "running"})
    return read(user, job_id)
