#!/usr/bin/env bash
# Download the CPython WASI build used by the agent's `code` tool and check its SHA-256.
# Usage: scripts/fetch_python_wasm.sh [destination]   (default .dev/python.wasm)
# Source, version and licence: engine/omp_engine/sandbox/SOURCES.md
set -euo pipefail
cd "$(dirname "$0")/.."
URL="https://github.com/vmware-labs/webassembly-language-runtimes/releases/download/python%2F3.12.0%2B20231211-040d5a6/python-3.12.0.wasm"
SHA256="e5dc5a398b07b54ea8fdb503bf68fb583d533f10ec3f930963e02b9505f7a763"
dest="${1:-.dev/python.wasm}"
if [ -f "$dest" ] && echo "$SHA256  $dest" | sha256sum -c --status; then
  exit 0
fi
mkdir -p "$(dirname "$dest")"
curl -fsSL --retry 3 -o "$dest.part" "$URL"
echo "$SHA256  $dest.part" | sha256sum -c --quiet
mv "$dest.part" "$dest"
echo "$dest"
