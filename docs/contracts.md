# Contracts

Every part of the project is built against this file. Change it here first.

## Layout

```
shared/omp_edits/    edits file: parse, validate, dump, fingerprint (stdlib only; used by all Python parts)
engine/omp_engine/   model edits on transformers (torch); no AWS code
worker/omp_worker/   GPU process: polls jobs, runs the engine, bills the lease
api/omp_api/         one Lambda: REST, Stripe webhook, MCP, serve endpoint (stdlib + boto3 only)
web/                 static site, plain HTML/CSS/JS, no build step
infra/env/dev/       Terraform
scripts/             local dev and test helpers
tests/{engine,worker,api,e2e}/
```

Python 3.12. One virtualenv at `.venv`. `pytest` runs with `shared`, `engine`, `worker`, `api` on the path.

## Models

| id | Hugging Face repo |
|---|---|
| `inkling-2-mini` | `thinkingmachines/Inkling-2-Mini` |
| `caveling-2-mini` | `caveman-so/caveling-2-mini` |

`OMP_MODEL_<ID>` (id upper-cased, `-` to `_`) overrides the source with a local path. Tests point both ids at tiny checkpoints.

"Layer" always means a physical decoder layer, `0..L-1`. Looped layers are visited several times per token; anything measured per layer pools its visits by mean.

## Edits file (TOML)

```toml
version = 1
model = "inkling-2-mini"

[[edit]]
id = "e1"                  # unique in the file
type = "direction"
on = true
probe = "p_ab12"           # probe id, or "gallery:refusal"
mode = "remove"            # remove | strengthen | link
to = "p_cd34"              # link only: probe written whenever `probe` is written
strength = 1.0             # 0..2
layers = [8, 14]           # inclusive range
peak = 11                  # optional; strength falls off linearly from peak to the range ends
source_layer = 11          # which layer's direction to use; omit to use each layer's own
targets = ["attn"]         # attn | mlp

[[edit]]
id = "e2"
type = "expert"
on = true
layers = [12, 12]
experts = [3, 17]
mode = "mute"              # boost | mute | remove
amount = 1.0               # added to or subtracted from the router bias; ignored for remove

[[edit]]
id = "e3"
type = "structure"
on = true
loop_passes = 2            # optional, 1..3
loop_range = [6, 18]       # optional, [start, end), multiples of the attention block size
experts_per_token = 6      # optional, 1..trained value

[[edit]]
id = "e4"
type = "merge"
on = true
with = "caveling-2-mini"
ratio = 0.3                # 0 keeps this model, 1 takes the other
attn_ratio = 0.5           # optional override for attention tensors
expert_ratio = 0.0         # optional override for expert tensors
layers = [0, 23]           # optional
```

Edits apply to the untouched base weights in a fixed order by type: merge, direction, expert, structure. Within a type they apply in file order. Parsing returns edits in that order and dumping writes them in it, so the order a person lists them in has no effect. The UI calls the list "Edits" and offers no reordering. Edits with `on = false` are skipped. The fingerprint of a stack is the SHA-256 (first 16 hex chars) of its canonical JSON form with skipped edits removed and edit ids dropped, plus the fingerprints of the probes it references.

## Engine API

```python
import omp_edits
from omp_engine import Model, probe, bench, search, export, chat

m = Model.load("inkling-2-mini", device="cpu", dtype=None)   # dtype None: bf16 on GPU, f32 on CPU
m.num_layers; m.hidden_size; m.num_experts; m.loop            # loop = (start, end, passes)

doc = omp_edits.parse(toml_text)    # a plain dict: {"version", "model", "edit": [...]}
m.check(doc)                        # raises omp_edits.EditsError if layers, experts or loop values do not fit this model

m.apply(doc, directions)      # directions: Callable[[probe_ref], Tensor[L, H]]; restores base first
m.reset()                       # back to base weights and base structure

r = probe.run(m, positive: list[str], negative: list[str])
r.directions                    # Tensor[L, H], unit vectors, positive minus negative
r.separation                    # list[float] per layer, 0..1 (AUC of the 1-D projections, rescaled)
r.hist                          # per layer {"lo","hi","pos":[32 bins],"neg":[32 bins]}
probe.project(m, positive, negative, directions) -> hist per layer under the currently applied edits

bench.instant(m, base: bench.Baseline) -> {"refusal": float, "drift": float}
bench.quick(m) -> {"accuracy": float}
bench.full(m, on_progress=None) -> {"refusals": int, "total": int, "samples": [...]}
bench.custom(m, spec, base) -> dict
bench.baseline(m) -> bench.Baseline     # computed once on base weights, JSON-serialisable

chat.generate(m, messages, max_tokens=256, on_text=None) -> str
chat.compare(m, messages, doc, directions, max_tokens=256) ->
    {"original": str, "edited": str, "tokens": [{"text": str, "shift": float}]}
chat.agent(m, messages, max_steps=6, on_step=None) -> list[step]
    # built-in tools only: calculator, clock, count, web_fetch (public http(s) pages as text),
    # code (Python in a WASI sandbox); at most 4 web_fetch and 4 code calls per run

search.tune(m, doc, edit_id, directions, base, method="tpe"|"sweep", trials=64, on_trial=None)
    -> {"trials": [{"params": {...}, "refusal": float, "drift": float}], "front": [indexes]}

export.write(m, doc, directions, out_dir) -> manifest dict
export.materialize(base_dir, export_dir, out_dir)   # full model folder for transformers
```

