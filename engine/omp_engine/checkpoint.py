"""Read single tensors of a checkpoint folder by their in-memory parameter name, and write safetensors files
one tensor at a time. Conversions (renames, unpacking of packed experts) are transformers' own."""

import json
import struct
from collections.abc import Callable, Iterable
from copy import deepcopy
from pathlib import Path

import torch
from safetensors import safe_open
from transformers.conversion_mapping import get_model_conversion_mapping
from transformers.core_model_loading import (
    WeightConverter,
    WeightRenaming,
    rename_source_key,
    revert_weight_conversion,
)

_DTYPES = {
    torch.float64: "F64",
    torch.float32: "F32",
    torch.float16: "F16",
    torch.bfloat16: "BF16",
    torch.int64: "I64",
    torch.int32: "I32",
    torch.int16: "I16",
    torch.int8: "I8",
    torch.uint8: "U8",
    torch.bool: "BOOL",
    torch.float8_e4m3fn: "F8_E4M3",
    torch.float8_e5m2: "F8_E5M2",
}
_SIZES = {"F64": 8, "F32": 4, "F16": 2, "BF16": 2, "I64": 8, "I32": 4, "I16": 2, "I8": 1, "U8": 1}
_SIZES |= {"BOOL": 1, "F8_E4M3": 1, "F8_E5M2": 1}


def files(path: str | Path) -> dict[str, Path]:
    """On-disk tensor name -> safetensors file."""
    path = Path(path)
    index = path / "model.safetensors.index.json"
    if index.exists():
        weight_map = json.loads(index.read_text())["weight_map"]
        return {k: path / f for k, f in weight_map.items()}
    out = {}
    for f in sorted(path.glob("*.safetensors")):
        with safe_open(f, "pt") as h:
            out |= dict.fromkeys(h.keys(), f)
    return out


class Checkpoint:
    """A checkpoint folder seen through the parameter names of `hf`, a model of the same architecture
    (it may live on the meta device)."""

    def __init__(self, path: str | Path, hf: torch.nn.Module):
        self.hf = hf
        self.file_of = files(path)
        conversions = deepcopy(get_model_conversion_mapping(hf, add_legacy=False))
        renamings = [c for c in conversions if isinstance(c, WeightRenaming)]
        converters = [c for c in conversions if isinstance(c, WeightConverter)]
        self._converter = {p: c for c in converters for p in c.source_patterns}
        self.dtypes = {k: v.dtype for k, v in hf.state_dict().items()}
        names = dict.fromkeys(self.dtypes, True)
        self.sources: dict[str, list[tuple[str, str | None]]] = {}
        for key in self.file_of:
            target, pattern = rename_source_key(
                key, renamings, converters, hf.base_model_prefix, names
            )
            self.sources.setdefault(target, []).append((key, pattern))

    def names(self) -> list[str]:
        return list(self.sources)

    def _load(self, key: str) -> torch.Tensor:
        with safe_open(self.file_of[key], "pt") as h:
            return h.get_tensor(key)

    def read(self, name: str) -> torch.Tensor:
        """The tensor `name` as transformers would load it, in the dtype of `hf`'s tensor."""
        sources = self.sources[name]
        dtype = self.dtypes.get(name)
        pattern = sources[0][1]
        if pattern is None:
            tensor = self._load(sources[0][0])
        else:
            conv = deepcopy(self._converter[pattern])
            for key, pat in sources:
                conv.add_tensor(name, key, pat, lambda key=key: self._load(key))
            tensor = conv.convert(name, model=self.hf, config=self.hf.config)[name]
            tensor = tensor[0] if isinstance(tensor, list) else tensor
        return tensor if dtype is None else tensor.to(dtype)


def to_disk(hf: torch.nn.Module, tensors: dict[str, torch.Tensor]) -> dict[str, torch.Tensor]:
    """In-memory names to the checkpoint's on-disk names (packed tensors come out unpacked)."""
    return revert_weight_conversion(hf, tensors)


def _bytes(t: torch.Tensor) -> memoryview:
    return memoryview(t.detach().contiguous().cpu().reshape(-1).view(torch.uint8).numpy())


def write(
    path: str | Path,
    entries: Iterable[tuple[str, str, list[int]]],
    get: Callable[[str], torch.Tensor],
    metadata: dict[str, str] | None = None,
) -> int:
    """Write a safetensors file from (name, safetensors dtype, shape) entries, fetching one tensor at a
    time with `get`. Returns the data size in bytes."""
    header, offset = {}, 0
    entries = list(entries)
    for name, dtype, shape in entries:
        n = _SIZES[dtype]
        for s in shape:
            n *= s
        header[name] = {"dtype": dtype, "shape": list(shape), "data_offsets": [offset, offset + n]}
        offset += n
    header["__metadata__"] = {"format": "pt", **(metadata or {})}
    blob = json.dumps(header, separators=(",", ":")).encode()
    blob += b" " * (-len(blob) % 8)
    with open(path, "wb") as f:
        f.write(struct.pack("<Q", len(blob)))
        f.write(blob)
        for name, _, _ in entries:
            f.write(_bytes(get(name)))
    return offset


def entry(name: str, t: torch.Tensor) -> tuple[str, str, list[int]]:
    return name, _DTYPES[t.dtype], list(t.shape)
