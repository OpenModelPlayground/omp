"""Build a second tiny model for local merges: the tiny Inkling with a few tensors changed,
the same way tests/engine/conftest.py builds it.

    .venv/bin/python scripts/tiny_caveling.py [SRC] [OUT]
"""

import os
import shutil
import sys
from pathlib import Path

import torch
from safetensors.torch import load_file, save_file

ROOT = Path(__file__).resolve().parents[1]


def build(src: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    for f in src.iterdir():
        if f.is_dir():
            shutil.copytree(f, out / f.name, dirs_exist_ok=True)
        elif f.suffix != ".safetensors":
            shutil.copyfile(f, out / f.name)
    tensors = load_file(src / "model.safetensors")
    g = torch.Generator().manual_seed(1)
    for layer in (2, 8):
        key = f"model.llm.layers.{layer}.attn.wo_ud.weight"
        w = tensors[key]
        tensors[key] = (w.float() + 0.05 * torch.randn(w.shape, generator=g)).to(w.dtype)
    prefix = "model.llm.layers.3.mlp."
    tensors[prefix + "experts.w2_weight"] = tensors[prefix + "experts.w2_weight"] ^ 0x11
    tensors[prefix + "gate.bias"] = tensors[prefix + "gate.bias"] + 0.1
    tmp = out / "model.safetensors.tmp"
    save_file(tensors, tmp, metadata={"format": "pt"})
    os.replace(tmp, out / "model.safetensors")


if __name__ == "__main__":
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / ".dev" / "tiny-inkling"
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / ".dev" / "tiny-caveling"
    build(src, out)
    print(out)
