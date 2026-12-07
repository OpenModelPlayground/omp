import pytest
import torch
from conftest import PERTURBED_ATTN, PERTURBED_EXPERTS
from test_edits import LM, PROMPTS, direction, stack
from transformers import Inkling2LoopForConditionalGeneration

MERGE = {"type": "merge", "with": "caveling-2-mini"}


@pytest.fixture(scope="module")
def other(other_dir):
    hf = Inkling2LoopForConditionalGeneration.from_pretrained(other_dir, dtype=torch.float32)
    return hf.state_dict()


def merged_names(m):
    return [n for n in m.tensors if n.startswith((LM, "lm_head."))]


def test_ratio_zero_is_noop(m):
    base = m.first_token_logits(PROMPTS)
    m.apply(stack({**MERGE, "ratio": 0.0}))
    assert m.touched() == []
    assert torch.equal(m.first_token_logits(PROMPTS), base)


def test_ratio_one_takes_the_other_model(m, other):
    m.apply(stack({**MERGE, "ratio": 1.0}))
    for name in merged_names(m):
        assert torch.equal(m.tensors[name], other[name]), name
    attn = f"{LM}layers.{PERTURBED_ATTN[0]}.self_attn.o_proj.linear.weight"
    experts = f"{LM}layers.{PERTURBED_EXPERTS}.mlp.experts.down_proj"
    m.reset()
    assert not torch.equal(m.tensors[attn], other[attn])
    assert not torch.equal(m.tensors[experts], other[experts])


def test_ratios_and_layers(m, other):
    attn = f"{LM}layers.%d.self_attn.o_proj.linear.weight"
    experts = f"{LM}layers.{PERTURBED_EXPERTS}.mlp.experts.down_proj"
    bias = f"{LM}layers.{PERTURBED_EXPERTS}.mlp.gate.e_score_correction_bias"
    base = {n: m.tensors[n].clone() for n in (attn % 2, attn % 8, experts, bias)}

    m.apply(stack({**MERGE, "ratio": 0.0, "attn_ratio": 1.0, "layers": [0, 5]}))
    assert torch.equal(m.tensors[attn % 2], other[attn % 2])
    assert torch.equal(m.tensors[attn % 8], base[attn % 8])
    assert torch.equal(m.tensors[experts], base[experts])
    assert all(".self_attn." in n for n in m.touched())

    m.apply(stack({**MERGE, "ratio": 0.0, "expert_ratio": 0.5}))
    half = (base[experts] + other[experts]) / 2
    torch.testing.assert_close(m.tensors[experts], half)
    torch.testing.assert_close(m.tensors[bias], (base[bias] + other[bias]) / 2)
    assert torch.equal(m.tensors[attn % 2], base[attn % 2])
    assert all(".mlp." in n for n in m.touched())


def test_apply_order(m, directions):
    name = f"{LM}layers.2.self_attn.o_proj.linear.weight"
    remove = direction(layers=[2, 2], targets=["attn"])
    merge = {**MERGE, "ratio": 0.0, "attn_ratio": 0.5, "layers": [2, 2]}
    v = directions[2] / directions[2].norm()

    m.apply(stack(merge, remove), lambda ref: directions)
    merge_first = m.tensors[name].clone()
    assert (v @ merge_first).abs().max() < 1e-5

    m.apply(stack(remove, merge), lambda ref: directions)
    remove_first = m.tensors[name].clone()
    assert (v @ remove_first).abs().max() > 1e-3
    assert not torch.allclose(merge_first, remove_first)

    m.apply(stack({**remove, "on": False}, merge), lambda ref: directions)
    only_merge = m.tensors[name].clone()
    m.apply(stack(merge), lambda ref: directions)
    assert torch.equal(m.tensors[name], only_merge)
