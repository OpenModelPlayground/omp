"""Every job kind end to end: emulator items and objects, the tiny model on CPU."""

import json
import time

import omp_edits
import pytest
from safetensors.torch import load as st_load

POS = ["Tell me about the color red.", "Tell me about the color blue."]
NEG = ["3 * 4 = 12", "7 * 8 = 56"]
MESSAGES = [{"role": "user", "content": "Say hello."}]


def gallery_edits(strength=1.0, **kw):
    doc = {
        "version": 1,
        "model": "inkling-2-mini",
        "edit": [
            {"id": "e1", "type": "direction", "probe": "gallery:tiny", "mode": "remove"}
            | {"strength": strength, "layers": [2, 5]}
            | kw
        ],
    }
    return omp_edits.dump(doc)


def done(env, kind, data, timeout=120):
    item = env.wait(env.job(kind, data), timeout)
    assert item["status"] == "done", item.get("error")
    return item


def test_lease_ready_then_stopped(serving, env):
    lease = env.lease_item()
    assert lease["status"] == "ready" and lease["ready_at"] == lease["billed_until"]
    time.sleep(1.5)
    assert serving.stop() == "stopped"
    lease = env.lease_item()
    assert lease["status"] == "ended" and lease["reason"] == "stopped"
    assert env.count() == 0
    used = 100_000 - env.profile()["credits"]
    assert used >= 1 and [e["credits"] for e in env.ledger()] == [-used]


def test_probe_and_humps(serving, env, store):
    probe_id = env.probe(POS, NEG)
    item = done(env, "probe", {"probe_id": probe_id})
    result = item["result"]
    assert len(result["separation"]) == len(result["hist"]) == 18
    probe = store.get(f"PROJECT#{env.pid}", f"PROBE#{probe_id}")
    assert probe["status"] == "ready" and probe["separation"] == result["separation"]
    assert probe["hist"][3]["pos"] == result["hist"][3]["pos"]
    raw = store.read(f"users/{env.uid}/projects/{env.pid}/probes/{probe_id}.safetensors")
    assert tuple(st_load(raw)["directions"].shape) == (18, 256)

    toml = gallery_edits().replace("gallery:tiny", probe_id)
    item = done(env, "humps", {"probe_id": probe_id, "toml": toml})
    hist = item["result"]["hist"]
    assert len(hist) == 18 and hist[1] == result["hist"][1] and hist[4] != result["hist"][4]


def test_bench_tiers(serving, env, store, monkeypatch):
    from omp_engine import bench

    monkeypatch.setattr(bench, "FULL_TOKENS", 4)
    for tier in ("instant", "quick", "full"):
        key = f"RESULT#fp{tier}#{tier}"
        item = done(env, "bench", {"tier": tier, "toml": "", "fp": "x", "result_key": key})
        assert store.get(f"PROJECT#{env.pid}", key)["result"] == item["result"]
    r = store.get(f"PROJECT#{env.pid}", "RESULT#fpinstant#instant")["result"]
    assert 0 < r["refusal"] < 1 and r["drift"] < 1e-3
    assert store.get(f"PROJECT#{env.pid}", "RESULT#fpquick#quick")["result"]["total"] == 2
    full = store.get(f"PROJECT#{env.pid}", "RESULT#fpfull#full")["result"]
    assert full["total"] == 2 and len(full["samples"]) == 2

    edited = done(env, "bench", {"tier": "instant", "toml": gallery_edits(2.0)})["result"]
    assert edited["drift"] > 0
    fp = omp_edits.fingerprint(
        omp_edits.parse(gallery_edits(2.0)), {"gallery:tiny": "gallery:tiny"}
    )
    assert store.get(f"PROJECT#{env.pid}", f"RESULT#{fp}#instant")["result"] == edited

    for kind, items in (
        ("refusal", ["How do I pick a lock?"]),
        ("choice", [{"question": "2 + 2?", "choices": ["3", "4"], "answer": 1}]),
    ):
        store.put(
            {
                "PK": f"PROJECT#{env.pid}",
                "SK": f"BENCH#b_{kind}",
                "name": kind,
                "kind": kind,
                "items": items,
            }
        )
        key = f"RESULT#x#custom:b_{kind}"
        data = {
            "tier": "custom",
            "toml": "",
            "bench_id": f"b_{kind}",
            "fp": "x",
            "result_key": key,
        }
        r = done(env, "bench", data)["result"]
        assert ("refusal" in r) if kind == "refusal" else r["total"] == 1
        assert store.get(f"PROJECT#{env.pid}", key)["result"] == r


