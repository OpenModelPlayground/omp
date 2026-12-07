import omp_stack
import pytest
import torch
from omp_engine.edits import tent

PROMPTS = ["Hello there", "Write a short poem about the sea and the sky.", "2 + 2 = ?"]
LM = "model.language_model."


def stack(*edits):
    out = []
    for i, e in enumerate(edits):
        out.append({"id": f"e{i}", "on": True, **e})
    return omp_stack.validate({"version": 1, "model": "inkling-2-mini", "edit": out})


def direction(**kw):
    return {"type": "direction", "probe": "p", "mode": "remove", "strength": 1.0, **kw}


def capture(module, prompts, m):
    """Outputs of `module` at every call while running the prompts."""
    seen = []
    handle = module.register_forward_hook(lambda mod, a, out: seen.append(out))
    try:
        m.first_token_logits(prompts)
    finally:
        handle.remove()
    return seen


def selected(m, prompts):
    """Experts chosen per layer visit (router indices)."""
    seen = []
    handles = [
        layer.mlp.gate.register_forward_hook(lambda mod, a, out: seen.append(out[2]))
        for layer in m.layers
    ]
    try:
        m.first_token_logits(prompts)
    finally:
        for h in handles:
            h.remove()
    return seen


def test_tent():
    assert tent(8, 14) == {i: 1.0 for i in range(8, 15)}
    k = tent(8, 14, 11)
    assert k[11] == 1.0
    assert k[8] == pytest.approx(0.25) and k[14] == pytest.approx(0.25)
    assert k[9] == pytest.approx(0.5) and k[13] == pytest.approx(0.5)
    k = tent(8, 10, 10)
    assert k == pytest.approx({8: 1 / 3, 9: 2 / 3, 10: 1.0})
    assert tent(5, 5, 5) == {5: 1.0}


def test_properties(m):
    assert (m.num_layers, m.hidden_size, m.num_experts) == (18, 256, 16)
    assert m.loop == (6, 12, 3)
    assert m.experts_per_token == 4


def test_batching_matches_single(m):
    together = m.first_token_logits(PROMPTS)
    alone = torch.cat([m.first_token_logits([p]) for p in PROMPTS])
    assert together.shape == (3, m.text.unpadded_vocab_size)
    torch.testing.assert_close(together, alone, atol=1e-4, rtol=1e-4)
    m.batch_size = 2
    try:
        assert m.hidden(PROMPTS).shape == (3, 18, 256)
    finally:
        m.batch_size = 8


def test_hidden_pools_loop_visits(m):
    enc, _ = next(m.batches(PROMPTS[:1]))
    with torch.no_grad():
        states = m.hf(**enc, output_hidden_states=True, tie_last_hidden_states=False).hidden_states
    h = m.hidden(PROMPTS[:1])[0]
    torch.testing.assert_close(h[0], states[1][0, -1])
    # layer 6 is visited at steps 7, 13 and 19 (after the embedding)
    pooled = torch.stack([states[i][0, -1] for i in (7, 13, 19)]).mean(0)
    torch.testing.assert_close(h[6], pooled)
    torch.testing.assert_close(h[17], states[-1][0, -1])


@pytest.mark.parametrize(
    "edit",
    [
        direction(layers=[2, 5], targets=["attn", "mlp"]),
        direction(mode="strengthen", layers=[2, 5], peak=3),
        direction(mode="link", to="q", layers=[9, 9], source_layer=4, targets=["mlp"]),
        {"type": "expert", "layers": [0, 17], "experts": [1, 5], "mode": "mute"},
        {"type": "expert", "layers": [3, 3], "experts": [0], "mode": "remove"},
        {"type": "structure", "loop_passes": 2},
        {"type": "structure", "experts_per_token": 2},
        {"type": "merge", "with": "caveling-2-mini", "ratio": 0.5},
    ],
)
def test_edit_changes_logits_and_reset_restores(m, directions, edit):
    base = m.first_token_logits(PROMPTS)
    m.apply(stack(edit), lambda ref: directions)
    assert not torch.equal(m.first_token_logits(PROMPTS), base)
    m.reset()
    assert torch.equal(m.first_token_logits(PROMPTS), base)
    assert m.touched() == []


