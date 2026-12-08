# GPU worker. Build from the repository root:
#   docker build -f worker/Dockerfile -t omp-worker .
FROM nvidia/cuda:13.2.1-runtime-ubuntu24.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_NO_CACHE=1 \
    VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3.12 python3.12-venv git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv

WORKDIR /app
COPY pyproject.toml ./

# torch first, from the CUDA 13.2 wheel index; the rest from PyPI.
RUN uv venv --python /usr/bin/python3.12 $VIRTUAL_ENV \
    && uv pip install --index-url https://download.pytorch.org/whl/cu132 "torch>=2.15" \
    && uv pip install -r pyproject.toml --extra engine --extra worker

# CPython for WASI, run under wasmtime by the agent's `code` tool (engine/omp_engine/sandbox/SOURCES.md).
ADD --chmod=644 --checksum=sha256:e5dc5a398b07b54ea8fdb503bf68fb583d533f10ec3f930963e02b9505f7a763 \
    https://github.com/vmware-labs/webassembly-language-runtimes/releases/download/python%2F3.12.0%2B20231211-040d5a6/python-3.12.0.wasm \
    /opt/python.wasm

COPY shared/ shared/
COPY engine/ engine/
COPY worker/ worker/
COPY api/omp_api/gallery.json gallery.json

ENV PYTHONPATH=/app/shared:/app/engine:/app/worker \
    HF_HOME=/home/omp/.cache/huggingface \
    OMP_GALLERY_FILE=/app/gallery.json \
    OMP_PYTHON_WASM=/opt/python.wasm \
    OMP_DEVICE=cuda

RUN useradd --create-home --uid 10001 omp
USER omp

CMD ["python", "-m", "omp_worker"]
