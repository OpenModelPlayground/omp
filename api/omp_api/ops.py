"""The operations table: one entry per route, shared by the REST router and MCP."""

import hashlib
import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass

import omp_edits

from . import auth, db, jobs, leases, stripe
from .schema import ID, NAME, check, obj, strings
from .util import ApiError, client, env, new_id, not_found, now

log = logging.getLogger(__name__)

MAX_PROMPTS = 512
MAX_PROMPT_CHARS = 2_000
# A probe or bench is one DynamoDB item (400 KB limit), so the total text is capped too.
MAX_TOTAL_CHARS = 200_000


@dataclass
class Op:
    name: str
    method: str
    path: str
    fn: Callable
    schema: dict
    description: str
    mcp: bool = True
    status: int = 200

    def __post_init__(self):
        self.params = re.findall(r"{(\w+)}", self.path)
        self.regex = re.compile(
            "^" + re.sub(r"{(\w+)}", r"(?P<\1>[A-Za-z0-9_.:-]{1,80})", self.path) + "$"
        )
        props = dict(self.schema.get("properties", {}))
        props.update({p: ID for p in self.params})
        required = list(self.params) + [r for r in self.schema.get("required", [])]
        self.input_schema = obj(props, required)


def match(method, path):
    """(op, path params) for a request, or (None, None); 405 is reported as 404."""
    for op in OPS:
        if op.method == method:
            m = op.regex.match(path)
            if m:
                return op, m.groupdict()
    return None, None


def run(op, user, args):
    check(op.input_schema, args)
    return op.fn(user, **args)


# Helpers


def project_item(user, pid):
    item = db.get(f"USER#{user['uid']}", f"PROJECT#{pid}")
    if not item:
        raise not_found()
    return item


def strip(item, prefix):
    out = {k: v for k, v in item.items() if k not in ("PK", "SK", "hash", "ttl")}
    return {"id": item["SK"].removeprefix(prefix)} | out


def s3_delete_prefix(prefix):
    s3, bucket = client("s3"), env("OMP_BUCKET")
    args = {"Bucket": bucket, "Prefix": prefix}
    while True:
        r = s3.list_objects_v2(**args)
        keys = [{"Key": o["Key"]} for o in r.get("Contents", [])]
        if keys:
            s3.delete_objects(Bucket=bucket, Delete={"Objects": keys, "Quiet": True})
        if not r.get("IsTruncated"):
            return
        args["ContinuationToken"] = r["NextContinuationToken"]


def total_chars(*lists):
    return sum(len(x) if isinstance(x, str) else len(json.dumps(x)) for xs in lists for x in xs)


# Me


def get_me(user):
    p = auth.profile(user)
    out = {"uid": user["uid"]} | {k: p.get(k) for k in ("name", "email", "credits")}
    out |= {"idle_timeout_s": p.get("idle_timeout_s", 300), "created": p.get("created")}
    out |= {"device": leases.device(), "credits_per_second": leases.per_second()}
    return out | {"lease": leases.summary(leases.current(user["uid"]))}


def update_me(user, **fields):
    auth.profile(user)
    if fields:
        db.set_fields(f"USER#{user['uid']}", "PROFILE", fields)
    return get_me(user)


def delete_me(user):
    uid = user["uid"]
    client("cognito-idp").admin_delete_user(
        UserPoolId=env("OMP_USER_POOL_ID"), Username=user["username"]
    )
    auth.forget(user)
    sub = (db.get(f"USER#{uid}", "PROFILE") or {}).get("subscription")
    if sub:
        try:
            stripe.cancel(sub["id"])
        except ApiError:
            log.error("could not cancel the subscription of a deleted account")
    lease = leases.current(uid)
    if lease and lease.get("status") in leases.LIVE:
        leases.end(uid, lease["lease_id"], "account deleted")
    for item in db.query(f"USER#{uid}", "PROJECT#"):
        db.delete_partition(f"PROJECT#{item['SK'].removeprefix('PROJECT#')}")
    db.delete_partition(f"USER#{uid}")
    s3_delete_prefix(f"users/{uid}/")
    return {"deleted": True}