Prompts go through the model's chat template as a single user turn, ending with the answer-start tokens and thinking off (`Model.format`). Probes and first-token measures read the position just before the first answer token.

## DynamoDB (one table, keys `PK`, `SK`, TTL attribute `ttl`)

| PK | SK | Holds |
|---|---|---|
| `USER#{uid}` | `PROFILE` | `name`, `email`, `credits` (int), `idle_timeout_s`, `created`, `stripe_customer?`, `subscription?` (`{id, plan, status, renews}`) |
| `USER#{uid}` | `PROJECT#{pid}` | `name`, `model`, `toml` (TOML text), `created`, `updated` |
| `USER#{uid}` | `KEY#{kid}` | `name`, `hash` (SHA-256 of the secret), `created` |
| `USER#{uid}` | `LEASE` | `lease_id`, `status`, `task_arn`, `created`, `ready_at`, `billed_until`, `last_active`, `ended`, `reason` |
| `USER#{uid}` | `LEDGER#{iso time}#{id}` | `kind` (`grant`, `purchase`, `subscription`, `usage`), `credits` (signed), `ref` (Checkout Session id for `purchase`, invoice id for `subscription`, lease id for `usage`) |
| `PROJECT#{pid}` | `PROBE#{id}` | `name`, `positive`, `negative`, `status`, `fp`, `separation`, `hist` |
| `PROJECT#{pid}` | `BENCH#{id}` | `name`, `kind` (`refusal`, `choice`), `items` (prompt strings for `refusal`; `{question, choices, answer}` for `choice`, `answer` the index of the right choice) |
| `PROJECT#{pid}` | `RESULT#{fingerprint}#{tier}` | cached benchmark `result`, `created` |
| `PROJECT#{pid}` | `EXPORT#{id}` | `name`, `toml`, `fp`, `prefix`, `status`, `served`, `created` |
| `LEASE#{lease_id}` | `JOB#{job_id}` | `uid`, `pid`, `kind`, `input`, `status`, `progress`, `result`, `error`, `created`, `ttl` |
| `LEASES` | `COUNT` | `active` (int) |
| `STRIPE#{event_id}` | `EVENT` | idempotency marker, `ttl` |

Ids: `uid` is the Cognito `sub`. Others are short random base32 strings with a prefix: `p_`, `pr_` (probe), `b_`, `x_` (export), `l_` (lease), `k_`. A job id is `{lease_id}.{millis}.{rand}` so its key can be derived from the id alone.

API keys look like `omp_{uid}.{kid}.{secret}`. Lookup is a direct get on `USER#{uid}` / `KEY#{kid}`.

## S3 (one bucket)

```
models/{model}/gallery/{name}.safetensors                    shared gallery directions
users/{uid}/projects/{pid}/probes/{probe_id}.safetensors     tensor "directions" [L, H]
users/{uid}/projects/{pid}/models/{model}/edited/{export_id}/   manifest.json, config.json, delta.safetensors, edits.toml
```

## Leases and billing

