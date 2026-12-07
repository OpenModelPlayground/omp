"""The `code` tool: run a short Python snippet in CPython compiled to WASI, under wasmtime.

Untrusted code never runs as native code: the guest is WebAssembly with no preopened
directories, no environment, no sockets, 256 MB of memory and a 5 s epoch deadline (see
runner.py). The wasmtime host runs in a child process with an empty environment that is killed
on a wall-clock timeout, so a hung or crashing guest cannot take the worker down with it.
"""

import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

MAX_CODE = 10_000
MAX_OUTPUT = 4_000
WALL_SECONDS = 8.0  # the guest's own deadline is 5 s; this also covers start-up
COMPILE_SECONDS = 180.0
UNAVAILABLE = "code tool unavailable"

_RUNNER = Path(__file__).with_name("runner.py")
_lock = threading.Lock()
_cache: dict[str, str] = {}


def wasm_path() -> str | None:
    p = os.environ.get("OMP_PYTHON_WASM", "")
    return p if p and os.path.isfile(p) else None


def available() -> bool:
    if not wasm_path():
        return False
    try:
        import wasmtime  # noqa: F401
    except ImportError:
        return False
    return True


def _child(wasm: str, cwasm: str, code: str, timeout: float) -> dict | None:
    proc = subprocess.Popen(
        [sys.executable, "-I", str(_RUNNER), wasm, cwasm],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env={},  # nothing from the worker's environment reaches the sandbox host
        cwd=os.path.dirname(cwasm),
        start_new_session=True,
    )
    try:
        out, _ = proc.communicate(code.encode(), timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        proc.communicate()
        return None
    try:
        return json.loads(out.decode().strip().splitlines()[-1])
    except (ValueError, IndexError):
        return {"output": "[sandbox failed]", "error": True}


def _compiled(wasm: str) -> str:
    """A private per-process path for the compiled module; compiles it on first use."""
    if wasm not in _cache:
        path = os.path.join(tempfile.mkdtemp(prefix="omp-wasm-"), "python.cwasm")
        _child(wasm, path, "", COMPILE_SECONDS)
        if not os.path.exists(path):
            return path  # the run will try to compile again
        _cache[wasm] = path
    return _cache[wasm]


def run_code(python: str) -> str:
    """JSON {"output": stdout and stderr, trimmed, "error": bool}, or UNAVAILABLE."""
    wasm = wasm_path()
    if not wasm or not available():
        return UNAVAILABLE
    if len(python) > MAX_CODE:
        return f"error: code longer than {MAX_CODE} characters"
    try:
        with _lock:
            r = _child(wasm, _compiled(wasm), python, WALL_SECONDS)
    except OSError:
        return "error: sandbox failed to start"
    if r is None:
        r = {"output": "[time limit reached]", "error": True}
    text = str(r.get("output", ""))
    if len(text) > MAX_OUTPUT:
        text = text[:MAX_OUTPUT] + "\n[output truncated]"
    return json.dumps({"output": text, "error": bool(r.get("error"))})