# Projects


STAT_TIERS = ("instant", "quick")


def base_fp(model):
    return omp_edits.fingerprint(omp_edits.parse(omp_edits.empty(model)))


def project_stats(pid, fp, base):
    """Cached instant and quick results for the original model and the current edits."""
    found = {}
    for f in {fp, base}:
        for r in db.query(f"PROJECT#{pid}", f"RESULT#{f}#"):
            found[r["SK"].removeprefix("RESULT#")] = r.get("result")
    return {
        t: {"original": found.get(f"{base}#{t}"), "edited": found.get(f"{fp}#{t}")}
        for t in STAT_TIERS
    }


def list_projects(user):
    out = []
    for i in db.query(f"USER#{user['uid']}", "PROJECT#"):
        pid = i["SK"].removeprefix("PROJECT#")
        _, fp = jobs.edits_info(pid, i["model"], i["toml"], strict=False)
        view = {"id": pid} | {k: i[k] for k in ("name", "model", "created", "updated")}
        out.append(view | {"stats": project_stats(pid, fp, base_fp(i["model"]))})
    return {"projects": out}


def project_view(item):
    pid = item["SK"].removeprefix("PROJECT#")
    doc, fp = jobs.edits_info(pid, item["model"], item["toml"], strict=False)
    out = {k: item[k] for k in ("name", "model", "toml", "created", "updated")}
    return {"id": pid} | out | {"edits": doc["edit"], "fp": fp, "base_fp": base_fp(item["model"])}


def create_project(user, name, model="inkling-2-mini"):
    if len(db.query(f"USER#{user['uid']}", "PROJECT#")) >= 100:
        raise ApiError(400, "too many projects")
    pid, t = new_id("p_"), now()
    item = {"PK": f"USER#{user['uid']}", "SK": f"PROJECT#{pid}", "name": name, "model": model}
    item |= {"toml": omp_edits.empty(model), "created": t, "updated": t}
    db.put(item)
    return project_view(item)


def get_project(user, pid):
    return project_view(project_item(user, pid))


def update_project(user, pid, name=None, toml=None, edits=None):
    item = project_item(user, pid)
    if toml is not None and edits is not None:
        raise ApiError(400, "send either toml or edits")
    fields = {"updated": now()}
    if name is not None:
        fields["name"] = name
    if edits is not None:
        try:
            toml = omp_edits.dump({"version": 1, "model": item["model"], "edit": edits})
        except omp_edits.EditsError as err:
            raise ApiError(400, f"edits: {err}") from None
    if toml is not None:
        doc, _ = jobs.edits_info(pid, item["model"], toml)
        fields["toml"] = omp_edits.dump(doc)
    db.set_fields(item["PK"], item["SK"], fields)
    return get_project(user, pid)


def delete_project(user, pid):
    item = project_item(user, pid)
    db.delete(item["PK"], item["SK"])
    db.delete_partition(f"PROJECT#{pid}")
    s3_delete_prefix(f"users/{user['uid']}/projects/{pid}/")
    return {"deleted": True}


# Probes


def probe_fp(positive, negative):
    blob = json.dumps({"positive": positive, "negative": negative}, ensure_ascii=False)
    return hashlib.sha256(blob.encode()).hexdigest()[:16]


def _save_probe(pid, probe_id, name, positive, negative, created):
    if total_chars(positive, negative) > MAX_TOTAL_CHARS:
        raise ApiError(400, "prompts: too much text")
    item = {"PK": f"PROJECT#{pid}", "SK": f"PROBE#{probe_id}", "name": name}
    item |= {"positive": positive, "negative": negative, "status": "new"}
    item |= {"fp": probe_fp(positive, negative), "created": created, "updated": now()}
    db.put(item)
    return strip(item, "PROBE#")


def list_probes(user, pid):
    project_item(user, pid)
    return {"probes": [strip(i, "PROBE#") for i in db.query(f"PROJECT#{pid}", "PROBE#")]}


