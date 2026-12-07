import os
import shutil
from pathlib import Path

import pytest
import torch
from safetensors.torch import load_file, save_file

ROOT = Path(__file__).resolve().parents[2]
os.environ.setdefault("OMP_MODEL_INKLING_2_MINI", str(ROOT / ".dev" / "tiny-inkling"))
TINY = Path(os.environ["OMP_MODEL_INKLING_2_MINI"])

if not (TINY / "config.json").exists():
    pytest.skip("tiny Inkling checkpoint not found", allow_module_level=True)

# Tensors of the second model that differ from the first (on-disk names).
PERTURBED_ATTN = [2, 8]
PERTURBED_EXPERTS = 3


@pytest.fixture(scope="session")
def other_dir(tmp_path_factory) -> Path:
    """A second tiny model: the first with some attention, expert and router tensors changed."""
    out = tmp_path_factory.mktemp("caveling")
    for f in TINY.iterdir():
        if f.suffix != ".safetensors":
            shutil.copyfile(f, out / f.name)
    tensors = load_file(TINY / "model.safetensors")
    g = torch.Generator().manual_seed(1)
    for layer in PERTURBED_ATTN:
        key = f"model.llm.layers.{layer}.attn.wo_ud.weight"
        w = tensors[key]
        tensors[key] = (w.float() + 0.05 * torch.randn(w.shape, generator=g)).to(w.dtype)
    prefix = f"model.llm.layers.{PERTURBED_EXPERTS}.mlp."
    tensors[prefix + "experts.w2_weight"] = tensors[prefix + "experts.w2_weight"] ^ 0x11
    tensors[prefix + "gate.bias"] = tensors[prefix + "gate.bias"] + 0.1
    save_file(tensors, out / "model.safetensors", metadata={"format": "pt"})
    os.environ["OMP_MODEL_CAVELING_2_MINI"] = str(out)
    return out


@pytest.fixture(scope="session")
def session_model(other_dir):
    from omp_engine import Model

    return Model.load("inkling-2-mini")


@pytest.fixture
def m(session_model):
    session_model.reset()
    yield session_model
    session_model.reset()


@pytest.fixture(scope="session")
def directions(session_model) -> torch.Tensor:
    g = torch.Generator().manual_seed(0)
    return torch.randn(session_model.num_layers, session_model.hidden_size, generator=g)
