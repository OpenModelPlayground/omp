"""The four edit types. Each works in place on a `Model` whose base state was restored."""

import re

import torch
from omp_edits import EditsError
from torch import Tensor

LM = "model.language_model."
# router scores are sigmoids in 0..1, so this bias keeps an expert out of the top k
REMOVED = -1.0e4


def tent(lo: int, hi: int, peak: int | None = None) -> dict[int, float]:
    """Weight per layer in lo..hi: 1 at `peak`, falling linearly to 0 at lo - 1 and hi + 1.
    Flat 1 without a peak."""
    if peak is None:
        return {layer: 1.0 for layer in range(lo, hi + 1)}
    out = {}
    for layer in range(lo, hi + 1):
        if layer <= peak:
            out[layer] = (layer - lo + 1) / (peak - lo + 1)
        else:
            out[layer] = (hi + 1 - layer) / (hi + 1 - peak)
    return out


def _layers(m, edit: dict) -> None:
    if edit["layers"][1] >= m.num_layers:
        raise EditsError(f"{edit['id']}: layers must be below {m.num_layers}")


def check(m, edit: dict, removed: dict | None = None, top_k: int | None = None) -> None:
    """Raise EditsError if `edit` does not fit `m`. `removed` collects the experts removed per
    layer by earlier edits in the same file; `top_k` is the experts per token the edits end with."""
    kind, eid = edit["type"], edit["id"]
    if kind == "direction":
        _layers(m, edit)
        lo, hi = edit["layers"]
        if "peak" in edit and not lo <= edit["peak"] <= hi:
            raise EditsError(f"{eid}: peak must be inside the layer range")
        if "source_layer" in edit and not 0 <= edit["source_layer"] < m.num_layers:
            raise EditsError(f"{eid}: source_layer must be below {m.num_layers}")
    elif kind == "expert":
        _layers(m, edit)
        if max(edit["experts"]) >= m.num_experts:
            raise EditsError(f"{eid}: experts must be below {m.num_experts}")
        if edit["mode"] == "remove":
            removed = {} if removed is None else removed
            top_k = top_k or m.experts_per_token
            lo, hi = edit["layers"]
            for layer in range(lo, hi + 1):
                gone = removed.setdefault(layer, set())
                gone |= set(edit["experts"])
                if m.num_experts - len(gone) < top_k:
                    raise EditsError(f"{eid}: layer {layer} would keep fewer than {top_k} experts")
    elif kind == "structure":
        b = m.base_structure
        if "loop_passes" in edit and not 1 <= edit["loop_passes"] <= b["passes"]:
            raise EditsError(f"{eid}: loop_passes must be between 1 and {b['passes']}")
        if "loop_range" in edit:
            start, end = edit["loop_range"]
            if start >= end or start % m.block_size or end % m.block_size:
                raise EditsError(f"{eid}: loop_range must be whole blocks of {m.block_size} layers")
            # only the trained loop layers have the message gates a later pass needs
            if start < b["start"] or end > b["end"]:
                raise EditsError(f"{eid}: loop_range must be inside [{b['start']}, {b['end']}]")
        if "experts_per_token" in edit and not 1 <= edit["experts_per_token"] <= b["top_k"]:
            raise EditsError(f"{eid}: experts_per_token must be between 1 and {b['top_k']}")
    elif kind == "merge" and "layers" in edit:
        _layers(m, edit)


def apply(m, edit: dict, directions=None) -> None:
    kind = edit["type"]
    if kind == "direction":
        if directions is None:
            raise EditsError(f"{edit['id']}: no directions given")
        direction(m, edit, directions)
    elif kind == "expert":
        expert(m, edit)
    elif kind == "structure":
        structure(m, edit)
    elif kind == "merge":
        merge(m, edit)


def _unit(d: Tensor, m) -> Tensor:
    if tuple(d.shape) != (m.num_layers, m.hidden_size):
        raise EditsError(f"directions must have shape [{m.num_layers}, {m.hidden_size}]")
    d = d.to(m.device, torch.float32)
    return d / d.norm(dim=-1, keepdim=True).clamp_min(1e-12)


