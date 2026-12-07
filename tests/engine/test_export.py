import json

import omp_stack
import torch
from omp_engine import Model, export
from safetensors import safe_open
from test_edits import LM, PROMPTS, direction, stack
from transformers import AutoTokenizer, Inkling2LoopForConditionalGeneration


def full_stack():
    return stack(
        direction(layers=[2, 9], peak=6, targets=["attn", "mlp"]),
        {"type": "expert", "layers": [1, 1], "experts": [3], "mode": "mute"},
        {"type": "expert", "layers": [4, 4], "experts": [0], "mode": "remove"},
        {"type": "merge", "with": "caveling-2-mini", "ratio": 0.0, "attn_ratio": 0.5},
        {"type": "merge", "with": "caveling-2-mini", "ratio": 0.0, "expert_ratio": 0.5},
        {"type": "structure", "loop_passes": 2, "experts_per_token": 3},
    )


def test_write_only_changed_tensors(m, tmp_path):
    s = stack({"type": "expert", "layers": [1, 2], "experts": [3], "mode": "boost"})
    manifest = export.write(m, s, None, tmp_path)
    names = [f"{LM}layers.{i}.mlp.gate.e_score_correction_bias" for i in (1, 2)]
    assert [t["name"] for t in manifest["tensors"]] == names
    assert manifest["model"] == "inkling-2-mini"
    assert manifest["fingerprint"] == omp_stack.fingerprint(s)
    assert manifest["bytes"] == 2 * 16 * 4
    assert json.loads((tmp_path / "manifest.json").read_text()) == manifest
    assert omp_stack.parse((tmp_path / "stack.toml").read_text()) == s
    with safe_open(tmp_path / "delta.safetensors", "pt") as f:
        assert sorted(f.keys()) == names
        assert torch.equal(f.get_tensor(names[0]), m.tensors[names[0]])


def test_round_trip(m, directions, tmp_path):
    s = full_stack()
    manifest = export.write(m, s, lambda ref: directions, tmp_path / "x")
    edited = m.first_token_logits(PROMPTS)
    with safe_open(tmp_path / "x" / "delta.safetensors", "pt") as f:
        assert sorted(f.keys()) == [t["name"] for t in manifest["tensors"]]
    config = json.loads((tmp_path / "x" / "config.json").read_text())["text_config"]
    assert config["loop_config"]["num_passes"] == 2 and config["num_experts_per_tok"] == 3
    m.reset()

    export.materialize(m.path, tmp_path / "x", tmp_path / "full")
    with safe_open(tmp_path / "full" / "model-base-00001.safetensors", "pt") as f:
        # experts no edit touched stay packed
        assert f.get_slice("model.llm.layers.0.mlp.experts.w2_weight").get_dtype() == "U8"
        assert "model.llm.layers.2.mlp.experts.w2_weight" not in set(f.keys())

    hf = Inkling2LoopForConditionalGeneration.from_pretrained(
        tmp_path / "full", dtype=torch.float32
    )
    hf.eval().requires_grad_(False)
    loaded = Model("inkling-2-mini", str(tmp_path / "full"), hf, m.tokenizer, "cpu")
    assert loaded.loop == (6, 12, 2) and loaded.experts_per_token == 3
    assert all(layer.mlp.gate.top_k == 3 for layer in loaded.layers)
    torch.testing.assert_close(loaded.first_token_logits(PROMPTS), edited)
    assert (
        AutoTokenizer.from_pretrained(tmp_path / "full").chat_template == m.tokenizer.chat_template
    )