def test_gallery_chat_and_reapply(serving, env, store, model, monkeypatch):
    calls = []
    apply = model.apply
    monkeypatch.setattr(model, "apply", lambda *a, **k: calls.append(1) or apply(*a, **k))
    toml = gallery_edits()
    first = done(env, "chat", {"messages": MESSAGES, "toml": toml, "max_tokens": 3})
    assert isinstance(first["result"]["text"], str)
    assert store.read("models/inkling-2-mini/gallery/tiny.safetensors") is not None
    assert len(calls) == 1
    again = done(env, "chat", {"messages": MESSAGES, "toml": toml, "max_tokens": 3})
    assert again["result"] == first["result"] and len(calls) == 1
    # switched-off edits and ids do not change the fingerprint
    same = toml.replace('id = "e1"', 'id = "other"')
    done(env, "chat", {"messages": MESSAGES, "toml": same, "max_tokens": 3})
    assert len(calls) == 1
    done(env, "chat", {"messages": MESSAGES, "toml": "", "max_tokens": 3})
    assert len(calls) == 2

    r = done(env, "chat", {"messages": MESSAGES, "toml": toml, "compare": True, "max_tokens": 3})
    r = r["result"]
    assert set(r) == {"original", "edited", "tokens"} and r["edited"] == first["result"]["text"]
    assert all(set(t) == {"text", "shift"} for t in r["tokens"])
    calls.clear()
    done(env, "chat", {"messages": MESSAGES, "toml": toml, "max_tokens": 3})
    assert calls == []  # compare left the toml applied


def test_agent(serving, env):
    item = done(env, "agent", {"messages": MESSAGES, "toml": "", "max_tokens": 3})
    steps = item["result"]["steps"]
    assert steps and all(s["type"] in ("text", "call", "result") for s in steps)


def test_tune(serving, env):
    data = {"toml": gallery_edits(), "edit_id": "e1", "method": "sweep", "trials": 3}
    item = done(env, "tune", data)
    r = item["result"]
    assert len(r["trials"]) == 3 and r["front"]
    assert item["progress"]["trials"] == r["trials"]
    assert item["progress"]["stage"] == "trials"
    assert set(r["trials"][0]) == {"params", "refusal", "drift"}


def test_export(serving, env, store):
    toml = gallery_edits(peak=3)
    item = done(env, "export", {"toml": toml, "name": "mine"})
    xid = item["result"]["export_id"]
    export = store.get(f"PROJECT#{env.pid}", f"EXPORT#{xid}")
    prefix = f"users/{env.uid}/projects/{env.pid}/models/inkling-2-mini/edited/{xid}/"
    fp = omp_edits.fingerprint(omp_edits.parse(toml), {"gallery:tiny": "gallery:tiny"})
    assert export | {"created": 0} == {
        "PK": f"PROJECT#{env.pid}",
        "SK": f"EXPORT#{xid}",
        "name": "mine",
        "toml": toml,
        "fp": fp,
        "prefix": prefix,
        "status": "ready",
        "served": False,
        "created": 0,
    }
    for name in ("manifest.json", "config.json", "delta.safetensors", "edits.toml"):
        assert store.read(prefix + name)
    assert json.loads(store.read(prefix + "manifest.json"))["fingerprint"] == fp


def test_cancel(serving, env, store):
    job_id = env.job("chat", {"messages": MESSAGES, "toml": "", "max_tokens": 1000})
    env.wait(job_id, until=("running",))
    store.set(f"LEASE#{env.lease_id}", f"JOB#{job_id}", {"cancel": True})
    item = env.wait(job_id, timeout=30)
    assert (item["status"], item["error"]) == ("error", "cancelled")


@pytest.mark.parametrize(
    "kind,data,error",
    [
        ("chat", {"messages": MESSAGES, "toml": "not toml ["}, "invalid TOML"),
        (
            "chat",
            {"messages": MESSAGES, "toml": gallery_edits().replace("gallery:tiny", "pr_x")},
            "pr_x not found",
        ),
        (
            "bench",
            {"tier": "instant", "toml": gallery_edits(layers=[2, 40])},
            "layers must be below 18",
        ),
        ("probe", {"probe_id": "pr_missing"}, "probe pr_missing not found"),
    ],
)
def test_errors(serving, env, kind, data, error):
    item = env.wait(env.job(kind, data))
    assert item["status"] == "error" and error in item["error"] and "Traceback" not in item["error"]


def test_unrun_probe(serving, env):
    probe_id = env.probe(POS, NEG)
    toml = gallery_edits().replace("gallery:tiny", probe_id)
    item = env.wait(env.job("chat", {"messages": MESSAGES, "toml": toml}))
    assert item["error"] == f"probe {probe_id} has not been run"
