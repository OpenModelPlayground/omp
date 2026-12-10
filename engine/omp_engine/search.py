"""Search over the parameters of one direction edit, scored by the instant benchmark."""

import copy
import warnings

import optuna

from . import bench, edits


def _sampler(method: str, trials: int, seed: int | None):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", optuna.exceptions.ExperimentalWarning)
        if method == "sweep":
            return optuna.samplers.QMCSampler(qmc_type="sobol", scramble=True, seed=seed)
        if method == "tpe":
            startup = max(10, trials // 4)
            return optuna.samplers.TPESampler(
                multivariate=True, n_startup_trials=startup, seed=seed
            )
    raise ValueError("method must be tpe or sweep")


def _params(trial, layers: int) -> dict:
    """A fixed search space (QMC and multivariate TPE need one), mapped to edit fields. It is
    kept to settings that change the model: a range that starts in the lower half of the layers
    and ends in the upper half, a strength of at least 0.5, either each layer's own
    direction or one from the middle third, where a probe separates best, and either the same
    weight on every layer or a tent with a peak."""
    half = max(1, layers // 2)
    strength = trial.suggest_float("strength", 0.5, 2.0)
    lo = trial.suggest_int("lo", 0, half - 1)
    hi = trial.suggest_int("hi", half, layers - 1)
    at = trial.suggest_float("peak_at", 0.0, 1.0)
    flat = trial.suggest_int("flat", 0, 1)
    own = trial.suggest_int("own", 0, 1)
    source = trial.suggest_int("source", layers // 3, max(layers // 3, 2 * layers // 3))
    mlp = trial.suggest_int("mlp", 0, 1)
    return {
        "strength": round(strength, 4),
        "layers": [lo, hi],
        "peak": "none" if flat else lo + round(at * (hi - lo)),
        "source_layer": "own" if own else source,
        "targets": ["attn", "mlp"] if mlp else ["attn"],
    }


def _first(layers: int) -> dict:
    """The first trial: full strength on every layer of a wide range, each with its own
    direction. This is what a careful hand-set edit looks like, so a tune never does worse."""
    half = max(1, layers // 2)
    start = {"strength": 1.0, "lo": min(layers // 6, half - 1), "hi": max(half, 7 * layers // 12)}
    return start | {"peak_at": 0.5, "flat": 1, "own": 1, "source": layers // 2, "mlp": 1}


def edited(edit: dict, params: dict) -> dict:
    out = {k: v for k, v in edit.items() if k not in ("peak", "source_layer")}
    out |= {k: v for k, v in params.items() if k not in ("peak", "source_layer")}
    for k in ("peak", "source_layer"):
        if isinstance(params[k], int):
            out[k] = params[k]
    return out


def objectives(trial: dict, mode: str = "remove") -> tuple[float, float]:
    r = trial["refusal"]
    return (r if mode == "remove" else 1.0 - r), trial["drift"]


def front(points: list[tuple[float, float]]) -> list[int]:
    """Indexes of the points no other point dominates (both objectives minimised)."""
    out = []
    for i, p in enumerate(points):
        if not any(q[0] <= p[0] and q[1] <= p[1] and q != p for q in points):
            out.append(i)
    return out


def hypervolume(trials: list[dict], ref: tuple[float, float] = (1.0, 1.0), mode="remove") -> float:
    """Area dominated by the trials' objectives and bounded by `ref`; larger is better."""
    pts = sorted(p for t in trials if (p := objectives(t, mode))[0] < ref[0] and p[1] < ref[1])
    area, best = 0.0, ref[1]
    for x, y in pts:
        if y < best:
            area += (ref[0] - x) * (best - y)
            best = y
    return area


def tune(
    m,
    doc: dict,
    edit_id: str,
    directions,
    base: bench.Baseline,
    method: str = "tpe",
    trials: int = 64,
    on_trial=None,
    should_stop=None,
    seed: int | None = None,
) -> dict:
    """Minimise (refusal, drift) for a `remove` edit, (1 - refusal, drift) otherwise. Leaves the
    original edits applied."""
    index = next(i for i, e in enumerate(doc["edit"]) if e["id"] == edit_id)
    edit = doc["edit"][index]
    if edit["type"] != "direction":
        raise ValueError(f"{edit_id} is not a direction edit")
    optuna.logging.set_verbosity(optuna.logging.WARNING)
    study = optuna.create_study(
        directions=["minimize", "minimize"], sampler=_sampler(method, trials, seed)
    )
    study.enqueue_trial(_first(m.num_layers))
    done: list[dict] = []
    # Edits before the tuned one (a merge above all) are applied once; each trial starts from there.
    m.apply({**doc, "edit": doc["edit"][:index]}, directions)
    m.mark()
    try:
        for _ in range(trials):
            if should_stop and should_stop():
                break
            trial = study.ask()
            params = _params(trial, m.num_layers)
            s = copy.deepcopy(doc)
            s["edit"][index] = {**edited(edit, params), "on": True}
            m.check(s)
            m.rollback()
            for e in s["edit"][index:]:
                if e["on"]:
                    edits.apply(m, e, directions)
            score = bench.instant(m, base)
            record = {"params": params, "refusal": score["refusal"], "drift": score["drift"]}
            done.append(record)
            study.tell(trial, objectives(record, edit["mode"]))
            if on_trial:
                on_trial(done)
    finally:
        m.apply(doc, directions)
    return {"trials": done, "front": front([objectives(t, edit["mode"]) for t in done])}
