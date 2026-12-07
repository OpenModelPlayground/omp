"""Probes: a direction per layer separating two prompt sets."""

from dataclasses import dataclass

import torch
from torch import Tensor

BINS = 32


@dataclass
class ProbeResult:
    directions: Tensor  # [L, H], unit rows, float32
    separation: list[float]
    hist: list[dict]


def _unit(d: Tensor) -> Tensor:
    d = d.float()
    return d / d.norm(dim=-1, keepdim=True).clamp_min(1e-12)


def _auc(pos: Tensor, neg: Tensor) -> float:
    """Probability that a positive projects higher than a negative, ties counting half."""
    diff = pos[:, None] - neg[None, :]
    return ((diff > 0).float().mean() + 0.5 * (diff == 0).float().mean()).item()


def _hist(pos: Tensor, neg: Tensor) -> dict:
    lo = min(pos.min().item(), neg.min().item())
    hi = max(pos.max().item(), neg.max().item())
    if hi <= lo:
        lo, hi = lo - 0.5, hi + 0.5

    def bins(x):
        return [int(c) for c in torch.histc(x, BINS, lo, hi).tolist()]

    return {"lo": lo, "hi": hi, "pos": bins(pos), "neg": bins(neg)}


def _project(m, prompts: list[str], directions: Tensor) -> Tensor:
    """[N, L] projections of each prompt's per-layer state onto the layer's direction."""
    return torch.einsum("nlh,lh->nl", m.hidden(prompts), directions)


def run(m, positive: list[str], negative: list[str]) -> ProbeResult:
    hp, hn = m.hidden(positive), m.hidden(negative)
    directions = _unit(hp.mean(0) - hn.mean(0))
    pp = torch.einsum("nlh,lh->nl", hp, directions)
    pn = torch.einsum("nlh,lh->nl", hn, directions)
    separation, hist = [], []
    for layer in range(directions.shape[0]):
        auc = _auc(pp[:, layer], pn[:, layer])
        separation.append(max(0.0, 2 * auc - 1))
        hist.append(_hist(pp[:, layer], pn[:, layer]))
    return ProbeResult(directions, separation, hist)


def project(m, positive: list[str], negative: list[str], directions: Tensor) -> list[dict]:
    """Histograms per layer of both sets projected on `directions`, under the applied edits."""
    directions = _unit(directions.cpu())
    pp, pn = _project(m, positive, directions), _project(m, negative, directions)
    return [_hist(pp[:, layer], pn[:, layer]) for layer in range(directions.shape[0])]
