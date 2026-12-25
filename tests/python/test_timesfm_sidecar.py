"""G7 sidecar contract on the Python side: pinned checkpoint, hash-checked local weights, strict JSON output.
No weights are downloaded; the hash check is exercised on small stand-in files."""
from __future__ import annotations

import importlib.util
import json
import re
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from timesfm_eval import model as TF  # noqa: E402


def _runner():
    spec = importlib.util.spec_from_file_location("run_timesfm", ROOT / "scripts" / "run_timesfm.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_checkpoint_pins_are_full_hashes():
    assert re.fullmatch(r"[0-9a-f]{40}", TF.REVISION)
    assert re.fullmatch(r"[0-9a-f]{64}", TF.WEIGHTS_SHA256)
    assert TF.WEIGHTS_FILE == "model.safetensors"


def test_weights_dir_must_hold_the_pinned_file(tmp_path):
    with pytest.raises(FileNotFoundError):
        TF.check_weights_dir(tmp_path)
    (tmp_path / "model.safetensors").write_bytes(b"not the weights")
    with pytest.raises(ValueError, match="does not match the pinned"):
        TF.check_weights_dir(tmp_path)


def test_weights_dir_accepts_a_file_with_the_pinned_hash(tmp_path, monkeypatch):
    (tmp_path / "model.safetensors").write_bytes(b"stand-in")
    monkeypatch.setattr(TF, "WEIGHTS_SHA256", TF.sha256_file(tmp_path / "model.safetensors"))
    assert TF.check_weights_dir(tmp_path) == tmp_path


def test_weights_are_checked_before_torch_is_imported(tmp_path, monkeypatch):
    # A wrong file must be refused even on a machine without torch or timesfm installed.
    monkeypatch.setitem(sys.modules, "torch", None)
    (tmp_path / "model.safetensors").write_bytes(b"x")
    with pytest.raises(ValueError):
        TF.make_forecaster(weights_dir=tmp_path)


def test_runner_output_is_strict_json(tmp_path):
    rt = _runner()
    assert rt.finite({"a": np.float64("nan"), "b": [np.inf, 1.5], "c": np.int64(3), "d": np.bool_(True)}) == \
        {"a": None, "b": [None, 1.5], "c": 3, "d": True}
    out = tmp_path / "s.json"
    rt.main(["--data", str(ROOT / "tests" / "fixtures" / "crosscheck-dataset.json"), "--out", str(out)])
    text = out.read_text()
    assert "NaN" not in text and "Infinity" not in text
    d = json.loads(text)
    assert set(d["windows"]) == {"A", "B", "C"}
