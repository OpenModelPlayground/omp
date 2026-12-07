"""Lambda entry point for API Gateway HTTP API (payload format 2.0)."""

import base64
import json
import logging
import re
import time
import urllib.parse

from . import auth, mcp, ops, serve, stripe
from .util import ApiError, env

logging.getLogger().setLevel(logging.INFO)
log = logging.getLogger("omp_api")

MAX_BODY = 512 * 1024
SERVE_RE = re.compile(r"^/serve/([A-Za-z0-9_-]{1,40})/([A-Za-z0-9_-]{1,40})/chat/completions$")
BODY_METHODS = ("POST", "PUT", "PATCH")


def cors():
    return {
        "Access-Control-Allow-Origin": env("OMP_WEB_ORIGIN", ""),
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
        "Vary": "Origin",
    }


def respond(status, body=None, headers=None):
    h = cors() | {"Cache-Control": "no-store"} | (headers or {})
    if body is None:
        return {"statusCode": status, "headers": h, "body": ""}
    h["Content-Type"] = "application/json"
    return {"statusCode": status, "headers": h, "body": json.dumps(body)}


def raw_body(event):
    body = event.get("body") or ""
    raw = base64.b64decode(body) if event.get("isBase64Encoded") else body.encode("utf-8")
    if len(raw) > MAX_BODY:
        raise ApiError(413, "request too large")
    return raw


def rest(event, headers, method, path, raw):
    op, params = ops.match(method, path)
    if op is None:
        raise ApiError(404, "not found")
    user = auth.from_token(headers)
    args = {}
    if method in BODY_METHODS and raw.strip():
        try:
            args = json.loads(raw)
        except ValueError:
            raise ApiError(400, "invalid JSON") from None
        if not isinstance(args, dict):
            raise ApiError(400, "body must be an object")
    query = urllib.parse.parse_qs(event.get("rawQueryString") or "")
    args |= {k: v[-1] for k, v in query.items() if k in op.input_schema["properties"]}
    args |= params
    out = ops.run(op, user, args)
    return (out if isinstance(out, tuple) else (op.status, out)), op.name


def dispatch(event, context):
    http = event["requestContext"]["http"]
    method, path = http["method"], event.get("rawPath") or http.get("path", "/")
    if method == "OPTIONS":
        return 204, None, {}, "options"
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    raw = raw_body(event)
    if path.startswith("/v1/"):
        (status, body), name = rest(event, headers, method, path, raw)
        return status, body, {}, name
    if method == "POST" and path == "/stripe/webhook":
        return 200, stripe.webhook(headers, raw), {}, "stripe"
    if method == "POST" and path == "/mcp":
        status, body = mcp.handle(auth.from_api_key(headers), raw)
        return status, body, {}, "mcp"
    m = SERVE_RE.match(path)
    if method == "POST" and m:
        user = auth.from_api_key(headers)
        return 200, serve.chat(user, m[1], m[2], raw, context), {}, "serve"
    raise ApiError(404, "not found")


def handler(event, context):
    start = time.time()
    name = "-"
    try:
        status, body, headers, name = dispatch(event, context)
    except ApiError as err:
        status, body, headers = err.status, {"error": err.message}, err.headers
    except Exception:
        log.exception("unhandled error")
        status, body, headers = 500, {"error": "internal error"}, {}
    log.info("%s %d %dms", name, status, (time.time() - start) * 1000)
    return respond(status, body, headers)