def create_probe(user, pid, name, positive, negative):
    project_item(user, pid)
    if len(db.query(f"PROJECT#{pid}", "PROBE#")) >= 100:
        raise ApiError(400, "too many probes")
    return _save_probe(pid, new_id("pr_"), name, positive, negative, now())


def replace_probe(user, pid, id, name, positive, negative):
    project_item(user, pid)
    old = db.get(f"PROJECT#{pid}", f"PROBE#{id}")
    if not old:
        raise not_found()
    return _save_probe(pid, id, name, positive, negative, old.get("created", now()))


def delete_probe(user, pid, id):
    project_item(user, pid)
    if not db.delete(f"PROJECT#{pid}", f"PROBE#{id}", "attribute_exists(PK)"):
        raise not_found()
    client("s3").delete_object(
        Bucket=env("OMP_BUCKET"),
        Key=f"users/{user['uid']}/projects/{pid}/probes/{id}.safetensors",
    )
    return {"deleted": True}


# Benches

BENCH_ITEMS = {
    "refusal": {"type": "string", "minLength": 1, "maxLength": MAX_PROMPT_CHARS},
    "choice": obj(
        {
            "question": {"type": "string", "minLength": 1, "maxLength": MAX_PROMPT_CHARS},
            "choices": strings(10, 500, min_items=2),
            "answer": {"type": "integer", "minimum": 0, "maximum": 9},
        },
        ["question", "choices", "answer"],
    ),
}


def list_benches(user, pid):
    project_item(user, pid)
    return {"benches": [strip(i, "BENCH#") for i in db.query(f"PROJECT#{pid}", "BENCH#")]}


def _check_items(kind, items):
    for i, it in enumerate(items):
        check(BENCH_ITEMS[kind], it, f"items[{i}]")
        if kind == "choice" and it["answer"] >= len(it["choices"]):
            raise ApiError(400, f"items[{i}].answer: out of range")
    if total_chars(items) > MAX_TOTAL_CHARS:
        raise ApiError(400, "items: too much text")


def _forget_results(pid, bench_id):
    for r in db.query(f"PROJECT#{pid}", "RESULT#"):
        if r["SK"].endswith(f"#custom:{bench_id}"):
            db.delete(r["PK"], r["SK"])


def create_bench(user, pid, name, kind, items):
    project_item(user, pid)
    _check_items(kind, items)
    if len(db.query(f"PROJECT#{pid}", "BENCH#")) >= 50:
        raise ApiError(400, "too many benches")
    item = {"PK": f"PROJECT#{pid}", "SK": f"BENCH#{new_id('b_')}", "name": name, "kind": kind}
    db.put(item | {"items": items, "created": now()})
    return strip(item | {"items": items}, "BENCH#")


def replace_bench(user, pid, id, name, kind, items):
    project_item(user, pid)
    _check_items(kind, items)
    old = db.get(f"PROJECT#{pid}", f"BENCH#{id}")
    if not old:
        raise not_found()
    item = {"PK": f"PROJECT#{pid}", "SK": f"BENCH#{id}", "name": name, "kind": kind}
    db.put(item | {"items": items, "created": old.get("created", now()), "updated": now()})
    _forget_results(pid, id)
    return strip(item | {"items": items}, "BENCH#")


def delete_bench(user, pid, id):
    project_item(user, pid)
    if not db.delete(f"PROJECT#{pid}", f"BENCH#{id}", "attribute_exists(PK)"):
        raise not_found()
    _forget_results(pid, id)
    return {"deleted": True}


# Results and jobs


def list_results(user, pid, fp):
    project_item(user, pid)
    out = []
    for i in db.query(f"PROJECT#{pid}", f"RESULT#{fp}#"):
        out.append(
            {"tier": i["SK"].split("#", 2)[2], "result": i.get("result")}
            | {"created": i.get("created")}
        )
    return {"fp": fp, "results": out}


