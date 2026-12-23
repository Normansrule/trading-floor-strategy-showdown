"""The macro board's Python reference reproduces the committed expected file (tests/fixtures/macro/)."""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EXPECTED = ROOT / "tests" / "fixtures" / "macro" / "expected-board.json"


def test_reference_regenerates_expected_file_unchanged():
    before = EXPECTED.read_text()
    subprocess.run([sys.executable, str(ROOT / "tests" / "python" / "macro_reference.py")], check=True, capture_output=True)
    assert EXPECTED.read_text() == before


def test_reference_spreads_are_long_minus_short():
    sys.path.insert(0, str(ROOT / "tests" / "python"))
    import macro_reference as M
    rows = [{"date": "2026-01-02", "yields": {"3 Mo": 4.0, "2 Yr": 4.5, "10 Yr": 4.25}}]
    out = M.treasury(rows)
    assert abs(out["spreads"]["10Y-2Y"]["value"] - (-0.25)) < 1e-12
    assert out["spreads"]["10Y-2Y"]["daysNegative"] == 1
    assert abs(out["spreads"]["10Y-3M"]["value"] - 0.25) < 1e-12


def test_reference_yoy_needs_the_same_date_a_year_earlier():
    import macro_reference as M
    obs = [("2025-01-01", 100.0), ("2026-01-01", 103.0), ("2026-02-01", 104.0)]
    assert M.transform(obs, "yoy") == [("2026-01-01", (103.0 / 100.0 - 1) * 100)]
    json.dumps(M.transform(obs, "diff"))