def direction(m, edit: dict, directions) -> None:
    """For each written matrix W of a layer: W <- W + s_l * a v^T W, with a = -v (remove),
    +v (strengthen) or the `to` direction (link)."""
    v_all = _unit(directions(edit["probe"]), m)
    a_all = _unit(directions(edit["to"]), m) if edit["mode"] == "link" else v_all
    sign = -1.0 if edit["mode"] == "remove" else 1.0
    targets = edit.get("targets", ["attn"])
    for layer, w in tent(*edit["layers"], edit.get("peak")).items():
        src = edit.get("source_layer", layer)
        v, a = v_all[src], a_all[src] * sign * w * edit["strength"]
        if "attn" in targets:
            # [hidden, heads * head_dim]: the output is W x
            W = m.touch(f"{LM}layers.{layer}.self_attn.o_proj.linear.weight")
            _rank_one(W, a, v)
        if "mlp" in targets:
            # [experts, hidden, intermediate]: expert e outputs W[e] x
            W = m.touch(f"{LM}layers.{layer}.mlp.experts.down_proj")
            _rank_one(W, a, v)


def _rank_one(W: Tensor, a: Tensor, v: Tensor) -> None:
    """W <- W + a (v^T W) in place, for [hidden, n] or [experts, hidden, n]. Float32 weights are
    updated without a copy; others go through float32 one matrix at a time."""
    if W.dtype == torch.float32:
        W.add_(a.unsqueeze(-1) * (v @ W).unsqueeze(-2))
        return
    for We in W if W.dim() == 3 else [W]:
        Wf = We.float()
        We.copy_(Wf + torch.outer(a, v @ Wf))


def expert(m, edit: dict) -> None:
    """Selection bias of the router: scores + bias pick the top k, the weights use scores alone."""
    lo, hi = edit["layers"]
    idx = torch.tensor(edit["experts"], device=m.device)
    for layer in range(lo, hi + 1):
        bias = m.touch(f"{LM}layers.{layer}.mlp.gate.e_score_correction_bias")
        if edit["mode"] == "remove":
            bias[idx] = REMOVED
        else:
            amount = edit.get("amount", 1.0)
            bias[idx] += amount if edit["mode"] == "boost" else -amount


def structure(m, edit: dict) -> None:
    s = m.structure()
    if "loop_range" in edit:
        s["start"], s["end"] = edit["loop_range"]
    s["passes"] = edit.get("loop_passes", s["passes"])
    s["top_k"] = edit.get("experts_per_token", s["top_k"])
    m.set_structure(**s)


def merge_ratio(edit: dict, name: str) -> float:
    """Ratio for a tensor name, 0 for tensors the merge leaves alone."""
    if not name.startswith((LM, "lm_head.")):
        return 0.0
    found = re.search(r"\.layers\.(\d+)\.", name)
    if "layers" in edit:
        lo, hi = edit["layers"]
        if found is None or not lo <= int(found.group(1)) <= hi:
            return 0.0
    if ".self_attn." in name:
        return edit.get("attn_ratio", edit["ratio"])
    if ".mlp." in name:
        return edit.get("expert_ratio", edit["ratio"])
    return edit["ratio"]


def merge(m, edit: dict) -> None:
    """W <- (1 - r) W + r W_other, reading the other model one tensor at a time."""
    other = m.other(edit["with"])
    for name in list(m.tensors):
        r = merge_ratio(edit, name)
        if r == 0 or not m.tensors[name].is_floating_point():
            continue
        if name not in other.sources:
            raise EditsError(f"{edit['with']} has no tensor {name}")
        theirs = other.read(name).to(m.device)
        if theirs.shape != m.tensors[name].shape:
            raise EditsError(f"{edit['with']} does not match this model at {name}")
        W = m.touch(name, from_disk=True)
        W.copy_(W.float().lerp(theirs.float(), r))