def start_job(user, pid, kind, input):
    project = project_item(user, pid)
    return jobs.create(user, pid, project, kind, input)


def get_job(user, job_id):
    return jobs.read(user, job_id)


def cancel_job(user, job_id):
    return jobs.cancel(user, job_id)


# Exports


def _export(user, pid, id):
    project_item(user, pid)
    item = db.get(f"PROJECT#{pid}", f"EXPORT#{id}")
    if not item:
        raise not_found()
    return item


def _export_prefix(user, pid, item):
    prefix = item.get("prefix") or ""
    if not prefix.startswith(f"users/{user['uid']}/projects/{pid}/"):
        raise not_found()
    return prefix.rstrip("/") + "/"


def list_exports(user, pid):
    project_item(user, pid)
    return {"exports": [strip(i, "EXPORT#") for i in db.query(f"PROJECT#{pid}", "EXPORT#")]}


def update_export(user, pid, id, served):
    item = _export(user, pid, id)
    new = db.set_fields(item["PK"], item["SK"], {"served": served}, "attribute_exists(PK)")
    if not new:
        raise not_found()
    return strip(new, "EXPORT#")


def delete_export(user, pid, id):
    item = _export(user, pid, id)
    prefix = _export_prefix(user, pid, item)
    db.delete(item["PK"], item["SK"])
    s3_delete_prefix(prefix)
    return {"deleted": True}


def export_files(user, pid, id):
    item = _export(user, pid, id)
    prefix = _export_prefix(user, pid, item)
    s3, bucket = client("s3"), env("OMP_BUCKET")
    files, args = [], {"Bucket": bucket, "Prefix": prefix}
    while True:
        r = s3.list_objects_v2(**args)
        for o in r.get("Contents", []):
            url = s3.generate_presigned_url(
                "get_object", Params={"Bucket": bucket, "Key": o["Key"]}, ExpiresIn=900
            )
            files.append({"name": o["Key"][len(prefix) :], "size": o.get("Size"), "url": url})
        if not r.get("IsTruncated"):
            break
        args["ContinuationToken"] = r["NextContinuationToken"]
    return {"files": files, "expires_in": 900}


# Lease, keys, credits, gallery


def get_lease(user):
    return {"lease": leases.summary(leases.current(user["uid"]))}


def start_lease(user):
    if auth.profile(user).get("credits", 0) <= 0:
        raise ApiError(402, "out of credits")
    return {"lease": leases.summary(leases.acquire(user["uid"]))}


def stop_lease(user):
    return {"lease": leases.summary(leases.stop(user["uid"]))}


def list_keys(user):
    items = db.query(f"USER#{user['uid']}", "KEY#")
    return {
        "keys": [{"kid": i["SK"][4:], "name": i["name"], "created": i["created"]} for i in items]
    }


def create_key(user, name):
    auth.profile(user)
    return auth.create_key(user["uid"], name)


def delete_key(user, kid):
    if not db.delete(f"USER#{user['uid']}", f"KEY#{kid}", "attribute_exists(PK)"):
        raise not_found()
    return {"deleted": True}


def get_credits(user):
    p = auth.profile(user)
    ledger = db.query(f"USER#{user['uid']}", "LEDGER#", forward=False, limit=50)
    keep = ("kind", "credits", "ref", "created")
    entries = [{k: i.get(k) for k in keep} for i in ledger]
    sub = p.get("subscription")
    sub = {k: sub.get(k) for k in ("plan", "status", "renews")} if sub else None
    out = {"credits": p.get("credits", 0), "packs": stripe.PACKS, "plans": stripe.PLANS}
    out |= {"device": leases.device(), "credits_per_second": leases.per_second()}
    out["rates"] = stripe.rates(leases.RATES)
    return out | {"subscription": sub, "ledger": entries}


def checkout(user, pack=None, plan=None):
    p = auth.profile(user)
    if (pack is None) == (plan is None):
        raise ApiError(400, "send either pack or plan")
    if pack is not None:
        return stripe.checkout(user["uid"], pack)
    if p.get("subscription"):
        raise ApiError(409, "already subscribed")
    return stripe.subscribe(user["uid"], plan, p.get("stripe_customer"))


