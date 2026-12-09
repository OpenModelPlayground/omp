"""Exports: the tensors the edits changed, and a full model folder built from them."""

import json
import shutil
from pathlib import Path

import omp_edits
import torch
from safetensors import safe_open
from safetensors.torch import save_file
from transformers import AutoConfig, Inkling2LoopForConditionalGeneration

from . import checkpoint
from .checkpoint import Checkpoint

QUERY = "model.language_model.message_input.query"
SHARD_BYTES = 2**31
_SKIP = {"config.json", "model.safetensors.index.json", "hf_quant_config.json"}


def _config(m) -> dict:
    cfg = m.hf.config.to_dict()
    text = cfg["text_config"]
    start, end, passes = m.loop
    if isinstance(text.get("loop_config"), dict):
        text["loop_config"] |= {"core_start": start, "core_end": end, "num_passes": passes}
    return cfg


def write(m, doc: dict, directions, out_dir, probe_fps: dict | None = None) -> dict:
    """Apply `doc` to `m` and write delta.safetensors, config.json, edits.toml, manifest.json."""
    m.apply(doc, directions)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    current = {}
    for name in m.touched():
        t = m.tensors[name].detach()
        if not torch.equal(t.cpu(), m.base_tensor(name).cpu()):
            current[name] = t
    b = m.base_structure
    if m.loop[:2] != (b["start"], b["end"]):
        # the loop range changes the shape of the message queries
        current[QUERY] = m.lm.message_input.query.detach()
    entries = [checkpoint.entry(n, t) for n, t in sorted(current.items())]
    checkpoint.write(out / "delta.safetensors", entries, current.__getitem__)
    (out / "config.json").write_text(json.dumps(_config(m), indent=2) + "\n")
    (out / "edits.toml").write_text(omp_edits.dump(doc))
    tensors = [
        {"name": n, "dtype": d, "shape": s, "bytes": current[n].numel() * current[n].element_size()}
        for n, d, s in entries
    ]
    manifest = {
        "model": m.id,
        "fingerprint": omp_edits.fingerprint(doc, probe_fps),
        "dtype": str(m.hf.dtype).removeprefix("torch."),
        "tensors": tensors,
        "bytes": sum(t["bytes"] for t in tensors),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return manifest


def materialize(base_dir, export_dir, out_dir) -> None:
    """Write a model folder that stock transformers loads: the base checkpoint's tensors, with every
    tensor the export changed replaced by its unpacked value. Unchanged tensors are copied as they are
    (packed experts stay packed)."""
    base_dir, export_dir, out = Path(base_dir), Path(export_dir), Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    config = AutoConfig.from_pretrained(export_dir)
    with torch.device("meta"):
        hf = Inkling2LoopForConditionalGeneration(config)
    names = set(hf.state_dict())
    base = Checkpoint(base_dir, hf)

    with safe_open(export_dir / "delta.safetensors", "pt") as delta:
        edited = set(delta.keys())
    drop = set()
    for target, sources in base.sources.items():
        if target in edited or target not in names:
            drop |= {key for key, _ in sources}

    weight_map = {}
    by_file: dict[Path, list[str]] = {}
    for key, f in base.file_of.items():
        by_file.setdefault(f, []).append(key)
    for i, (f, keys) in enumerate(sorted(by_file.items()), 1):
        name = f"model-base-{i:05d}.safetensors"
        kept = [k for k in keys if k not in drop]
        if len(kept) == len(keys):
            shutil.copyfile(f, out / name)
        else:
            with safe_open(f, "pt") as h:
                entries = []
                for k in kept:
                    s = h.get_slice(k)
                    entries.append((k, s.get_dtype(), s.get_shape()))
                checkpoint.write(out / name, entries, h.get_tensor)
        weight_map |= dict.fromkeys(kept, name)

    shard, size, n = {}, 0, 0

    def flush():
        nonlocal shard, size, n
        if shard:
            n += 1
            name = f"model-edited-{n:05d}.safetensors"
            save_file(shard, out / name, metadata={"format": "pt"})
            weight_map.update(dict.fromkeys(shard, name))
        shard, size = {}, 0

    with safe_open(export_dir / "delta.safetensors", "pt") as delta:
        for target in sorted(edited):
            for key, t in checkpoint.to_disk(hf, {target: delta.get_tensor(target)}).items():
                shard[key] = t.contiguous()
                size += t.numel() * t.element_size()
            if size >= SHARD_BYTES:
                flush()
    flush()

    index = {"metadata": {}, "weight_map": dict(sorted(weight_map.items()))}
    (out / "model.safetensors.index.json").write_text(json.dumps(index, indent=2) + "\n")
    shutil.copyfile(export_dir / "config.json", out / "config.json")
    for f in base_dir.iterdir():
        if f.name in _SKIP or f.name.startswith("."):
            continue
        if f.is_dir():
            shutil.copytree(f, out / f.name, dirs_exist_ok=True)
        elif f.suffix != ".safetensors":
            shutil.copyfile(f, out / f.name)
