# ADR 0004: TimesFM as a local Python sidecar, with no bridge to the page

- **Status:** Accepted for review in the G7 pull request (built; the first real run on Alek's computer is still to do).
- **Date:** 2026-12-25
- **Scope:** the Electron desktop app (`desktop/electron/timesfm.mjs`, `desktop/electron/sidecar.mjs`), the Python
  harness (`timesfm_eval/`, `scripts/run_timesfm.py`) and the backtest lab page (`docs/lab.html`). The website never
  runs TimesFM.

ADR 0002 (macro board) and ADR 0003 (filings) live on their own pull requests (#49, #51); this ADR follows the same
"no bridge" pattern and does not depend on them.

## Context

G7 asks for the TimesFM forecasting model in the backtest lab, as an algorithm under test, with its out-of-sample
record on a "Forecast skill" card. The project rules that bind it:

- TimesFM is Python only (no JavaScript twin); TimesFM 2.5 weights are Apache-2.0 and are the default; TimesFM 3.0
  weights are non-commercial and are never bundled, mirrored or used for the record (`docs/TIMESFM_SPEC.md` §1).
- Network calls only in the main process, to an exact-host allowlist; the renderer stays sandboxed.
- The desktop app has no preload script and no IPC; ADR 0001's bridge is still only proposed.
- Data the user downloads (French, Shiller) stays on their computer; only summary numbers may ever be published.

So something outside the page has to run a 200-million-parameter PyTorch model on the user's own data, and its
result has to reach the page without giving the page a channel to the main process.

## Decision

1. **The user's own Python, chosen once.** Lab → *TimesFM: choose Python…* opens a file dialog. The app runs the
   chosen interpreter with `-I` (isolated mode) and a fixed check script, and accepts it only with Python 3.10+,
   numpy, scipy, torch and `timesfm` **2.0.2** (the package version that documents the TimesFM 2.5 API; 3.x archives
   it). The path is saved in `<userData>/timesfm-sidecar.json` (mode 0600). The app never installs Python packages:
   the user creates a virtual environment and runs `pip install "timesfm[torch]==2.0.2" scipy`.
2. **Weights downloaded by the main process, once, verified.** Lab → *TimesFM: download the weights* fetches
   `model.safetensors` of `google/timesfm-2.5-200m-pytorch` at the pinned commit
   `1d952420fba87f3c6dee4f240de0f1a0fbc790e3` (read on the Hugging Face commits API, 2026-12-25) in a separate
   in-memory session whose `webRequest` cancels every URL that is not `https` on an exact host in `WEIGHTS_HOSTS`
   (`huggingface.co` plus Hugging Face's file-storage hosts), with a 1.1 GB cap. The bytes are hashed while they
   stream and kept only if the SHA-256 equals
   `2f776efe6245e42b24bc4153ffdf61810140210e4bd3b01fb21f7aa779ab6ce8` (the value on the file's Hugging Face page,
   2026-12-25). They live in `<userData>/models/timesfm-2.5-200m-pytorch/<revision>/` and are never bundled.
3. **The child process is offline by construction.** Lab → *TimesFM: run the evaluation* spawns
   `python -I scripts/run_timesfm.py --data <userData>/data/french.json --model timesfm-2.5 --weights <dir> --timing --out <tmp>`
   with `shell: false`, no stdin, and an environment rebuilt from a short allowlist (`PATH`, home and temp folders,
   locale): no API keys or tokens are inherited; `HF_HUB_OFFLINE=1` and its siblings are set; every proxy variable
   points at `127.0.0.1:9`, where nothing listens. Python checks the weights' SHA-256 again before importing torch
   (`timesfm_eval/model.py → check_weights_dir`) and loads them from the folder, so the `timesfm` library has nothing
   to download. `check_repo_id` still refuses any TimesFM 3 identifier.
4. **One validated file back, no bridge.** The main process reads the runner's JSON (2 MB cap), wraps it with the
   pinned checkpoint, and validates it with `docs/engine/forecast-skill.js` (plain data only, finite numbers, known
   model and checkpoint, short strings, no odd keys) before writing `<userData>/data/timesfm-summary.json`. The lab
   page reads that file over the existing read-only `app://showdown/data/local/` route and validates it again before
   showing it with `textContent`. The page cannot start, stop or talk to the sidecar.
5. **Menu-driven, one run at a time, stoppable.** The Lab menu shows the state (downloading, running) and has *Stop*;
   quitting the app kills the child.

## Options considered

- **A preload bridge (ADR 0001) with `runForecast()`.** Rejected for now: it would be the first IPC channel in the app
  for a feature that needs no page input beyond "run", and ADR 0001 is not accepted.
- **Bundling Python and the model in the installer.** Rejected: hundreds of MB per platform, a second supply chain to
  sign and update, and the spec says user-downloaded.
- **Letting the `timesfm` library download the weights itself (`from_pretrained(repo_id)`).** Rejected: that is a
  network call from a child process, outside the main-process allowlist, and it does not check a pinned hash.
- **ONNX or a JavaScript port in the renderer.** Rejected: no official port; the spec requires the reference Python
  implementation, pinned.
- **A local HTTP server between the page and Python.** Rejected: an open port is exactly what the desktop app avoids.

## Consequences

- The user's Python environment is trusted code that the user chose; the app does not sandbox it at the operating
  system level. The environment rebuild and dead proxies stop *accidental* network use (the library's own downloads,
  telemetry); they do not stop deliberately malicious code in a package the user installed. This is stated in
  SECURITY_MODEL §2.3d.
- The Python files run from `app.asar.unpacked` (`build.asarUnpack`), which asar integrity validation does not cover.
  Anyone who can change files in the install folder can already change the app; no new privilege is involved.
- **Unverified until the first real download:** the storage host the resolve URL redirects to. If Hugging Face uses a
  host not in `WEIGHTS_HOSTS`, the download fails closed and the error names the host; adding it is a one-line,
  reviewed change. The SHA-256 check holds whatever host serves the bytes.
- **Not measured yet:** run time on a laptop CPU (four context lengths × roughly 1,100 monthly forecasts), and the
  CPU reproducibility tolerance the spec asks for (§7). Both are recorded after the first run.
- The record covers the returns, direction and calibration tests and the timing test. The volatility test still needs
  daily data and a GARCH(1,1) baseline (spec §5), and the direction test needs the break-even accuracy passed in; the
  card says "not run" for both until then.
