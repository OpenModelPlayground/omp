"""Edits file: parse, validate shape, dump, fingerprint. Standard library only."""

import hashlib
import json
import tomllib

VERSION = 1
MODELS = ("inkling-2-mini", "caveling-2-mini")
MAX_EDITS = 64

_NUM = (int, float)
_FIELDS = {
    "direction": {
        "probe": (str, True),
        "mode": (("remove", "strengthen", "link"), True),
        "to": (str, False),
        "strength": (_NUM, True),
        "layers": ("range", True),
        "peak": (int, False),
        "source_layer": (int, False),
        "targets": (("attn", "mlp"), False),
    },
    "expert": {
        "layers": ("range", True),
        "experts": ("ints", True),
        "mode": (("boost", "mute", "remove"), True),
        "amount": (_NUM, False),
    },
    "structure": {
        "loop_passes": (int, False),
        "loop_range": ("range", False),
        "experts_per_token": (int, False),
    },
    "merge": {
        "with": (MODELS, True),
        "ratio": (_NUM, True),
        "attn_ratio": (_NUM, False),
        "expert_ratio": (_NUM, False),
        "layers": ("range", False),
    },
}
_ORDER = {t: list(f) for t, f in _FIELDS.items()}
# Edits always apply in this order, so a merge can never dilute an edit made before it.
APPLY_ORDER = ("merge", "direction", "expert", "structure")


class EditsError(ValueError):
    pass


def _is(value, kind):
    if isinstance(value, bool):
        return False
    return isinstance(value, kind)


def _check(name, value, kind):
    if kind == "range":
        ok = isinstance(value, list) and len(value) == 2 and all(_is(v, int) for v in value)
        ok = ok and 0 <= value[0] <= value[1]
    elif kind == "ints":
        ok = isinstance(value, list) and 0 < len(value) <= 512
        ok = ok and all(_is(v, int) and v >= 0 for v in value)
    elif isinstance(kind, tuple) and all(isinstance(k, str) for k in kind):
        if name == "targets":
            ok = isinstance(value, list) and bool(value) and all(v in kind for v in value)
        else:
            ok = value in kind
    else:
        ok = _is(value, kind)
    if not ok:
        raise EditsError(f"bad value for {name}")


def validate(doc):
    """Check the shape of a parsed edits file and return it normalised."""
    if not isinstance(doc, dict):
        raise EditsError("edits file must be a table")
    if doc.get("version", VERSION) != VERSION:
        raise EditsError("unsupported version")
    model = doc.get("model")
    if model not in MODELS:
        raise EditsError("unknown model")
    edits = doc.get("edit", [])
    if not isinstance(edits, list) or len(edits) > MAX_EDITS:
        raise EditsError("bad edit list")
    out, seen = [], set()
    for raw in edits:
        if not isinstance(raw, dict):
            raise EditsError("edit must be a table")
        kind = raw.get("type")
        if kind not in _FIELDS:
            raise EditsError("unknown edit type")
        eid = raw.get("id")
        if not isinstance(eid, str) or not eid or len(eid) > 40 or eid in seen:
            raise EditsError("edit id missing or repeated")
        seen.add(eid)
        on = raw.get("on", True)
        if not isinstance(on, bool):
            raise EditsError("bad value for on")
        edit = {"id": eid, "type": kind, "on": on}
        fields = _FIELDS[kind]
        for key in raw:
            if key not in fields and key not in ("id", "type", "on"):
                raise EditsError(f"unknown field {key}")
        for name, (spec, required) in fields.items():
            if name in raw:
                _check(name, raw[name], spec)
                edit[name] = raw[name]
            elif required:
                raise EditsError(f"{kind} edit needs {name}")
        if kind == "direction":
            if not 0 <= edit["strength"] <= 2:
                raise EditsError("strength must be between 0 and 2")
            if (edit["mode"] == "link") != ("to" in edit):
                raise EditsError("to is for link edits")
        if kind == "merge":
            if edit["with"] == model:
                raise EditsError("cannot merge a model with itself")
            for name in ("ratio", "attn_ratio", "expert_ratio"):
                if name in edit and not 0 <= edit[name] <= 1:
                    raise EditsError(f"{name} must be between 0 and 1")
        out.append(edit)
    out.sort(key=lambda e: APPLY_ORDER.index(e["type"]))
    return {"version": VERSION, "model": model, "edit": out}


def parse(text):
    if len(text) > 100_000:
        raise EditsError("edits file too large")
    try:
        doc = tomllib.loads(text)
    except tomllib.TOMLDecodeError as err:
        raise EditsError(f"invalid TOML: {err}") from None
    return validate(doc)


def _value(v):
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, list):
        return "[" + ", ".join(_value(x) for x in v) + "]"
    return repr(v)


def dump(doc):
    doc = validate(doc)
    lines = [f"version = {doc['version']}", f"model = {_value(doc['model'])}"]
    for edit in doc["edit"]:
        lines += ["", "[[edit]]"]
        for key in ["id", "type", "on", *_ORDER[edit["type"]]]:
            if key in edit:
                lines.append(f"{key} = {_value(edit[key])}")
    return "\n".join(lines) + "\n"


def empty(model):
    return dump({"version": VERSION, "model": model, "edit": []})


def probes(doc):
    """Probe references used by edits that are switched on."""
    refs = []
    for edit in doc["edit"]:
        if edit["on"] and edit["type"] == "direction":
            refs += [edit["probe"]] + ([edit["to"]] if "to" in edit else [])
    return sorted(set(refs))


def fingerprint(doc, probe_fps=None):
    """Identity of what an edits file does: ids and switched-off edits do not count."""
    doc = validate(doc)
    edits = [{k: v for k, v in e.items() if k not in ("id", "on")} for e in doc["edit"] if e["on"]]
    fps = {ref: (probe_fps or {}).get(ref, "") for ref in probes(doc)}
    blob = json.dumps({"model": doc["model"], "edit": edits, "probes": fps}, sort_keys=True)
    return hashlib.sha256(blob.encode()).hexdigest()[:16]
