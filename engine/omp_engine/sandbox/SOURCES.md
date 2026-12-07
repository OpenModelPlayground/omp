# Sandbox sources

The `code` tool runs CPython compiled to WebAssembly (WASI preview 1) under the `wasmtime`
Python package. The binary is not committed; `worker/Dockerfile` and
`scripts/fetch_python_wasm.sh` download it and check the SHA-256.

| | |
|---|---|
| File | `python-3.12.0.wasm` (the "aio" build: standard library embedded with wasi-vfs, no directory mounts needed) |
| Release | VMware Labs webassembly-language-runtimes, tag `python/3.12.0+20231211-040d5a6` |
| URL | https://github.com/vmware-labs/webassembly-language-runtimes/releases/download/python%2F3.12.0%2B20231211-040d5a6/python-3.12.0.wasm |
| SHA-256 | `e5dc5a398b07b54ea8fdb503bf68fb583d533f10ec3f930963e02b9505f7a763` (matches the release's `.sha256sum` file) |
| Size | 26,267,204 bytes |

Licences, all compatible with this Apache-2.0 project:

- Build scripts: Apache-2.0 (VMware, Inc.)
- CPython 3.12.0 and its standard library: Python Software Foundation License 2
- Statically linked: wasi-libc (Apache-2.0 WITH LLVM-exception / MIT), wasi-vfs (Apache-2.0 / MIT),
  zlib 1.2.13 (zlib), bzip2 1.0.8 (bzip2 licence, BSD-style), SQLite 3.42.0 (public domain),
  libuuid 1.0.3 (BSD-3-Clause)

To change the version, update the URL and SHA-256 in `scripts/fetch_python_wasm.sh`,
`worker/Dockerfile` and this file together.
