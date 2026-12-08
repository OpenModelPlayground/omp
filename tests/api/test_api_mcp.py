"""API keys and MCP over JSON-RPC."""

import json

from api_helpers import Api
from omp_api import ops


def rpc(api, key, method, params=None, rid=1):
    msg = {"jsonrpc": "2.0", "id": rid, "method": method}
    if params is not None:
        msg["params"] = params
    return api.post("/mcp", msg, headers={"Authorization": f"Bearer {key}"})


def test_api_keys(emu, user):
    r = user.api.post("/v1/keys", {"name": "laptop"})
    assert r.status == 201
    key, kid = r["key"], r["kid"]
    assert key.startswith(f"omp_{user.uid}.{kid}.")
    listed = user.api.get("/v1/keys")["keys"]
    assert listed == [{"kid": kid, "name": "laptop", "created": r["created"]}]
    assert key.split(".")[-1] not in json.dumps(listed)

    anon = Api(emu)
    assert rpc(anon, key, "ping").status == 200
    # An API key is not a Cognito token, and a Cognito token is not an API key.
    assert Api(emu, key).get("/v1/me").status == 401
    assert rpc(anon, user.token, "ping").status == 401
    wrong = key[:-4] + ("aaaa" if not key.endswith("aaaa") else "bbbb")
    assert rpc(anon, wrong, "ping").status == 401
    assert rpc(anon, key.replace(kid, "k_nothere"), "ping").status == 401

    assert user.api.delete(f"/v1/keys/{kid}").status == 200
    assert user.api.delete(f"/v1/keys/{kid}").status == 404
    assert rpc(anon, key, "ping").status == 401
    assert user.api.get("/v1/keys")["keys"] == []


def test_mcp(emu, user, other):
    key = user.api.post("/v1/keys", {"name": "agent"})["key"]
    anon = Api(emu)
    r = rpc(anon, key, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}})
    assert r.status == 200
    assert r["result"]["protocolVersion"] == "2025-06-18" and "tools" in r["result"]["capabilities"]
    note = anon.post(
        "/mcp",
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers={"Authorization": f"Bearer {key}"},
    )
    assert note.status == 202 and note.body is None
    assert rpc(anon, key, "ping")["result"] == {}

    tools = rpc(anon, key, "tools/list")["result"]["tools"]
    names = [t["name"] for t in tools]
    assert names == [op.name for op in ops.OPS if op.mcp]
    for excluded in (
        "delete_me",
        "list_keys",
        "create_key",
        "delete_key",
        "checkout",
        "billing_portal",
    ):
        assert excluded not in names
    assert all(t["inputSchema"]["type"] == "object" for t in tools)

    def call(name, args, rid=2):
        r = rpc(anon, key, "tools/call", {"name": name, "arguments": args}, rid)
        assert r.status == 200 and r["id"] == rid
        return r["result"]

    made = call("create_project", {"name": "via mcp", "model": "inkling-2-mini"})
    assert made["isError"] is False
    pid = made["structuredContent"]["id"]
    assert json.loads(made["content"][0]["text"])["id"] == pid
    assert user.api.get(f"/v1/projects/{pid}")["name"] == "via mcp"
    listed = call("list_projects", {})
    assert [p["id"] for p in listed["structuredContent"]["projects"]] == [pid]
    assert listed["structuredContent"]["projects"][0]["stats"]["quick"]["edited"] is None
    me = call("get_me", {})["structuredContent"]
    assert me["uid"] == user.uid and me["credits"] == 600

    bad = call("create_project", {"name": "x", "model": "nope"})
    assert bad["isError"] is True and "model" in bad["content"][0]["text"]
    other_pid = other.api.post("/v1/projects", {"name": "theirs", "model": "inkling-2-mini"})["id"]
    hidden = call("get_project", {"pid": other_pid})
    assert hidden["isError"] is True and hidden["content"][0]["text"] == "not found"

    for name in ("delete_me", "create_key", "nonexistent"):
        r = rpc(anon, key, "tools/call", {"name": name, "arguments": {}})
        assert r["error"]["code"] == -32602
    assert user.api.get("/v1/me").status == 200
    assert rpc(anon, key, "resources/list")["error"]["code"] == -32601
    assert anon.post("/mcp", raw=b"{nope", headers={"Authorization": f"Bearer {key}"}).status == 400
