"""Child process that runs one Python snippet in CPython-on-WASI under wasmtime.

Usage: python -I runner.py WASM CWASM < code. Prints one JSON line {"output", "error"} and exits.
The guest gets no preopened directories, no environment, no sockets, a memory cap and an epoch
deadline. The parent also kills this process on a wall-clock timeout, because a guest blocked in a
WASI call (e.g. time.sleep) is not interrupted by the epoch deadline.
"""

import contextlib
import json
import os
import sys
import threading

import wasmtime as w

MEMORY = 256 << 20
SECONDS = 5.0
MAX_OUT = 16_000  # bytes kept per run; the parent trims further


def engine() -> w.Engine:
    cfg = w.Config()
    cfg.epoch_interruption = True
    return w.Engine(cfg)


def module(eng: w.Engine, wasm: str, cwasm: str) -> w.Module:
    # The compiled cache lives in a private directory created by the parent.
    if os.path.exists(cwasm):
        with contextlib.suppress(Exception):  # stale or foreign cache: recompile
            return w.Module.deserialize_file(eng, cwasm)
    mod = w.Module.from_file(eng, wasm)
    tmp = f"{cwasm}.{os.getpid()}"
    with open(tmp, "wb") as f:
        f.write(mod.serialize())
    os.replace(tmp, cwasm)
    return mod


def run(eng: w.Engine, mod: w.Module, code: str) -> dict:
    out = bytearray()

    def sink(data) -> int:
        room = MAX_OUT - len(out)
        if room > 0:
            out.extend(bytes(data[:room]))
        return len(data)  # swallow the rest so the guest keeps going

    wasi = w.WasiConfig()
    wasi.argv = ["python", "-I", "-c", code]
    wasi.stdout_custom = sink
    wasi.stderr_custom = sink
    store = w.Store(eng)
    store.set_wasi(wasi)
    store.set_limits(memory_size=MEMORY, table_elements=100_000, instances=1, tables=4, memories=1)
    store.set_epoch_deadline(1)
    timer = threading.Timer(SECONDS, eng.increment_epoch)
    timer.start()
    linker = w.Linker(eng)
    linker.define_wasi()
    error, note = False, ""
    try:
        linker.instantiate(store, mod).exports(store)["_start"](store)
    except w.ExitTrap as e:
        error = e.code != 0
    except w.Trap as e:
        error = True
        note = "time limit reached" if e.trap_code == w.TrapCode.INTERRUPT else "sandbox trap"
    except w.WasmtimeError:
        error, note = True, "sandbox error"
    finally:
        timer.cancel()
    text = out.decode("utf-8", "replace")
    if note:
        text += ("\n" if text else "") + f"[{note}]"
    return {"output": text, "error": error}


def main() -> None:
    wasm, cwasm = sys.argv[1], sys.argv[2]
    code = sys.stdin.read()
    eng = engine()
    mod = module(eng, wasm, cwasm)
    result = run(eng, mod, code) if code else {"output": "", "error": False}
    sys.stdout.write(json.dumps(result) + "\n")
    sys.stdout.flush()
    os._exit(0)  # skip interpreter teardown, which can abort inside wasmtime's runtime threads


if __name__ == "__main__":
    main()