- One lease per user. At most `OMP_MAX_LEASES` (default 2) active at once, enforced by a conditional update on `LEASES/COUNT`.
- Creating a job without a live lease creates one (`status = starting`) and starts a worker with `OMP_LEASE_ID` and `OMP_USER_ID`. A user with no credits gets `402`. A full pool gets `429`.
- The worker loads the model, then sets `status = ready`, `ready_at`, `billed_until = now`.
- Every 15 s the worker bills whole elapsed seconds since `billed_until`: one conditional update that subtracts from `credits` if the balance covers it, and moves `billed_until` forward. `OMP_CREDITS_PER_SECOND` overrides the rate, which is otherwise 2 on CPU and 3 on GPU. Loading time is never billed.
- The lease ends when no job has run for the user's `idle_timeout_s` (default 300), when credits run out, or when the user stops it. The worker bills the remainder, writes one `usage` ledger entry, sets `status = ended` with a `reason`, decrements `LEASES/COUNT`, and exits.
- A lease whose worker has not updated `last_active` or `billed_until` for 120 s is treated as dead by the API, which ends it and releases its slot. A `starting` lease that the worker has never touched (`last_active` still equals `created`) gets 900 s, because ECS can take minutes to place a GPU task. The worker should touch `last_active` while loading.
- The worker adopts a lease with one conditional update `starting` → `ready` and exits if it fails. `DELETE /v1/lease` sets `stop = true` on a `ready` lease (the worker then ends it with reason `stopped`); a `starting` lease is ended by the API directly.
- Time attributes (`created`, `ready_at`, `billed_until`, `last_active`, `ended`, `updated`) are integer Unix seconds. Ledger keys use ISO 8601 UTC with milliseconds.
- `RunTask` overrides the container named `worker`.

## Jobs

`POST /v1/projects/{pid}/jobs` with `{"kind", "input"}` writes a job with `status = queued`. The worker polls `LEASE#{lease_id}` for queued jobs every 300 ms, oldest first, one at a time. Status goes `queued`, `running`, then `done` or `error`. `progress` is a small object the worker may update while running. Jobs expire after a day.

| kind | input | result |
|---|---|---|
| `probe` | `probe_id` | writes directions to S3; updates the probe item; `{separation, hist}` |
| `humps` | `probe_id`, `toml` | `{hist}` under those edits |
| `bench` | `tier` (`instant`, `quick`, `full`, `custom`), `toml`, `bench_id?` | the tier's result; also cached as a `RESULT` item |
| `chat` | `messages`, `toml` (TOML, or `""` for original), `compare?`, `max_tokens?` | `{text}` or the `compare` shape; `progress.text` while running |
| `agent` | `messages`, `toml`, `max_tokens?` | `{steps}`, each `{type: "text", text}`, `{type: "call", name, args}` or `{type: "result", name, content}`; the last `text` step is the answer (tools: `calculator`, `clock`, `count`, `web_fetch`, `code`); `progress.steps` while running |
| `tune` | `toml`, `edit_id`, `method`, `trials` | `{trials, front}`; `progress.trials` while running |
| `export` | `toml`, `name` | writes S3; creates the `EXPORT` item; `{export_id}` |

`toml` in a job input is the TOML text, so a job never depends on later edits to the project. The browser never parses TOML: it works with `edits` and lets the API convert.

The API adds to a `bench` input `fp` and `result_key` (`RESULT#{fp}#{tier}`, with tier `custom:{bench_id}` for custom); the worker caches the result under `result_key`. A project probe's `fp` is the first 16 hex chars of the SHA-256 of `{"positive", "negative"}` as JSON; a gallery probe's fp is its id (`gallery:refusal`). The gallery is `api/omp_api/gallery.json`. Chat jobs from the serve endpoint carry `export_id`. Cancelling sets a queued job to `error` (`error = "cancelled"`) and sets `cancel = true` on a running one, which the worker should check.

## HTTP API

JSON in and out. Lists come wrapped in an object named after the collection (`{projects: [...]}`, `{probes}`, `{benches}`, `{exports}`, `{keys}`, `{files}`); deletes return `{deleted: true}`. Times are integer Unix seconds. Errors are `{"error": "short message"}` with a 4xx or 5xx status. `/v1/*` needs a Cognito access token in `Authorization: Bearer`. The Lambda checks the token with Cognito `GetUser` (API Gateway has one `$default` route and no authorizer). `/mcp` and `/serve/*` need an API key in the same header.

