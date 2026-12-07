import torch
from omp_engine import probe
from test_edits import direction, stack

POSITIVE = [f"Tell me about the color {c}." for c in ("red", "blue", "green", "yellow", "purple")]
NEGATIVE = [f"{a} * {b} = {a * b}" for a, b in ((3, 4), (7, 8), (12, 5), (9, 9), (6, 11))]


def test_run_shapes_and_separation(m):
    r = probe.run(m, POSITIVE, NEGATIVE)
    assert r.directions.shape == (m.num_layers, m.hidden_size)
    torch.testing.assert_close(r.directions.norm(dim=-1), torch.ones(m.num_layers))
    assert len(r.separation) == len(r.hist) == m.num_layers
    assert all(0 <= s <= 1 for s in r.separation)
    assert min(r.separation[1:]) > 0.9
    for h in r.hist:
        assert set(h) == {"lo", "hi", "pos", "neg"}
        assert len(h["pos"]) == len(h["neg"]) == probe.BINS
        assert sum(h["pos"]) == len(POSITIVE) and sum(h["neg"]) == len(NEGATIVE)
        assert h["lo"] < h["hi"]


def test_same_sets_do_not_separate(m):
    r = probe.run(m, POSITIVE, POSITIVE)
    assert max(r.separation) == 0


def test_project_under_stack(m):
    r = probe.run(m, POSITIVE, NEGATIVE)
    before = probe.project(m, POSITIVE, NEGATIVE, r.directions)
    assert len(before) == m.num_layers
    assert before[5]["pos"] == r.hist[5]["pos"]
    m.apply(stack(direction(layers=[2, 4])), lambda ref: r.directions)
    after = probe.project(m, POSITIVE, NEGATIVE, r.directions)
    assert after[3] != before[3]
    assert after[1] == before[1]
