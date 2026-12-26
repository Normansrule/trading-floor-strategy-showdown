"""Run the independent Python reference on the synthetic fixtures and write expected outputs.

    python3 tests/python/make_expected.py            # regenerate tests/fixtures/expected-*.json and mathx-expected.json
    python3 tests/python/make_expected.py --dataset PATH --config NAME   # print one run as JSON to stdout
                                                    # (used by the JS test for the optional local French data)

Parameter names in CONFIGS use the JavaScript engine's names (the fixture is shared); PARAM_MAP translates them
to the spec's names used by reference.py.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
from scipy import stats

sys.path.insert(0, str(Path(__file__).resolve().parent))
import reference as R  # noqa: E402

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
ALL = ["buy-hold-market", "equal-weight", "faber-sma", "tsmom", "xs-momentum", "st-reversal", "mean-variance"]

# JS param name -> spec param name (only where they differ)
PARAM_MAP = {"tsmom": {"lookback": "k", "targetVol": "target"}}

CONFIGS = {
    "defaults-realistic": {"specs": [{"id": s, "params": {}} for s in ALL], "costs": "realistic"},
    "defaults-naive": {"specs": [{"id": s, "params": {}} for s in ALL], "costs": "naive"},
    "window-realistic": {"specs": [{"id": s, "params": {}} for s in ALL], "costs": "realistic",
                         "start": "2001-07", "end": "2012-12"},
    "nondefault-realistic": {
        "specs": [
            {"id": "buy-hold-market", "params": {}},
            {"id": "equal-weight", "params": {}},
            {"id": "faber-sma", "params": {"L": 5}},
            {"id": "tsmom", "params": {"lookback": 6}},
            {"id": "xs-momentum", "params": {"J": 11, "K": 1, "skip": 1}},
            {"id": "st-reversal", "params": {"n": 2}},
            {"id": "mean-variance", "params": {"M": 60}},
        ],
        "costs": "realistic",
    },
    "nondefault-naive-trials": {
        "specs": [
            {"id": "buy-hold-market", "params": {}},
            {"id": "tsmom", "params": {"lookback": 6, "targetVol": 0.2, "com": 6}},
            {"id": "xs-momentum", "params": {"J": 3, "K": 3, "n": 2}},
            {"id": "mean-variance", "params": {"M": 60}},
        ],
        "costs": "naive",
        # explicit trial list (replaces the shown runs' SRs, as the engine's `trials` option does)
        "trials": [0.05, 0.12, -0.03, 0.2, 0.08, 0.15, 0.01],
    },
    "inverse-vol-realistic": {
        "specs": [
            {"id": "buy-hold-market", "params": {}},
            {"id": "equal-weight", "params": {}},
            {"id": "inverse-vol", "params": {}},
            {"id": "inverse-vol", "params": {"M": 12}},
        ],
        "costs": "realistic",
    },
    "pairs-realistic": {
        "specs": [
            {"id": "buy-hold-market", "params": {}},
            {"id": "ggr-pairs", "params": {}},
            {"id": "ggr-pairs", "params": {"F": 24, "Tr": 3, "n": 3, "k": 1.5}},
            {"id": "ggr-pairs", "params": {"F": 6, "Tr": 12, "n": 10, "k": 0.75}},
        ],
        "costs": "realistic",
    },
}

# PBO / CSCV cross-check: sweeps run by each implementation's own engine, then CSCV on the trial matrix.
PBO_CONFIGS = [
    {"name": "faber-L2-13-S8", "id": "faber-sma", "params": [{"L": L} for L in range(2, 14)], "S": 8},
    {"name": "faber-L2-13-S10", "id": "faber-sma", "params": [{"L": L} for L in range(2, 14)], "S": 10},
    {"name": "faber-L2-13-S16", "id": "faber-sma", "params": [{"L": L} for L in range(2, 14)], "S": 16},
    {"name": "pairs-k-S6", "id": "ggr-pairs", "params": [{"k": k} for k in (0.5, 1.0, 1.5, 2.0, 2.5, 3.0)], "S": 6},
]

FIXTURE_CONFIGS = {
    "crosscheck": ["defaults-realistic", "defaults-naive", "window-realistic", "nondefault-realistic",
                   "nondefault-naive-trials", "pairs-realistic", "inverse-vol-realistic"],
    "stress": ["defaults-realistic", "nondefault-realistic", "pairs-realistic", "inverse-vol-realistic"],
    "singular": ["nondefault-realistic"],
}


def to_spec_params(sid: str, params: dict) -> dict:
    m = PARAM_MAP.get(sid, {})
    return {m.get(k, k): v for k, v in params.items()}


def jnum(x):
    """JSON-safe number: +/-inf and nan become strings."""
    if x is None:
        return None
    x = float(x)
    if math.isnan(x):
        return "NaN"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    return x


def jlist(a):
    return [jnum(v) for v in np.asarray(a, float).ravel()]


def run_config(ds: dict, cfg: dict) -> dict:
    specs = [(s["id"], to_spec_params(s["id"], s["params"])) for s in cfg["specs"]]
    res = R.compare(ds, specs, R.COST_PRESETS[cfg["costs"]], cfg.get("start"), cfg.get("end"),
                    trials=cfg.get("trials"))
    runs = []
    for r in res["runs"]:
        m = r["metrics"]
        runs.append({
            "id": r["id"],
            "dates": r["dates"],
            "net": jlist(r["net"]),
            "excessNet": jlist(r["excessNet"]),
            "grossExcess": jlist(r["grossExcess"]),
            "turnover": jlist(r["turnover"]),
            "grossExposure": jlist(r["grossExposure"]),
            "netExposure": jlist(r["netExposure"]),
            "ruinedAt": r["ruinedAt"],
            "metrics": {k: (jlist(v) if isinstance(v, list) else jnum(v)) for k, v in m.items()},
            "deflatedSharpe": None if r["dsr"] is None else jnum(r["dsr"]["dsr"]),
            "sr0": None if r["dsr"] is None else jnum(r["dsr"]["sr0"]),
            "test": None if r["vsBenchmark"] is None else {k: jnum(v) for k, v in r["vsBenchmark"].items()},
            "attribution": None if r["attribution"] is None else {
                "names": r["attribution"]["names"], "beta": jlist(r["attribution"]["beta"]),
                "se": jlist(r["attribution"]["se"]), "r2": jnum(r["attribution"]["r2"]),
                "lags": r["attribution"]["lags"]},
        })
    w = res["window"]
    return {
        "config": cfg,
        "fingerprint": res["fingerprint"],
        "window": {"firstEval": w["firstEval"], "endIdx": w["endIdx"], "binding": w["binding"]},
        "conditions": {"evalStart": w["evalStart"], "evalEnd": w["evalEnd"]},
        "correlation": [jlist(row) for row in res["correlation"]],
        "runs": runs,
    }


def mathx_expected() -> dict:
    rng = np.random.default_rng(12345)
    xs = [-8.5, -6, -3.2, -2, -1.2, -0.5, -1e-3, 0, 1e-3, 0.3, 1, 1.959963984540054, 2.5, 4, 6.5, 9]
    ps = [1e-12, 1e-6, 0.001, 0.01, 0.02425, 0.025, 0.1, 0.3, 0.5, 0.7, 0.95, 0.975, 0.99, 0.999, 1 - 1e-6]
    samples = {
        "normal200": np.round(rng.standard_normal(200), 12).tolist(),
        "t4_150": np.round(rng.standard_t(4, 150) * 0.03, 12).tolist(),
        "skewed60": np.round(np.exp(rng.standard_normal(60) * 0.5) - 1, 12).tolist(),
    }
    moments = {}
    for name, x in samples.items():
        a = np.asarray(x)
        moments[name] = {
            "x": x,
            "mean": float(a.mean()),
            "variance": float(a.var(ddof=1)),
            "skewness": R.skewness(a),
            "kurtosisRaw": R.kurtosis_raw(a),
            "autocorr": [R.autocorr(a, k) for k in range(1, 12)],
        }
    mats = []
    for n in (2, 4, 7):
        A = rng.standard_normal((n, n)) + n * np.eye(n) * 0.5
        b = rng.standard_normal(n)
        mats.append({"A": A.tolist(), "b": b.tolist(), "inv": np.linalg.inv(A).tolist(),
                     "x": np.linalg.solve(A, b).tolist(), "cond": float(np.linalg.cond(A))})
    return {
        "generator": "tests/python/make_expected.py (scipy.stats.norm, numpy.linalg)",
        "normCdf": [[x, float(stats.norm.cdf(x))] for x in xs],
        "normInv": [[p, float(stats.norm.ppf(p))] for p in ps],
        "moments": moments,
        "linalg": mats,
    }


# Information-diffusion diagnostics (docs/research/INFORMATION_DIFFUSION.md §3). Periods are part of the fixture so
# the JS test uses exactly these; the engine's own defaults are tested against the spec separately.
DIFFUSION_MOM_PERIODS = [
    {"id": "full"},
    {"id": "hls-sample", "start": "1980-01", "end": "1996-12"},
    {"id": "post-sample-pre-publication", "start": "1997-01", "end": "2000-01"},
    {"id": "post-publication", "start": "2000-02"},
]
DIFFUSION_LEADLAG_PERIODS = [
    {"id": "full"},
    {"id": "before-1990", "end": "1989-12"},
    {"id": "from-1990", "start": "1990-01"},
    {"id": "too-short", "start": "2010-01"},
]


def diffusion_dataset() -> dict:
    """SYNTHETIC six size/momentum series with a planted lead of big over small and a decaying small-stock spread."""
    rng = np.random.default_rng(20261124)
    dates = [f"{y:04d}-{m:02d}" for y in range(1975, 2011) for m in range(1, 13)]
    T = len(dates)
    big = 0.008 + 0.045 * rng.standard_normal(T)
    small = np.empty(T); small[0] = 0.01
    small[1:] = 0.004 + 0.3 * big[:-1] + 0.9 * big[1:] + 0.03 * rng.standard_normal(T - 1)
    decay = np.array([1.0 if d < "2000-02" else 0.25 for d in dates])
    ws = 0.009 * decay + 0.04 * rng.standard_normal(T)
    wb = 0.003 * decay + 0.035 * rng.standard_normal(T)
    sm = small + 0.01 * rng.standard_normal(T); bm = big + 0.008 * rng.standard_normal(T)
    six = {"smallLow": small - ws / 2, "smallMid": sm, "smallHigh": small + ws / 2,
           "bigLow": big - wb / 2, "bigMid": bm, "bigHigh": big + wb / 2}
    return {"note": "SYNTHETIC - seeded random numbers, not market data.", "dates": dates,
            "series": {k: np.round(v, 12).tolist() for k, v in six.items()},
            "momPeriods": DIFFUSION_MOM_PERIODS, "leadLagPeriods": DIFFUSION_LEADLAG_PERIODS}


def diffusion_expected(ds: dict) -> dict:
    return {"note": "Expected values from the independent Python reference (tests/python/reference.py).",
            "momentumBySize": R.momentum_by_size(ds["dates"], ds["series"], ds["momPeriods"]),
            "leadLag": R.lead_lag(ds["dates"], ds["series"], ds["leadLagPeriods"])}


def decay_dataset() -> dict:
    """SYNTHETIC monthly excess returns: 'planted' has mean 0.008 before 1996-01 and 0.002 after (75% decay)."""
    rng = np.random.default_rng(20261126)
    dates = [f"{y:04d}-{m:02d}" for y in range(1960, 2021) for m in range(1, 13)]
    T = len(dates)
    planted = np.where(np.array(dates) < "1996-01", 0.008, 0.002) + 0.02 * rng.standard_normal(T)
    noise = 0.03 * rng.standard_normal(T)
    cases = [
        {"name": "planted-with-sample-end", "series": "planted", "options": {"publishedYear": 1995, "sampleEnd": "1989-12"}},
        {"name": "planted-no-sample-end", "series": "planted", "options": {"publishedYear": 1995}},
        {"name": "noise-late-publication", "series": "noise", "options": {"publishedYear": 2019}},
        {"name": "noise-early-publication", "series": "noise", "options": {"publishedYear": 1952}},
    ]
    return {"note": "SYNTHETIC - seeded random numbers, not market data.", "dates": dates,
            "series": {"planted": np.round(planted, 12).tolist(), "noise": np.round(noise, 12).tolist()}, "cases": cases}


def decay_expected(ds: dict) -> dict:
    out = {}
    for c in ds["cases"]:
        o = c["options"]
        out[c["name"]] = R.publication_split(ds["dates"], ds["series"][c["series"]], o["publishedYear"], o.get("sampleEnd"))
    return {"note": "Expected values from the independent Python reference (tests/python/reference.py).", "cases": out}


def brief_dataset() -> dict:
    """SYNTHETIC monthly series for the Desk Brief (docs/BRIEF_SPEC.md): GARCH(1,1)-like returns (so volatility
    clusters), a cash rate, and a CAPE-like series that drifts with prices. Not market data."""
    rng = np.random.default_rng(20261226)
    dates = [f"{y:04d}-{m:02d}" for y in range(1900, 2024) for m in range(1, 13)]
    T = len(dates)
    h, ret = 0.0016, []
    for _ in range(T):
        e = math.sqrt(h) * rng.standard_normal()
        ret.append(0.006 + e)
        h = 0.0001 + 0.12 * e * e + 0.82 * h
    ret = np.clip(np.asarray(ret), -0.6, 0.6)
    cash = 0.003 + 0.001 * np.sin(np.arange(T) / 40.0)
    logc, cape = math.log(16.0), []
    for t in range(T):
        logc += 0.9 * (ret[t] - 0.006) - 0.004 * (logc - math.log(16.0)) + 0.01 * rng.standard_normal()
        cape.append(round(math.exp(logc), 6))
    cape = [None] * 120 + cape[120:-4] + [None] * 4   # no CAPE in the first ten years; latest months not yet published
    # A second series whose last year falls, so trend and momentum sit in the other state.
    down = ret.copy()
    down[-12:] = -0.03 + 0.01 * rng.standard_normal(12)
    up = ret.copy()
    up[-12:] = 0.02 + 0.01 * rng.standard_normal(12)
    short_cape = [None] * (T - 124) + cape[T - 124:]
    cases = [
        {"name": "with-cape", "ret": "up", "cash": "cash", "cape": "cape"},
        {"name": "falling-no-cape", "ret": "down", "cash": "zero", "cape": None},
        {"name": "short-cape", "ret": "down", "cash": "cash", "cape": "shortCape"},
    ]
    return {"note": "SYNTHETIC - seeded random numbers, not market data.", "dates": dates,
            "series": {"ret": np.round(ret, 12).tolist(), "down": np.round(down, 12).tolist(), "up": np.round(up, 12).tolist(),
                       "cash": np.round(cash, 12).tolist(), "zero": [0.0] * T, "cape": cape, "shortCape": short_cape},
            "cases": cases}


def brief_expected(ds: dict) -> dict:
    out = {}
    for c in ds["cases"]:
        s = ds["series"]
        out[c["name"]] = R.brief_numbers(ds["dates"], s[c["ret"]], s[c["cash"]], s[c["cape"]] if c["cape"] else None)
    return {"note": "Expected values from the independent Python reference (tests/python/reference.py, brief_numbers).", "cases": out}


def write_brief():
    bds = brief_dataset()
    (FIXTURES / "brief-dataset.json").write_text(json.dumps(bds, allow_nan=False) + "\n")
    p = FIXTURES / "expected-brief.json"
    p.write_text(json.dumps(brief_expected(bds), allow_nan=False) + "\n")
    print("wrote", p)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset")
    ap.add_argument("--config")
    ap.add_argument("--brief", action="store_true", help="only regenerate the Desk Brief fixtures")
    a = ap.parse_args()
    if a.brief:
        write_brief()
        return
    if a.dataset:
        ds = json.loads(Path(a.dataset).read_text())
        json.dump(run_config(ds, CONFIGS[a.config]), sys.stdout, allow_nan=False)
        return
    for fx, names in FIXTURE_CONFIGS.items():
        ds = json.loads((FIXTURES / f"{fx}-dataset.json").read_text())
        out = {"note": "Expected values from the independent Python reference (tests/python/reference.py). "
                       "Regenerate with: python3 tests/python/make_expected.py",
               "dataset": f"{fx}-dataset.json",
               "runs": {n: run_config(ds, CONFIGS[n]) for n in names}}
        p = FIXTURES / f"expected-{fx}.json"
        p.write_text(json.dumps(out, allow_nan=False) + "\n")
        print("wrote", p)
    ds = json.loads((FIXTURES / "crosscheck-dataset.json").read_text())
    pbo = []
    for c in PBO_CONFIGS:
        specs = [(c["id"], to_spec_params(c["id"], pp)) for pp in c["params"]]
        res = R.compare(ds, specs, R.COST_PRESETS["realistic"])
        M = np.column_stack([np.asarray(r["excessNet"], float) for r in res["runs"]])
        out = R.cscv(M, c["S"])
        pbo.append({"config": c, "T": int(M.shape[0]), **{k: (jlist(v) if isinstance(v, list) else jnum(v)) for k, v in out.items()}})
    p = FIXTURES / "expected-pbo.json"
    p.write_text(json.dumps({"note": "CSCV (spec §8) by the Python reference on its own sweeps of crosscheck-dataset.json, realistic costs.",
                             "cases": pbo}, allow_nan=False) + "\n")
    print("wrote", p)
    dds = diffusion_dataset()
    (FIXTURES / "diffusion-dataset.json").write_text(json.dumps(dds, allow_nan=False) + "\n")
    p = FIXTURES / "expected-diffusion.json"
    p.write_text(json.dumps(diffusion_expected(dds), allow_nan=False) + "\n")
    print("wrote", p)
    kds = decay_dataset()
    (FIXTURES / "decay-dataset.json").write_text(json.dumps(kds, allow_nan=False) + "\n")
    p = FIXTURES / "expected-decay.json"
    p.write_text(json.dumps(decay_expected(kds), allow_nan=False) + "\n")
    print("wrote", p)
    write_brief()
    p = FIXTURES / "mathx-expected.json"
    p.write_text(json.dumps(mathx_expected(), allow_nan=False, indent=1) + "\n")
    print("wrote", p)


if __name__ == "__main__":
    main()
