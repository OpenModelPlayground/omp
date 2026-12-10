"""Pure logic: no emulator needed."""

import base64
import hashlib
import hmac
import json
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from omp_api import db, handler, jobs, leases, mcp, ops, schema, stripe
from omp_api.util import ApiError

TOML = """version = 1
model = "inkling-2-mini"

[[edit]]
id = "e1"
type = "direction"
probe = "gallery:refusal"
mode = "remove"
strength = 1.0
layers = [2, 3]
"""


@pytest.mark.parametrize(
    "method,path,name,params",
    [
        ("GET", "/v1/me", "get_me", {}),
        ("DELETE", "/v1/me", "delete_me", {}),
        ("GET", "/v1/projects/p_abc", "get_project", {"pid": "p_abc"}),
        ("PUT", "/v1/projects/p_a/probes/pr_b", "replace_probe", {"pid": "p_a", "id": "pr_b"}),
        ("GET", "/v1/jobs/l_x.0001.ab", "get_job", {"job_id": "l_x.0001.ab"}),
        ("GET", "/v1/projects/p_a/exports/x_b/files", "export_files", {"pid": "p_a", "id": "x_b"}),
        ("POST", "/v1/credits/checkout", "checkout", {}),
    ],
)
def test_router_matches(method, path, name, params):
    op, got = ops.match(method, path)
    assert op.name == name and got == params


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/v1/projects/p_a/probes/x"),
        ("POST", "/v1/me"),
        ("GET", "/v1/projects/a#b"),
        ("GET", "/v1/projects/a/b"),
        ("GET", "/v1/projects/"),
        ("GET", "/v2/me"),
    ],
)
def test_router_rejects(method, path):
    assert ops.match(method, path) == (None, None)


def test_operation_names_unique_and_routes_unique():
    assert len({op.name for op in ops.OPS}) == len(ops.OPS)
    assert len({(op.method, op.path) for op in ops.OPS}) == len(ops.OPS)


def test_schema():
    s = schema.obj(
        {"a": {"type": "integer", "minimum": 1, "maximum": 3}, "b": schema.strings(2, 5)}, ["a"]
    )
    assert schema.check(s, {"a": 2, "b": ["x"]})
    for bad in [{}, {"a": True}, {"a": 4}, {"a": 1, "c": 1}, {"a": 1, "b": ["toolong"]}]:
        with pytest.raises(ApiError) as err:
            schema.check(s, bad)
        assert err.value.status == 400
    with pytest.raises(ApiError):
        schema.check(s, {"a": 1, "b": ["x", "y", "z"]})
    with pytest.raises(ApiError):
        schema.check(schema.ID, "a#b")


def test_probe_and_job_limits():
    ok = {"name": "p", "positive": ["a"] * 512, "negative": ["b"]}
    schema.check(ops.PROBE, ok)
    for bad in [ok | {"positive": ["a"] * 513}, ok | {"negative": ["x" * 2001]}, ok | {"name": ""}]:
        with pytest.raises(ApiError):
            schema.check(ops.PROBE, bad)
    chat = {"messages": [{"role": "user", "content": "hi"}], "toml": ""}
    project = {"model": "inkling-2-mini"}
    assert jobs.check_input("p_x", project, "chat", chat)["toml"] == ""
    bad_inputs = [
        ("chat", chat | {"max_tokens": 1025}),
        ("chat", chat | {"messages": [{"role": "user", "content": "x" * 20_000}] * 2}),
        ("chat", chat | {"messages": [{"role": "robot", "content": "x"}]}),
        ("chat", chat | {"toml": "not toml ["}),
        ("chat", chat | {"toml": TOML.replace("inkling", "caveling")}),
        ("tune", {"toml": TOML, "edit_id": "e1", "method": "tpe", "trials": 257}),
        ("tune", {"toml": "", "edit_id": "e1", "method": "tpe", "trials": 4}),
        ("bench", {"tier": "huge", "toml": ""}),
        ("export", {"toml": "", "name": "x"}),
        ("nope", {}),
    ]
    for kind, data in bad_inputs:
        with pytest.raises(ApiError) as err:
            jobs.check_input("p_x", project, kind, data)
        assert err.value.status == 400, (kind, data)