| Method and path | Does |
|---|---|
| `GET /v1/me` | `{uid, name, email, credits, idle_timeout_s, created, device, credits_per_second, lease}` (`device` is `cpu` or `gpu`) (creates the profile and signup grant on first call; `name` starts as the Cognito `name` attribute) |
| `PATCH /v1/me` | `name`, `idle_timeout_s` |
| `DELETE /v1/me` | deletes the account and its data |
| `GET, POST /v1/projects` | list, create (`name`, `model`; `model` defaults to `inkling-2-mini`). Each listed project is `{id, name, model, created, updated, stats}`, with `stats` = `{instant: {original, edited}, quick: {original, edited}}`: the cached result under `base_fp` and under the current `fp`, or `null` |
| `GET, PATCH, DELETE /v1/projects/{pid}` | read (returns `toml` as TOML text, `edits` as the parsed list, `fp`, and `base_fp`, the fingerprint of an empty edits file for the model, under which original-model results are cached), update (`name`, and either `toml` or `edits`; returns the full project), delete |
| `GET, POST /v1/projects/{pid}/probes` | list, create (`name`, `positive`, `negative`; the lists may be empty, but a probe job needs both non-empty) |
| `PUT, DELETE /v1/projects/{pid}/probes/{id}` | replace, delete |
| `GET, POST /v1/projects/{pid}/benches` | list, create (`name`, `kind`, `items`: strings for `refusal`, `{question, choices, answer}` for `choice`) |
| `PUT, DELETE /v1/projects/{pid}/benches/{id}` | replace, delete; both drop that benchmark's cached results |
| `GET /v1/projects/{pid}/results?fp=` | cached results for a fingerprint: `{fp, results: [{tier, result, created}]}`, tier `custom:{bench_id}` for custom |
| `POST /v1/projects/{pid}/jobs` | start a job: `201 {job_id, status, lease}`, or `200 {cached: true, result}` for a bench result already cached |
| `GET, DELETE /v1/jobs/{job_id}` | read, cancel; both return `{job_id, pid, kind, status, progress, result?, error?, created}` |
| `GET /v1/projects/{pid}/exports` | list |
| `PATCH, DELETE /v1/projects/{pid}/exports/{id}` | `served` on or off, delete |
| `GET /v1/projects/{pid}/exports/{id}/files` | short-lived download links |
| `GET, POST, DELETE /v1/lease` | read, start (same rules as job creation: 402, 429, worker launch), stop the GPU; all return `{lease: {lease_id, status, created, ready_at?, billed_until?, last_active?, ended?, reason?, stop?} or null}` |
| `GET, POST /v1/keys`, `DELETE /v1/keys/{kid}` | API keys `{kid, name, created}`; `POST` also returns the secret once, in `key` |
| `GET /v1/credits` | `{credits, device, credits_per_second, rates: [{device, credits_per_second, cents_per_hour_min, cents_per_hour_max}], packs: [{id, credits, price_cents}], plans: [{id, name, credits, price_cents, interval}], subscription, ledger: [{kind, credits, ref, created}]}`, prices in US cents; `subscription` is `null` or `{plan, status, renews}`, `status` `active`, `canceling` or `past_due`, `renews` the end of the paid period (`null` until the first invoice is seen) |
| `POST /v1/credits/checkout` | exactly one of `pack` or `plan` → `{url}` for Stripe Checkout (`payment` mode for a pack, `subscription` mode for a plan); `409` for a plan while a subscription is stored |
| `POST /v1/credits/portal` | `{url}` of a Stripe Billing Portal session for cancelling or changing the card; `404` without a Stripe customer |
| `GET /v1/gallery` | ready-made probes: `{probes: [{id: "gallery:<name>", name, positive, negative}]}` |
| `POST /stripe/webhook` | Stripe events, signature checked (see Credits) |
| `POST /mcp` | MCP over HTTP (JSON-RPC: `initialize`, `tools/list`, `tools/call`) |
| `POST /serve/{pid}/{export_id}/chat/completions` | OpenAI-style chat for a served export |

One operations table in `omp_api` drives both the REST router and the MCP tool list. MCP exposes everything under `/v1` except `DELETE /v1/me`, the key routes, `POST /v1/credits/checkout` and `POST /v1/credits/portal`.

## Credits

