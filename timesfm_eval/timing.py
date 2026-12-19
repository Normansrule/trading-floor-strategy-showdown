"""Timing-strategy test (G3 spec §6, §8): turn forecasts into in/out-of-market positions, apply them with the same
rule as ``applyPositions`` in docs/engine/timing.js, and judge the primary variant with the deflated Sharpe ratio
(N = 12 trials) and PBO by CSCV over the frozen 12-variant grid.

Deflated Sharpe and CSCV come from the repository's independent Python reference (tests/python/reference.py),
which is already cross-checked against the JavaScript engine, so the numbers here use the same definitions as the
Overfitting page.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

from .protocol import CONTEXT_GRID, PRIMARY_CONTEXT, SIGNALS, Path as FPath

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tests" / "python"))
import reference as R  # noqa: E402

DEFAULT_COST_BPS = 10.0  # the engine's "realistic" one-way trading cost (COST_PRESETS in reference.py)


def positions(path: FPath, signal: str) -> np.ndarray:
    """1 = hold the market next month when the forecast signal is above zero, else 0 = cash."""
    if signal not in SIGNALS:
        raise ValueError(f"signal must be one of {SIGNALS}")
    return (path.forecast[signal] > 0).astype(float)


def apply_positions(ret, cash, pos, cost_bps: float = 0.0) -> tuple[np.ndarray, int]:
    """Port of applyPositions (docs/engine/timing.js): cost on every change of position, starting from cash."""
    ret, cash, pos = (np.asarray(a, float) for a in (ret, cash, pos))
    out = np.empty(len(ret))
    prev, switches = 0.0, 0
    for t in range(len(ret)):
        p = pos[t]
        cost = abs(p - prev) * cost_bps / 1e4
        if p != prev:
            switches += 1
        out[t] = p * ret[t] + (1 - p) * cash[t] - cost
        prev = p
    return out, switches


def _sharpe(x: np.ndarray) -> float:
    sd = x.std(ddof=1)
    return float(x.mean() / sd) if sd > 0 else 0.0


def summarize(excess: np.ndarray) -> dict:
    return {"sharpePerMonth": _sharpe(excess), "sharpeAnnual": _sharpe(excess) * np.sqrt(12),
            "meanExcessAnnual": float(excess.mean() * 12), "months": int(len(excess))}


def evaluate_timing(paths_by_context: dict[int, FPath], market, rf, *, cost_bps: float = DEFAULT_COST_BPS, S: int = 16) -> dict:
    """paths_by_context: one walk-forward Path per context length in CONTEXT_GRID, all on the same months.
    market, rf: simple monthly returns aligned to those months (the months being forecast)."""
    if sorted(paths_by_context) != sorted(CONTEXT_GRID):
        raise ValueError(f"need one path per context length {CONTEXT_GRID}")
    dates = paths_by_context[PRIMARY_CONTEXT].dates
    if any(p.dates != dates for p in paths_by_context.values()):
        raise ValueError("paths are not aligned")
    market, rf = np.asarray(market, float), np.asarray(rf, float)
    if len(market) != len(dates) or len(rf) != len(dates):
        raise ValueError("market and rf must align with the forecast months")
    names, cols, runs = [], [], {}
    for C in CONTEXT_GRID:
        for sig in SIGNALS:
            net, switches = apply_positions(market, rf, positions(paths_by_context[C], sig), cost_bps)
            ex = net - rf
            key = f"C={C}, {sig}>0"
            names.append(key)
            cols.append(ex)
            runs[key] = {**summarize(ex), "switches": switches, "timeInMarket": float(positions(paths_by_context[C], sig).mean())}
    M = np.column_stack(cols)
    primary = f"C={PRIMARY_CONTEXT}, mean>0"
    ex = M[:, names.index(primary)]
    buy_hold = market - rf
    trials = [r["sharpePerMonth"] for r in runs.values()]
    dsr = R.deflated_sharpe(trials, _sharpe(ex), len(ex), R.skewness(ex), R.kurtosis_raw(ex))
    if dsr is not None:
        dsr = {k: float(v) if k != "N" else int(v) for k, v in dsr.items()}
    S_used = S
    while S_used > 2 and len(ex) // S_used < 2:
        S_used -= 2
    pbo = R.cscv(M, S_used)
    distinct = len({c.tobytes() for c in M.T})  # identical variants make CSCV ties, which push PBO towards 1
    passed = bool(dsr is not None and dsr["dsr"] > 0.95 and pbo["pbo"] < 0.5)
    return {
        "costBps": cost_bps, "primary": primary, "variants": runs, "buyHold": summarize(buy_hold),
        "deflatedSharpe": dsr, "pbo": {k: pbo[k] for k in ("pbo", "probLoss", "combinations", "slope", "r2")}, "S": S_used, "distinctVariants": distinct,
        "test": {"pass": passed, "rule": "deflated Sharpe probability > 0.95 (N = 12) and PBO < 0.5, after costs"},
    }
