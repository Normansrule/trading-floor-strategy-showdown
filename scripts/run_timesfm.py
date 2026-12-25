#!/usr/bin/env python3
"""Run the G3 walk-forward evaluation on a dataset JSON (the same format the site uses) and print, or save, a
summary: per-window metrics and the spec's frozen verdicts, plus the input SHA-256 and the versions used.

    # Baselines only, no model needed (any machine):
    python scripts/run_timesfm.py --data tests/fixtures/crosscheck-dataset.json --model historical-mean

    # TimesFM 2.5 (local only; downloads the pinned Apache-2.0 weights once):
    pip install "timesfm[torch]==2.0.2"
    python scripts/run_timesfm.py --data docs/data/local/french.json --model timesfm-2.5 --out results.json

Never commit real-data inputs or per-month forecasts: only the printed summary (spec §7). TimesFM 3.0 is refused.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from timesfm_eval import protocol as P  # noqa: E402


def load(path: Path):
    raw = path.read_bytes()
    d = json.loads(raw)
    dates = d["dates"]
    market, rf = np.asarray(d["market"], float), np.asarray(d["rf"], float)
    excess = np.log1p(market) - np.log1p(rf)
    return dates, excess, market, rf, hashlib.sha256(raw).hexdigest(), bool(d.get("synthetic"))


def finite(x):
    """Strict JSON: numpy scalars become Python numbers, and NaN or infinity becomes null (JavaScript cannot parse them)."""
    if isinstance(x, dict):
        return {str(k): finite(v) for k, v in x.items()}
    if isinstance(x, (list, tuple, np.ndarray)):
        return [finite(v) for v in (x.tolist() if isinstance(x, np.ndarray) else x)]
    if isinstance(x, (bool, np.bool_)):
        return bool(x)
    if isinstance(x, (int, np.integer)):
        return int(x)
    if isinstance(x, (float, np.floating)):
        return float(x) if np.isfinite(x) else None
    return x


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True, type=Path)
    ap.add_argument("--model", default="historical-mean", choices=["historical-mean", "timesfm-2.5"])
    ap.add_argument("--context", type=int, default=P.PRIMARY_CONTEXT, choices=P.CONTEXT_GRID)
    ap.add_argument("--break-even", type=float, default=None, help="break-even timing accuracy for the window, from the site's timing engine")
    ap.add_argument("--timing", action="store_true", help="also run the timing test over the 12-variant grid (4 walk-forward runs)")
    ap.add_argument("--cost-bps", type=float, default=10.0, help="one-way trading cost for the timing test")
    ap.add_argument("--weights", type=Path, default=None,
                    help="folder with the pinned model.safetensors (hash-checked, loaded offline); the desktop app passes this")
    ap.add_argument("--out", type=Path)
    a = ap.parse_args(argv)

    dates, x, market, rf, sha, synthetic = load(a.data)
    if a.model == "timesfm-2.5":
        from timesfm_eval.model import make_forecaster  # noqa: PLC0415
        fc = make_forecaster(max_context=max(a.context, 128), weights_dir=a.weights)
    else:
        fc = P.historical_mean
    model = P.walk_forward(dates, x, fc, name=a.model, context=a.context)
    base = {k: P.walk_forward(dates, x, f, name=k, context=a.context) for k, f in P.BASELINES.items()}
    out = {
        "input": {"file": a.data.name, "sha256": sha, "synthetic": synthetic, "months": len(dates), "first": dates[0], "last": dates[-1]},
        "model": a.model, "context": a.context, "burnIn": P.BURN_IN,
        "versions": {"python": platform.python_version(), "numpy": np.__version__},
        "windows": {w: P.evaluate(model, base, w, break_even=a.break_even) for w in P.WINDOWS},
    }
    for w, r in out["windows"].items():
        r["powerNote"] = P.power_note(r["n"])
    if a.timing:
        from timesfm_eval import timing as T  # noqa: PLC0415
        if a.model == "timesfm-2.5":
            from timesfm_eval.model import make_forecaster  # noqa: PLC0415
            paths = {C: P.walk_forward(dates, x, make_forecaster(max_context=C, weights_dir=a.weights), name=f"{a.model} C={C}", context=C)
                     for C in P.CONTEXT_GRID}
        else:
            paths = {C: P.walk_forward(dates, x, fc, name=f"{a.model} C={C}", context=C) for C in P.CONTEXT_GRID}
        out["timing"] = T.evaluate_timing(paths, market[P.BURN_IN:], rf[P.BURN_IN:], cost_bps=a.cost_bps)
    text = json.dumps(finite(out), indent=1, allow_nan=False)
    if a.out:
        a.out.write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
