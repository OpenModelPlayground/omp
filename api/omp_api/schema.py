"""A small JSON Schema subset: enough to validate inputs and to publish MCP tool schemas."""

import re

from .util import ApiError

ID = {"type": "string", "pattern": "^[A-Za-z0-9_.:-]{1,80}$"}
NAME = {"type": "string", "minLength": 1, "maxLength": 100}


def obj(props=None, required=(), **extra):
    return {
        "type": "object",
        "properties": props or {},
        "required": list(required),
        "additionalProperties": False,
        **extra,
    }


def strings(max_items, max_len, min_items=1):
    return {
        "type": "array",
        "minItems": min_items,
        "maxItems": max_items,
        "items": {"type": "string", "minLength": 1, "maxLength": max_len},
    }


def _fail(path, msg):
    raise ApiError(400, f"{path}: {msg}")


def check(schema, value, path="input"):
    if "enum" in schema and value not in schema["enum"]:
        _fail(path, "must be one of " + ", ".join(map(str, schema["enum"])))
    t = schema.get("type")
    if t == "object":
        if not isinstance(value, dict):
            _fail(path, "must be an object")
        props = schema.get("properties", {})
        for name in schema.get("required", []):
            if name not in value:
                _fail(path, f"{name} is required")
        for name, v in value.items():
            if name in props:
                check(props[name], v, f"{path}.{name}" if path != "input" else name)
            elif schema.get("additionalProperties", True) is False:
                _fail(path, f"unknown field {name}")
    elif t == "array":
        if not isinstance(value, list):
            _fail(path, "must be a list")
        if len(value) < schema.get("minItems", 0):
            _fail(path, "too few items")
        if len(value) > schema.get("maxItems", 10_000):
            _fail(path, "too many items")
        if "items" in schema:
            for i, v in enumerate(value):
                check(schema["items"], v, f"{path}[{i}]")
    elif t == "string":
        if not isinstance(value, str):
            _fail(path, "must be a string")
        if len(value) < schema.get("minLength", 0):
            _fail(path, "too short")
        if len(value) > schema.get("maxLength", 100_000):
            _fail(path, "too long")
        if "pattern" in schema and not re.search(schema["pattern"], value):
            _fail(path, "bad format")
    elif t in ("integer", "number"):
        kinds = int if t == "integer" else (int, float)
        if isinstance(value, bool) or not isinstance(value, kinds):
            _fail(path, f"must be an {t}" if t == "integer" else "must be a number")
        if value < schema.get("minimum", value) or value > schema.get("maximum", value):
            _fail(path, "out of range")
    elif t == "boolean" and not isinstance(value, bool):
        _fail(path, "must be true or false")
    return value