def test_bench_input_gets_fingerprint_and_cache_key():
    project = {"model": "inkling-2-mini"}
    a = jobs.check_input("p_x", project, "bench", {"tier": "instant", "toml": TOML})
    b = jobs.check_input(
        "p_x", project, "bench", {"tier": "instant", "toml": TOML.replace('"e1"', '"zz"')}
    )
    assert a["fp"] == b["fp"] and a["result_key"] == f"RESULT#{a['fp']}#instant"
    empty = jobs.check_input("p_x", project, "bench", {"tier": "quick", "toml": ""})
    assert empty["fp"] != a["fp"]


def sign(body, secret="whsec", t=None):
    t = t or int(time.time())
    sig = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={t},v1={sig}"


def test_stripe_signature():
    body = b'{"id": "evt_1"}'
    assert stripe.verify(sign(body), body, "whsec")
    assert not stripe.verify(sign(body), body + b" ", "whsec")
    assert not stripe.verify(sign(body, "other"), body, "whsec")
    assert not stripe.verify(sign(body, t=int(time.time()) - 301), body, "whsec")
    assert not stripe.verify(None, body, "whsec")
    assert not stripe.verify("t=abc,v1=00", body, "whsec")
    good = sign(body).split(",")[1]
    assert stripe.verify(f"t={int(time.time())},v1=deadbeef,{good}", body, "whsec")
    assert not stripe.verify(sign(body), body, "")


def test_mcp_tools_follow_the_table():
    names = {t["name"] for t in mcp.tools()}
    assert names == {op.name for op in ops.OPS if op.mcp}
    excluded = {"delete_me", "list_keys", "create_key", "delete_key", "checkout", "billing_portal"}
    assert names.isdisjoint(excluded)
    assert {op.name for op in ops.OPS if op.path.startswith("/v1")} - names == excluded
    get_project = next(t for t in mcp.tools() if t["name"] == "get_project")
    assert get_project["inputSchema"]["required"] == ["pid"]