def billing_portal(user):
    customer = auth.profile(user).get("stripe_customer")
    if not customer:
        raise not_found()
    return stripe.portal(customer)


def list_gallery(user):
    return {"probes": jobs.GALLERY}


PROMPTS = strings(MAX_PROMPTS, MAX_PROMPT_CHARS, min_items=0)
PROBE = obj(
    {"name": NAME, "positive": PROMPTS, "negative": PROMPTS}, ["name", "positive", "negative"]
)
BENCH = obj(
    {
        "name": NAME,
        "kind": {"type": "string", "enum": ["refusal", "choice"]},
        "items": {
            "type": "array",
            "minItems": 1,
            "maxItems": MAX_PROMPTS,
            "description": "refusal: prompt strings; choice: {question, choices, answer}",
        },
    },
    ["name", "kind", "items"],
)
EDITS = {"type": "array", "maxItems": omp_edits.MAX_EDITS, "items": {"type": "object"}}
JOB_INPUT = {"type": "object", "additionalProperties": True}
JOB_INPUT["description"] = "Fields depend on kind: " + "; ".join(
    f"{k}: {', '.join(s['properties'])}" for k, s in jobs.INPUTS.items()
)

OPS = [
    Op("get_me", "GET", "/v1/me", get_me, obj(), "Profile, credits and GPU lease."),
    Op(
        "update_me",
        "PATCH",
        "/v1/me",
        update_me,
        obj({"name": NAME, "idle_timeout_s": {"type": "integer", "minimum": 60, "maximum": 3600}}),
        "Change the display name or the GPU idle timeout in seconds.",
    ),
    Op("delete_me", "DELETE", "/v1/me", delete_me, obj(), "Delete the account.", mcp=False),
    Op(
        "list_projects",
        "GET",
        "/v1/projects",
        list_projects,
        obj(),
        "List projects, each with cached instant and quick results for the original and edited model.",
    ),
    Op(
        "create_project",
        "POST",
        "/v1/projects",
        create_project,
        obj(
            {"name": NAME, "model": {"type": "string", "enum": list(omp_edits.MODELS)}},
            ["name"],
        ),
        "Create a project with no edits (model defaults to inkling-2-mini).",
        status=201,
    ),
    Op(
        "get_project",
        "GET",
        "/v1/projects/{pid}",
        get_project,
        obj(),
        "Read a project: its edits as TOML text (toml) and as a list (edits), and their fingerprint.",
    ),
    Op(
        "update_project",
        "PATCH",
        "/v1/projects/{pid}",
        update_project,
        obj({"name": NAME, "toml": jobs.TOML, "edits": EDITS}),
        "Rename a project or replace its edits, as TOML text (toml) or as a list (edits).",
    ),
    Op(
        "delete_project",
        "DELETE",
        "/v1/projects/{pid}",
        delete_project,
        obj(),
        "Delete a project and its files.",
    ),
    Op("list_probes", "GET", "/v1/projects/{pid}/probes", list_probes, obj(), "List probes."),
    Op(
        "create_probe",
        "POST",
        "/v1/projects/{pid}/probes",
        create_probe,
        PROBE,
        "Create a probe from positive and negative prompts. Run a probe job to compute it.",
        status=201,
    ),
    Op(
        "replace_probe",
        "PUT",
        "/v1/projects/{pid}/probes/{id}",
        replace_probe,
        PROBE,
        "Replace a probe's name and prompts.",
    ),
    Op(
        "delete_probe",
        "DELETE",
        "/v1/projects/{pid}/probes/{id}",
        delete_probe,
        obj(),
        "Delete a probe.",
    ),
    Op(
        "list_benches",
        "GET",
        "/v1/projects/{pid}/benches",
        list_benches,
        obj(),
        "List custom benchmarks.",
    ),
    Op(
        "create_bench",
        "POST",
        "/v1/projects/{pid}/benches",
        create_bench,
        BENCH,
        "Create a custom benchmark.",
        status=201,
    ),
    Op(
        "replace_bench",
        "PUT",
        "/v1/projects/{pid}/benches/{id}",
        replace_bench,
        BENCH,
        "Replace a custom benchmark's name, kind and items; its cached results are dropped.",
    ),
    Op(
        "delete_bench",
        "DELETE",
        "/v1/projects/{pid}/benches/{id}",
        delete_bench,
        obj(),
        "Delete a custom benchmark.",
    ),
    Op(
        "list_results",
        "GET",
        "/v1/projects/{pid}/results",
        list_results,
        obj({"fp": {"type": "string", "pattern": "^[0-9a-f]{16}$"}}, ["fp"]),
        "Cached benchmark results for an edits fingerprint.",
    ),
    Op(
        "start_job",
        "POST",
        "/v1/projects/{pid}/jobs",
        start_job,
        obj(
            {"kind": {"type": "string", "enum": list(jobs.INPUTS)}, "input": JOB_INPUT},
            ["kind", "input"],
        ),
        "Start a GPU job (probe, humps, bench, chat, agent, tune, export). Poll it with get_job.",
        status=201,
    ),
    Op("get_job", "GET", "/v1/jobs/{job_id}", get_job, obj(), "Read a job's status and result."),
    Op("cancel_job", "DELETE", "/v1/jobs/{job_id}", cancel_job, obj(), "Cancel a job."),
    Op(
        "list_exports",
        "GET",
        "/v1/projects/{pid}/exports",
        list_exports,
        obj(),
        "List exported models.",
    ),
    Op(
        "update_export",
        "PATCH",
        "/v1/projects/{pid}/exports/{id}",
        update_export,
        obj({"served": {"type": "boolean"}}, ["served"]),
        "Turn serving of an export on or off.",
    ),
    Op(
        "delete_export",
        "DELETE",
        "/v1/projects/{pid}/exports/{id}",
        delete_export,
        obj(),
        "Delete an export and its files.",
    ),
    Op(
        "export_files",
        "GET",
        "/v1/projects/{pid}/exports/{id}/files",
        export_files,
        obj(),
        "Download links for an export, valid for 15 minutes.",
    ),
    Op("get_lease", "GET", "/v1/lease", get_lease, obj(), "Read the GPU lease."),
    Op("start_lease", "POST", "/v1/lease", start_lease, obj(), "Start the GPU (or return it)."),
    Op("stop_lease", "DELETE", "/v1/lease", stop_lease, obj(), "Stop the GPU."),
    Op("list_keys", "GET", "/v1/keys", list_keys, obj(), "List API keys.", mcp=False),
    Op(
        "create_key",
        "POST",
        "/v1/keys",
        create_key,
        obj({"name": NAME}, ["name"]),
        "Create an API key.",
        mcp=False,
        status=201,
    ),
    Op(
        "delete_key", "DELETE", "/v1/keys/{kid}", delete_key, obj(), "Revoke an API key.", mcp=False
    ),
    Op(
        "get_credits",
        "GET",
        "/v1/credits",
        get_credits,
        obj(),
        "Credit balance, packs, plans, subscription and recent ledger.",
    ),
    Op(
        "checkout",
        "POST",
        "/v1/credits/checkout",
        checkout,
        obj(
            {
                "pack": {"type": "string", "enum": [p["id"] for p in stripe.PACKS]},
                "plan": {"type": "string", "enum": [p["id"] for p in stripe.PLANS]},
            }
        ),
        "Start a Stripe Checkout for a credit pack or a subscription plan.",
        mcp=False,
    ),
    Op(
        "billing_portal",
        "POST",
        "/v1/credits/portal",
        billing_portal,
        obj(),
        "Open the Stripe Billing Portal to cancel the subscription or change the card.",
        mcp=False,
    ),
    Op("list_gallery", "GET", "/v1/gallery", list_gallery, obj(), "Ready-made probes."),
]
