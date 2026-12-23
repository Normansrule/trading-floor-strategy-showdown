"""Independent Python reference for the macro board, written from docs/MACRO_SPEC.md §4 alone.

    python3 tests/python/macro_reference.py   # regenerate tests/fixtures/macro/expected-board.json

Reads tests/fixtures/macro/synthetic-input.json (synthetic data in the parsed FRED/Treasury shape) and writes the
numbers the JavaScript engine (docs/engine/macro/board.js) must reproduce to 1e-9.
"""
from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "macro"

TENOR_YEARS = {
    "1 Mo": 1 / 12, "1.5 Month": 1.5 / 12, "2 Mo": 2 / 12, "3 Mo": 3 / 12, "4 Mo": 4 / 12, "6 Mo": 6 / 12,
    "1 Yr": 1, "2 Yr": 2, "3 Yr": 3, "5 Yr": 5, "7 Yr": 7, "10 Yr": 10, "20 Yr": 20, "30 Yr": 30,
}
TRANSFORM = {"DFF": "level", "CPIAUCSL": "yoy", "UNRATE": "level", "PAYEMS": "diff", "INDPRO": "yoy", "BAMLH0A0HYM2": "level"}


def shift(d: str, days: int) -> str:
    return (date.fromisoformat(d) + timedelta(days=days)).isoformat()


def by_obs(records):
    out: dict[str, list] = {}
    for r in records:
        out.setdefault(r["date"], []).append(r)
    for v in out.values():
        v.sort(key=lambda r: r["realtimeStart"])
    return dict(sorted(out.items()))


def latest(records):
    return [(d, rs[-1]["value"]) for d, rs in by_obs(records).items()]


def first(records):
    return [(d, rs[0]["value"], rs[0]["realtimeStart"]) for d, rs in by_obs(records).items()]


def as_of(records, day):
    out = []
    for d, rs in by_obs(records).items():
        cur = [r for r in rs if r["realtimeStart"] <= day <= r["realtimeEnd"]]
        if cur:
            out.append((d, cur[0]["value"]))
    return out


def transform(obs, kind):
    if kind == "level":
        return list(obs)
    if kind == "diff":
        return [(obs[i][0], obs[i][1] - obs[i - 1][1]) for i in range(1, len(obs))]
    if kind == "yoy":
        base = dict(obs)
        out = []
        for d, v in obs:
            prior = f"{int(d[:4]) - 1:04d}{d[4:]}"
            if prior in base:
                out.append((d, (v / base[prior] - 1) * 100))
        return out
    raise ValueError(kind)


def tile(sid, records):
    kind = TRANSFORM[sid]
    lat = latest(records)
    der = transform(lat, kind)
    d, v = der[-1]
    prev = der[-2] if len(der) > 1 else None
    first_day = next(f[2] for f in first(records) if f[0] == d)
    fp = dict(transform(as_of(records, first_day), kind)).get(d)
    recent = {o[0] for o in lat[-36:]}
    fr = {f[0]: f[1] for f in first(records) if f[0] in recent}
    la = {o[0]: o[1] for o in lat if o[0] in recent}
    diffs = [abs(la[k] - fr[k]) for k in sorted(recent)]
    return {
        "date": d, "value": v,
        "prevValue": prev[1] if prev else None,
        "change": v - prev[1] if prev else None,
        "firstPublishedOn": first_day, "firstPublished": fp,
        "revisedSinceFirst": v - fp if fp is not None else None,
        "revisions": {"window": len(diffs), "revised": sum(1 for x in diffs if x > 0),
                      "meanAbs": sum(diffs) / len(diffs), "maxAbs": max(diffs)},
    }


def treasury(rows):
    rows = sorted(rows, key=lambda r: r["date"])
    last = rows[-1]

    def on_or_before(day):
        c = [r for r in rows if r["date"] <= day]
        return c[-1] if c else None

    def points(r):
        return sorted(([TENOR_YEARS[k], v] for k, v in r["yields"].items() if k in TENOR_YEARS and v is not None))

    curves = [(last["date"], points(last))]
    for back in (30, 365):
        r = on_or_before(shift(last["date"], -back))
        if r:
            curves.append((r["date"], points(r)))
    lo = shift(last["date"], -365)
    spreads = {}
    for name, a, b in (("10Y-2Y", "10 Yr", "2 Yr"), ("10Y-3M", "10 Yr", "3 Mo")):
        h = [r["yields"][a] - r["yields"][b] for r in rows
             if r["date"] > lo and r["yields"].get(a) is not None and r["yields"].get(b) is not None]
        spreads[name] = {"value": h[-1], "min": min(h), "max": max(h), "daysNegative": sum(1 for x in h if x < 0), "days": len(h)}
    return {"curves": curves, "spreads": spreads}


def calendar(releases, now, days=45):
    until = shift(now, days)
    ev = [(d, r["name"], r["id"]) for r in releases for d in r["dates"] if now <= d <= until]
    return sorted(ev)


def main() -> None:
    fx = json.loads((FIXTURES / "synthetic-input.json").read_text())
    now, inp = fx["now"], fx["input"]
    out = {
        "tiles": {s["id"]: tile(s["id"], s["records"]) for s in inp["series"] if s["kind"] == "hit"},
        "treasury": treasury(inp["treasury"]["rows"]),
        "calendar": calendar(inp["calendar"]["releases"], now),
    }
    (FIXTURES / "expected-board.json").write_text(json.dumps(out, indent=1, sort_keys=True) + "\n")
    print("wrote", FIXTURES / "expected-board.json")


if __name__ == "__main__":
    main()