def test_mcp_protocol_without_tools():
    def rpc(msg):
        return mcp.handle(None, json.dumps(msg).encode())

    status, body = rpc({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
    assert status == 200 and body["result"]["capabilities"] == {"tools": {"listChanged": False}}
    assert rpc({"jsonrpc": "2.0", "method": "notifications/initialized"}) == (202, None)
    assert rpc({"jsonrpc": "2.0", "id": 2, "method": "ping"})[1]["result"] == {}
    assert rpc({"jsonrpc": "2.0", "id": 3, "method": "nope"})[1]["error"]["code"] == -32601
    assert mcp.handle(None, b"{")[1]["error"]["code"] == -32700
    call = {"name": "delete_me", "arguments": {}}
    err = rpc({"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": call})[1]
    assert err["error"]["code"] == -32602


def test_dynamo_values_round_trip():
    item = {"a": 1, "b": -2.5, "c": "x", "d": [True, None, {"e": [1, 2]}], "f": {}}
    assert db.unmarshal(db.marshal(item)) == item


def event(method, path, body="", b64=False, headers=None):
    ctx = {"http": {"method": method, "path": path}}
    return {
        "rawPath": path,
        "requestContext": ctx,
        "headers": headers or {},
        "body": base64.b64encode(body.encode()).decode() if b64 else body,
        "isBase64Encoded": b64,
    }


def test_handler_edges(monkeypatch):
    monkeypatch.setenv("OMP_WEB_ORIGIN", "https://app.example")
    r = handler.handler(event("OPTIONS", "/v1/me"), None)
    assert r["statusCode"] == 204
    assert r["headers"]["Access-Control-Allow-Origin"] == "https://app.example"
    assert handler.handler(event("GET", "/nope"), None)["statusCode"] == 404
    assert handler.handler(event("GET", "/v1/me"), None)["statusCode"] == 401
    monkeypatch.setenv("OMP_USER_POOL_ID", "us-east-1_pool")
    monkeypatch.setenv("OMP_USER_POOL_CLIENT_ID", "client")
    good = {"sub": "u", "token_use": "access", "client_id": "client", "exp": int(time.time()) + 60}
    good["iss"] = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_pool"
    for claims in [
        good | {"token_use": "id"},
        good | {"client_id": "other"},
        good | {"iss": "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_other"},
        good | {"exp": int(time.time()) - 1},
    ]:
        payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
        headers = {"Authorization": f"Bearer x.{payload}.y"}
        r = handler.handler(event("GET", "/v1/me", headers=headers), None)
        assert r["statusCode"] == 401, claims
    r = handler.handler(event("GET", "/v1/me", headers={"Authorization": "Bearer abc"}), None)
    assert r["statusCode"] == 401
    big = "x" * (handler.MAX_BODY + 1)
    r = handler.handler(event("POST", "/mcp", big, b64=True), None)
    assert r["statusCode"] == 413 and json.loads(r["body"]) == {"error": "request too large"}
    r = handler.handler(event("POST", "/mcp", "{}", headers={"Authorization": "Bearer x"}), None)
    assert r["statusCode"] == 401
    assert handler.SERVE_RE.match("/serve/p_a/x_b/chat/completions")
    assert not handler.SERVE_RE.match("/serve/p_a/x#b/chat/completions")


def test_checkout_against_a_local_fake_stripe(monkeypatch):
    seen = []

    class FakeStripe(BaseHTTPRequestHandler):
        def do_POST(self):
            raw = self.rfile.read(int(self.headers["Content-Length"])).decode()
            seen.append((self.path, dict(self.headers), dict(urllib.parse.parse_qsl(raw))))
            ok = self.headers["Authorization"] == "Bearer sk_test_local"
            body = json.dumps({"id": "cs_1", "url": "https://pay.example/cs_1"}).encode()
            self.send_response(200 if ok else 401)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), FakeStripe)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("OMP_STRIPE_API_BASE", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("OMP_WEB_ORIGIN", "https://app.example")
    monkeypatch.setattr(stripe, "secret", lambda name: "sk_test_local")
    try:
        assert stripe.checkout("user-1", "medium") == {"url": "https://pay.example/cs_1"}
        path, headers, form = seen[0]
        assert path == "/v1/checkout/sessions"
        assert headers["Content-Type"] == "application/x-www-form-urlencoded"
        assert form["mode"] == "payment"
        assert form["metadata[uid]"] == "user-1" and form["metadata[credits]"] == "18000"
        assert form["line_items[0][price_data][unit_amount]"] == "420690"
        assert form["success_url"].startswith("https://app.example/settings.html")
        monkeypatch.setattr(stripe, "secret", lambda name: "sk_wrong")
        with pytest.raises(ApiError) as err:
            stripe.checkout("user-1", "medium")
        assert err.value.status == 502
        with pytest.raises(ApiError) as err:
            stripe.checkout("user-1", "gigantic")
        assert err.value.status == 400
    finally:
        server.shutdown()


def test_dead_lease_rules():
    t = 10_000
    starting = {"status": "starting", "created": t - 300, "last_active": t - 300}
    assert not leases.is_dead(starting, t)
    assert leases.is_dead(starting | {"created": t - 901, "last_active": t - 901}, t)
    assert leases.is_dead(starting | {"last_active": t - 200, "created": t - 300}, t)
    ready = {"status": "ready", "created": t, "ready_at": t - 500, "last_active": t - 500}
    assert not leases.is_dead(ready | {"billed_until": t - 100}, t)
    assert leases.is_dead(ready | {"billed_until": t - 121}, t)
    assert not leases.is_dead({"status": "ended", "created": 0}, t)
