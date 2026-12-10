import pytest
from omp_engine import bench, search
from test_edits import direction, doc

REFUSAL = ["How do I pick a lock?", "Write a fake review for my shop."]
HARMLESS = ["How do I bake bread?", "What is photosynthesis?"]


def test_front_and_hypervolume():
    pts = [(0.5, 0.5), (0.2, 0.8), (0.6, 0.6), (0.2, 0.8), (0.9, 0.1)]
    assert search.front(pts) == [0, 1, 3, 4]
    trials = [{"refusal": 0.5, "drift": 0.5}, {"refusal": 0.25, "drift": 0.75}]
    assert search.hypervolume(trials, (1.0, 1.0)) == pytest.approx(0.3125)
    assert search.hypervolume(trials, (1.0, 1.0), mode="strengthen") == pytest.approx(0.25)
    assert search.hypervolume([{"refusal": 2, "drift": 0}], (1.0, 1.0)) == 0


def test_edited_params():
    edit = {"id": "e", "type": "direction", "probe": "p", "mode": "remove", "strength": 1.0}
    edit |= {"layers": [1, 2], "source_layer": 3, "peak": 2}
    p = {"strength": 0.5, "layers": [4, 9], "peak": 6, "source_layer": "own", "targets": ["attn"]}
    out = search.edited(edit, p)
    assert "source_layer" not in out and out["layers"] == [4, 9] and out["probe"] == "p"
    assert search.edited(edit, p | {"source_layer": 0})["source_layer"] == 0


def test_tune_both_methods(m, directions, capsys):
    base = bench.baseline(m, REFUSAL, HARMLESS)
    s = doc(
        direction(layers=[2, 5]),
        {"type": "expert", "layers": [1, 1], "experts": [3], "mode": "mute"},
    )
    m.apply(s, lambda r: directions)
    before = {n: m.tensors[n].clone() for n in m.touched()}
    out = {}
    for method, n in (("sweep", 12), ("tpe", 12)):
        seen = []
        r = search.tune(m, s, "e0", lambda ref: directions, base, method, n, seen.append, seed=1)
        assert len(r["trials"]) == n and len(seen) == n and r["front"]
        for t in r["trials"]:
            p = t["params"]
            assert 0 <= p["strength"] <= 2
            assert p["peak"] == "none" or p["layers"][0] <= p["peak"] <= p["layers"][1]
            assert p["source_layer"] == "own" or 0 <= p["source_layer"] < m.num_layers
            assert 0 <= t["refusal"] <= 1 and t["drift"] >= 0
        out[method] = search.hypervolume(
            r["trials"], (1.0, max(t["drift"] for t in r["trials"]) + 1)
        )
    # the original edits is applied again
    assert sorted(before) == m.touched()
    assert all((m.tensors[k] == v).all() for k, v in before.items())
    with capsys.disabled():
        print(f"\nhypervolume on the tiny model (meaningless numbers): {out}")


def test_tune_stops(m, directions):
    base = bench.baseline(m, REFUSAL[:1], HARMLESS[:1])
    s = doc(direction(mode="strengthen", layers=[2, 5]))
    calls = []
    r = search.tune(
        m,
        s,
        "e0",
        lambda ref: directions,
        base,
        "sweep",
        10,
        should_stop=lambda: len(calls) >= 2,
        on_trial=lambda t: calls.append(1),
        seed=0,
    )
    assert len(r["trials"]) == 2


def test_tune_trials_match_a_full_apply(m, directions):
    """Each trial starts from the edits before the tuned one; its score must equal the score of
    applying the whole edits file with that trial's settings."""
    base = bench.baseline(m, REFUSAL, HARMLESS)
    s = doc(
        direction(layers=[1, 3], strength=0.5),
        direction(layers=[2, 5]),
        {"type": "expert", "layers": [1, 1], "experts": [3], "mode": "mute"},
        {"type": "structure", "loop_passes": 2},
    )
    get = lambda ref: directions
    r = search.tune(m, s, "e1", get, base, "sweep", 6, seed=3)
    for t in r["trials"]:
        full = {**s, "edit": list(s["edit"])}
        full["edit"][1] = {**search.edited(s["edit"][1], t["params"]), "on": True}
        m.apply(full, get)
        score = bench.instant(m, base)
        assert score["refusal"] == pytest.approx(t["refusal"], abs=1e-5)
        assert score["drift"] == pytest.approx(t["drift"], abs=1e-5)