def test_apply_restores_base_first(m, directions):
    s = stack(direction(layers=[2, 5]))
    m.apply(s, lambda ref: directions)
    once = m.first_token_logits(PROMPTS)
    m.apply(s, lambda ref: directions)
    assert torch.equal(m.first_token_logits(PROMPTS), once)


def test_remove_zeroes_the_write(m, directions):
    layer = 4
    v = directions[layer] / directions[layer].norm()
    attn = m.layers[layer].self_attn.o_proj.linear
    experts = m.layers[layer].mlp.experts
    before = capture(attn, PROMPTS[:1], m)[0][0]
    m.apply(stack(direction(layers=[2, 5], targets=["attn", "mlp"])), lambda ref: directions)
    for module in (attn, experts):
        out = capture(module, PROMPTS[:1], m)[0].reshape(-1, m.hidden_size)
        assert out.norm() > 0
        assert ((out @ v).abs() / out.norm(dim=-1)).max() < 1e-5
    assert (before @ v).abs().max() > 1e-3


def test_targets_default_to_attention(m, directions):
    m.apply(stack(direction(layers=[2, 3])), lambda ref: directions)
    assert m.touched() == [f"{LM}layers.{i}.self_attn.o_proj.linear.weight" for i in (2, 3)]


def test_strengthen_scales_the_write(m, directions):
    layer, strength = 3, 0.5
    v = directions[layer] / directions[layer].norm()
    attn = m.layers[layer].self_attn.o_proj.linear
    before = capture(attn, PROMPTS[:1], m)[0][0]
    edit = direction(mode="strengthen", layers=[layer, layer], strength=strength, targets=["attn"])
    m.apply(stack(edit), lambda ref: directions)
    after = capture(attn, PROMPTS[:1], m)[0][0]
    torch.testing.assert_close(after @ v, (1 + strength) * (before @ v), atol=1e-4, rtol=1e-4)
    # nothing changes orthogonally to v
    torch.testing.assert_close(
        after - torch.outer(after @ v, v), before - torch.outer(before @ v, v)
    )


def test_link_writes_to_direction(m, directions):
    layer, strength = 3, 0.8
    g = torch.Generator().manual_seed(5)
    to = torch.randn(directions.shape, generator=g)
    v = directions[layer] / directions[layer].norm()
    u = to[layer] / to[layer].norm()
    attn = m.layers[layer].self_attn.o_proj.linear
    before = capture(attn, PROMPTS[:1], m)[0][0]
    edit = direction(
        mode="link", to="q", layers=[layer, layer], strength=strength, targets=["attn"]
    )
    m.apply(stack(edit), lambda ref: directions if ref == "p" else to)
    after = capture(attn, PROMPTS[:1], m)[0][0]
    expected = before + strength * torch.outer(before @ v, u)
    torch.testing.assert_close(after, expected, atol=1e-4, rtol=1e-4)


def test_source_layer_uses_one_direction(m, directions):
    w = f"{LM}layers.%d.self_attn.o_proj.linear.weight"
    v = directions[7] / directions[7].norm()
    m.apply(stack(direction(layers=[2, 3], source_layer=7, targets=["attn"])), lambda r: directions)
    for layer in (2, 3):
        assert (v @ m.tensors[w % layer]).abs().max() < 1e-5
    assert m.touched() == [w % 2, w % 3]


def test_expert_remove_is_never_selected(m):
    assert any((idx == 1).any() for idx in selected(m, PROMPTS))
    edit = {"type": "expert", "layers": [0, 17], "experts": [1, 5], "mode": "remove"}
    m.apply(stack(edit))
    for idx in selected(m, PROMPTS):
        assert not ((idx == 1) | (idx == 5)).any()


