import importlib.util
import json
import os
import time
from pathlib import Path

import pytest
from omp_engine import chat, sandbox

LOCAL = Path(__file__).resolve().parents[2] / ".dev" / "python.wasm"
WASM = os.environ.get("OMP_PYTHON_WASM") or str(LOCAL)

needs_wasm = pytest.mark.skipif(
    not os.path.isfile(WASM) or importlib.util.find_spec("wasmtime") is None,
    reason="CPython WASI build not found (run scripts/fetch_python_wasm.sh) or wasmtime missing",
)


@pytest.fixture
def wasm(monkeypatch):
    monkeypatch.setenv("OMP_PYTHON_WASM", WASM)


def run(code: str) -> dict:
    return json.loads(sandbox.run_code(code))


def test_unavailable_without_wasm(monkeypatch, tmp_path):
    monkeypatch.delenv("OMP_PYTHON_WASM", raising=False)
    assert sandbox.run_code("print(1)") == sandbox.UNAVAILABLE
    monkeypatch.setenv("OMP_PYTHON_WASM", str(tmp_path / "missing.wasm"))
    assert sandbox.run_code("print(1)") == sandbox.UNAVAILABLE
    assert chat.run_tool("code", {"python": "print(1)"}) == sandbox.UNAVAILABLE


@needs_wasm
def test_runs_and_prints(wasm):
    assert run("print(6 * 7)\nimport math; print(math.factorial(10))") == {
        "output": "42\n3628800\n",
        "error": False,
    }
    r = run("raise ValueError('boom')")
    assert r["error"] and "ValueError: boom" in r["output"]


@needs_wasm
def test_output_capped(wasm):
    r = run("print('x' * 100_000)")
    assert len(r["output"]) <= sandbox.MAX_OUTPUT + 30
    assert r["output"].endswith("[output truncated]")


@needs_wasm
def test_infinite_loop_stopped(wasm):
    t = time.monotonic()
    r = run("while True: pass")
    assert r["error"] and "time limit" in r["output"]
    assert time.monotonic() - t < sandbox.WALL_SECONDS + 2


@needs_wasm
def test_blocking_sleep_stopped(wasm):
    t = time.monotonic()
    r = run("import time; time.sleep(60)")
    assert r["error"] and "time limit" in r["output"]
    assert time.monotonic() - t < sandbox.WALL_SECONDS + 2


@needs_wasm
def test_memory_limited(wasm):
    r = run("x = bytearray(400 * 2**20)")
    assert r["error"] and "MemoryError" in r["output"]
    r = run("x = []\nwhile True: x.append(bytearray(2**20))")
    assert r["error"]


@needs_wasm
def test_no_network(wasm):
    r = run("import socket\ns = socket.socket()\ns.connect(('93.184.215.14', 80))")
    assert r["error"]
    r = run("import urllib.request\nurllib.request.urlopen('http://169.254.169.254/', timeout=2)")
    assert r["error"]


@needs_wasm
def test_no_host_files_or_env(wasm, monkeypatch):
    monkeypatch.setenv("OMP_SECRET_PROBE", "leak-me")
    r = run("print(open('/etc/passwd').read())")
    assert r["error"] and "root:" not in r["output"]
    r = run("import os\nprint(os.listdir('/'))")
    assert r["error"] and "etc" not in r["output"]
    r = run("print(open('/proc/self/environ').read())")
    assert r["error"]
    r = run("import os\nprint(dict(os.environ))")
    assert r == {"output": "{}\n", "error": False}


@needs_wasm
def test_runs_are_isolated(wasm):
    run("import builtins\nbuiltins.marker = 1\nopen('state.txt', 'w').write('x')")
    r = run("import builtins\nprint(hasattr(builtins, 'marker'))")
    assert r == {"output": "False\n", "error": False}


@needs_wasm
def test_agent_tool(wasm):
    assert json.loads(chat.run_tool("code", {"python": "print(2 ** 10)"}))["output"] == "1024\n"
