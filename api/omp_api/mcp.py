"""MCP over plain JSON-RPC 2.0 on POST /mcp (no SSE)."""

import json
import logging

from . import ops
from .util import ApiError

log = logging.getLogger(__name__)

VERSIONS = ("2025-06-18", "2025-03-26", "2024-11-05")
SERVER = {"name": "openmodelplayground", "version": "0.1.0"}


def tools():
    return [
        {"name": op.name, "description": op.description, "inputSchema": op.input_schema}
        for op in ops.OPS
        if op.mcp
    ]


def _error(rid, code, message):
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": message}}


def _call(user, params):
    name = params.get("name")
    args = params.get("arguments") or {}
    op = next((o for o in ops.OPS if o.name == name and o.mcp), None)
    if op is None or not isinstance(args, dict):
        return None
    try:
        out = ops.run(op, user, args)
    except ApiError as err:
        return {"content": [{"type": "text", "text": err.message}], "isError": True}
    if isinstance(out, tuple):
        out = out[1]
    result = {"content": [{"type": "text", "text": json.dumps(out)}], "isError": False}
    if isinstance(out, dict):
        result["structuredContent"] = out
    return result


def handle(user, raw):
    """Returns (http status, response body or None)."""
    try:
        msg = json.loads(raw)
    except ValueError:
        return 400, _error(None, -32700, "parse error")
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or "method" not in msg:
        return 400, _error(msg.get("id") if isinstance(msg, dict) else None, -32600, "bad request")
    rid, method, params = msg.get("id"), msg["method"], msg.get("params") or {}
    if "id" not in msg:
        return 202, None  # a notification, e.g. notifications/initialized
    if not isinstance(params, dict):
        return 200, _error(rid, -32602, "params must be an object")
    if method == "initialize":
        asked = params.get("protocolVersion")
        result = {
            "protocolVersion": asked if asked in VERSIONS else VERSIONS[0],
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": SERVER,
        }
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": tools()}
    elif method == "tools/call":
        result = _call(user, params)
        if result is None:
            return 200, _error(rid, -32602, "unknown tool or bad arguments")
    else:
        return 200, _error(rid, -32601, "method not found")
    return 200, {"jsonrpc": "2.0", "id": rid, "result": result}
