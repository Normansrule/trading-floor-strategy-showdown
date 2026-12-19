"""G3 timing test: positions, the applyPositions port (checked against the JavaScript engine), DSR and PBO verdict."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from timesfm_eval import protocol as P  # noqa: E402
from timesfm_eval import synthetic as S  # noqa: E402
from timesfm_eval import timing as T  # noqa: E402


def test_apply_positions_hand_example():
    net, sw = T.apply_positions([0.10, -0.05, 0.02], [0.01, 0.01, 0.01], [1, 0, 1], cost_bps=10)
    np.testing.assert_allclose(net, [0.10 - 0.001, 0.01 - 0.001, 0.02 - 0.001])
    assert sw == 3


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_apply_positions_matches_the_javascript_engine():
    rng = np.random.default_rng(8)
    ret = rng.normal(0.007, 0.045, 240).round(6).tolist()
    cash = rng.uniform(0, 0.004, 240).round(6).tolist()
    pos = (rng.random(240) > 0.4).astype(int).tolist()
    js = ("import { applyPositions } from './docs/engine/timing.js';"
          f"const r = applyPositions({json.dumps(ret)}, {json.dumps(cash)}, {json.dumps(pos)}, 10);"
          "console.log(JSON.stringify(r));")
    out = json.loads(subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    py, sw = T.apply_positions(ret, cash, pos, 10)
    np.testing.assert_allclose(py, out["returns"], rtol=0, atol=1e-12)
    assert sw == out["switches"]


def _grid(forecaster_for_context, n=420, seed=31):
    dates = S.months(1990, n)
    market = S.iid(n, mu=0.007, sigma=0.045, seed=seed)
    rf = np.full(n, 0.002)
    x = np.log1p(market) - np.log1p(rf)
    paths = {C: P.walk_forward(dates, x, forecaster_for_context(C, x), name=f"C{C}", context=C) for C in P.CONTEXT_GRID}
    return paths, market[P.BURN_IN:], rf[P.BURN_IN:]


def test_perfect_foresight_passes_and_noise_does_not():
    def peek(C, x):
        # Deliberately cheats (reads the month being forecast), with noise that grows with C, so the 12 variants
        # differ and their ranking persists from one half of the sample to the other.
        rng = np.random.default_rng(C)
        def f(context, history, horizon):
            v = x[len(history)]
            m = v + rng.normal(0, 0.004 * C / 128)
            return {"mean": [m], "q10": [m - 1], "q30": [m - 0.01], "q50": [v + rng.normal(0, 0.004 * C / 128)], "q90": [m + 1]}
        return f
    paths, mkt, rf = _grid(peek)
    good = T.evaluate_timing(paths, mkt, rf)
    assert good["test"]["pass"] is True and good["deflatedSharpe"]["N"] == 12

    def noise(C, x):
        rng = np.random.default_rng(C)
        def f(context, history, horizon):
            v = rng.normal()
            return {"mean": [v], "q10": [v - 1], "q30": [v - 0.2], "q50": [v], "q90": [v + 1]}
        return f
    paths, mkt, rf = _grid(noise)
    bad = T.evaluate_timing(paths, mkt, rf)
    assert bad["test"]["pass"] is False
    assert bad["deflatedSharpe"]["dsr"] < 0.95


def test_grid_and_alignment_are_enforced():
    paths, mkt, rf = _grid(lambda C, x: P.historical_mean)
    with pytest.raises(ValueError, match="one path per context"):
        T.evaluate_timing({512: paths[512]}, mkt, rf)
    with pytest.raises(ValueError, match="align"):
        T.evaluate_timing(paths, mkt[:-1], rf)
    with pytest.raises(ValueError):
        T.positions(paths[512], "q90")


def test_runner_timing_flag(tmp_path):
    import importlib.util
    spec = importlib.util.spec_from_file_location("run_timesfm", ROOT / "scripts" / "run_timesfm.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = tmp_path / "r.json"
    assert mod.main(["--data", str(ROOT / "tests/fixtures/crosscheck-dataset.json"), "--timing", "--out", str(out)]) == 0
    r = json.loads(out.read_text())
    assert r["timing"]["deflatedSharpe"]["N"] == 12 and r["timing"]["primary"] == "C=512, mean>0"
    # The historical mean ignores C, so at most the 3 signals differ (here mean and median are both always positive).
    assert 1 <= r["timing"]["distinctVariants"] <= 3