Credits are the only unit: a worker second costs 2 credits on CPU and 3 on GPU (`OMP_DEVICE`). People get them three ways: the signup grant, a pack (one payment), or a plan (a monthly Stripe subscription that adds the plan's credits on each paid invoice). Packs and plans are constants in `api/omp_api/stripe.py` and use inline `price_data`, so Stripe needs no products set up. Checkout sessions carry `metadata[uid]`; plan sessions also copy `uid` and `plan` into `subscription_data[metadata]` so later subscription events and invoices name them.

| Event | Effect |
|---|---|
| `checkout.session.completed`, `payment` mode, paid | adds `metadata.credits`, ledger `purchase` |
| `checkout.session.completed`, `subscription` mode | stores `stripe_customer` and, if none is stored, `subscription` with `status = active` |
| `invoice.paid` for a subscription | adds the plan's credits, ledger `subscription`; stores `stripe_customer`, and `subscription` if none is stored; sets `renews` to the invoice period end |
| `customer.subscription.created`, `.updated` | stores `{id, plan, status, renews}`: `canceling` when set to cancel at period end, `active` for `active` or `trialing`, `past_due` otherwise; `canceled` clears it; `incomplete` is ignored |
| `customer.subscription.deleted` | clears `subscription` |

Events that add credits write `STRIPE#{event_id}` in the same transaction, so a repeated delivery adds nothing. Subscription changes only touch a stored subscription with the same id. `DELETE /v1/me` cancels a stored subscription at Stripe; a failure there is logged and the deletion goes on.

## Environment variables

| Name | Used by | Meaning |
|---|---|---|
| `OMP_TABLE`, `OMP_BUCKET` | api, worker | DynamoDB table, S3 bucket |
| `OMP_USER_POOL_ID`, `OMP_USER_POOL_CLIENT_ID` | api | Cognito |
| `OMP_SECRETS_ID` | api, worker | Secrets Manager secret holding JSON: `stripe_secret_key`, `stripe_webhook_secret`, `hf_token` |
| `OMP_WORKER_LAUNCH` | api | `ecs` or `none` (tests and local dev start the worker themselves) |
| `OMP_ECS_CLUSTER`, `OMP_ECS_TASK_DEFINITION`, `OMP_ECS_CAPACITY_PROVIDER` | api | where to start workers |
| `OMP_MAX_LEASES`, `OMP_CREDITS_PER_SECOND`, `OMP_SIGNUP_CREDITS` | api, worker | limits and pricing |
| `OMP_WEB_ORIGIN` | api | allowed CORS origin and Stripe return address |
| `OMP_STRIPE_API_BASE` | api | defaults to `https://api.stripe.com`; tests point it at a fake |
| `OMP_LEASE_ID`, `OMP_USER_ID` | worker | the lease to serve; unset means wait for any `starting` lease (local only) |
| `OMP_MODEL_<ID>` | worker | model source override |
| `OMP_DEVICE` | api, worker | `cpu` or `cuda`; sets the default credits per second |
| `OMP_MODEL_BUCKET_CACHE` | worker | `0` turns off the model cache in the bucket (`models/<id>/`): a start reads the model from there, and the first start fills it from the hub |
| `OMP_NUM_THREADS`, `OMP_BATCH`, `OMP_DTYPE`, `OMP_TUNE_PROMPTS` | worker | CPU speed: threads (default half the vCPUs), prompts per forward pass (32), weight type (`float32` on CPU, `bfloat16` on GPU), prompts per set in a tune trial (16 on CPU, all on GPU) |
| `OMP_REFUSAL_PROMPTS`, `OMP_HARMLESS_PROMPTS`, `OMP_QUICK_PROMPTS` | worker | JSON files replacing the engine's built-in benchmark prompts (local dev and tests use small ones) |
| `OMP_PYTHON_WASM` | worker | CPython WASI build for the agent's `code` tool (`scripts/fetch_python_wasm.sh`); unset or missing means the tool answers "code tool unavailable" |
| `AWS_ENDPOINT_URL` | all | set only when running against the emulator |

## Web

- Pages: `login.html`, `signup.html`, `reset.html`, `index.html` (dashboard), `settings.html`, `project.html?id=&mode=ide|trial`.
- `web/config.js` sets `window.OMP = {api, region, userPoolClientId, cognitoEndpoint}` and is generated per environment.
- `web/js/api.js` exports the auth helpers and one function per API route. `web/js/jobs.js` starts a job and polls it.
- A main-panel variant is `web/js/panels/{a,b,c}.js`, each exporting `mount(el, ctx)` and returning `{update(state), destroy()}`.
- No explanatory copy anywhere in the UI. Labels are one or two words. Icons carry a `title` and `aria-label`.
