"""Loop range edits need a model with more than one looped block: a random 24-layer model looped over
layers 6..17, like the real one."""

import json
import shutil

import pytest
import torch
from engine_helpers import TINY
from omp_engine import Model, export
from test_edits import PROMPTS, stack
from transformers import AutoConfig, AutoTokenizer, Inkling2LoopForConditionalGeneration


def load(path):
    hf = Inkling2LoopForConditionalGeneration.from_pretrained(path, dtype=torch.float32)
    hf.eval().requires_grad_(False)
    tokenizer = AutoTokenizer.from_pretrained(path)
    return Model("inkling-2-mini", str(path), hf, tokenizer, "cpu")


@pytest.fixture(scope="module")
def big(tmp_path_factory):
    path = tmp_path_factory.mktemp("loop24")
    cfg = json.loads((TINY / "config.json").read_text())
    text = cfg["text_config"]
    text["num_hidden_layers"] = 24
    text["loop_config"]["core_end"] = 18
    text["local_layer_ids"] = [i for i in range(24) if (i + 1) % 6]
    (path / "config.json").write_text(json.dumps(cfg))
    torch.manual_seed(0)
    hf = Inkling2LoopForConditionalGeneration(AutoConfig.from_pretrained(path))
    with torch.no_grad():
        for name, p in hf.named_parameters():
            if name.endswith(".query"):
                p.normal_()
    hf.save_pretrained(path)
    for f in ("tokenizer.json", "tokenizer_config.json", "chat_template.jinja"):
        shutil.copyfile(TINY / f, path / f)
    return load(path)


def visits(m):
    enc, _ = next(m.batches(PROMPTS[:1]))
    with torch.no_grad():
        return len(m.hf(**enc, output_hidden_states=True).hidden_states) - 1


@pytest.mark.parametrize("loop_range", [[6, 12], [12, 18]])
def test_loop_range(big, loop_range, tmp_path):
    base = big.first_token_logits(PROMPTS)
    query = big.lm.message_input.query.clone()
    assert big.loop == (6, 18, 3) and visits(big) == 48

    s = stack({"type": "structure", "loop_range": loop_range, "loop_passes": 2})
    export.write(big, s, None, tmp_path / "x")
    assert big.loop == (*loop_range, 2) and visits(big) == 30
    start = loop_range[0] - 6
    assert torch.equal(big.lm.message_input.query, query[start : start + 6])
    edited = big.first_token_logits(PROMPTS)
    assert not torch.allclose(edited, base)

    export.materialize(big.path, tmp_path / "x", tmp_path / "full")
    full = load(tmp_path / "full")
    assert full.loop == (*loop_range, 2)
    torch.testing.assert_close(full.first_token_logits(PROMPTS), edited)

    big.reset()
    assert big.loop == (6, 18, 3) and visits(big) == 48
    assert torch.equal(big.first_token_logits(PROMPTS), base)