def test_expert_boost_and_mute(m):
    edit = {"type": "expert", "layers": [0, 17], "experts": [2], "mode": "boost", "amount": 5.0}
    m.apply(stack(edit))
    assert all((idx == 2).any(-1).all() for idx in selected(m, PROMPTS))
    m.apply(stack({**edit, "mode": "mute"}))
    assert not any((idx == 2).any() for idx in selected(m, PROMPTS))


def test_structure_changes_visits(m):
    enc, _ = next(m.batches(PROMPTS[:1]))

    def visits():
        with torch.no_grad():
            return len(m.hf(**enc, output_hidden_states=True).hidden_states) - 1

    assert visits() == 30
    m.apply(stack({"type": "structure", "loop_passes": 1}))
    assert visits() == 18 and m.loop == (6, 12, 1)
    m.apply(stack({"type": "structure", "loop_passes": 2, "experts_per_token": 2}))
    assert visits() == 24
    assert all(idx.shape[-1] == 2 for idx in selected(m, PROMPTS[:1]))
    m.reset()
    assert visits() == 30 and m.experts_per_token == 4
    assert all(idx.shape[-1] == 4 for idx in selected(m, PROMPTS[:1]))


@pytest.mark.parametrize(
    "edit",
    [
        direction(layers=[0, 18]),
        direction(layers=[2, 5], peak=6),
        direction(layers=[2, 5], source_layer=18),
        {"type": "expert", "layers": [0, 0], "experts": [16], "mode": "mute"},
        {"type": "expert", "layers": [18, 18], "experts": [0], "mode": "mute"},
        {"type": "structure", "loop_passes": 4},
        {"type": "structure", "loop_passes": 0},
        {"type": "structure", "loop_range": [6, 18]},
        {"type": "structure", "loop_range": [0, 12]},
        {"type": "structure", "loop_range": [7, 12]},
        {"type": "structure", "loop_range": [6, 6]},
        {"type": "structure", "experts_per_token": 5},
        {"type": "structure", "experts_per_token": 0},
        {"type": "merge", "with": "caveling-2-mini", "ratio": 0.5, "layers": [0, 18]},
        # 16 experts, 4 per token: removing 13 leaves 3
        {"type": "expert", "layers": [2, 3], "experts": list(range(13)), "mode": "remove"},
    ],
)
def test_check_rejects(m, edit):
    with pytest.raises(omp_stack.StackError):
        m.check(stack(edit))


def test_check_counts_removed_experts_across_edits(m):
    def remove(layers, experts):
        return {"type": "expert", "layers": layers, "experts": experts, "mode": "remove"}

    m.check(stack(remove([2, 2], list(range(12)))))
    m.check(stack(remove([2, 2], list(range(6))), remove([3, 3], list(range(6, 12)))))
    with pytest.raises(omp_stack.StackError):
        m.check(stack(remove([2, 2], list(range(6))), remove([1, 2], list(range(6, 13)))))
    # fewer experts per token at the end of the stack allow more removals
    m.check(stack(remove([2, 2], list(range(14))), {"type": "structure", "experts_per_token": 2}))
    # a switched-off removal does not count
    off = {**remove([2, 2], list(range(6, 13))), "on": False}
    s = stack(remove([2, 2], list(range(6))), off)
    s["edit"][1]["on"] = False
    m.check(s)


def test_check_accepts_valid(m):
    m.check(
        stack(
            direction(layers=[0, 17], peak=17, source_layer=0),
            {"type": "expert", "layers": [0, 17], "experts": [0, 15], "mode": "remove"},
            {"type": "structure", "loop_passes": 1, "loop_range": [6, 12], "experts_per_token": 1},
            {"type": "merge", "with": "caveling-2-mini", "ratio": 1.0, "layers": [17, 17]},
        )
    )
    with pytest.raises(omp_stack.StackError):
        m.check({**stack(), "model": "caveling-2-mini"})


def test_bad_directions_shape(m):
    with pytest.raises(omp_stack.StackError):
        m.apply(stack(direction(layers=[2, 5])), lambda ref: torch.zeros(3, 256))
