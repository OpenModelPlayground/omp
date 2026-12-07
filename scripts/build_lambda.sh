#!/usr/bin/env bash
# Build build/api.zip with omp_api and omp_stack at the zip root (boto3 comes from the runtime).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
rm -f build/api.zip
python3 - <<'EOF'
import os
import zipfile

with zipfile.ZipFile("build/api.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for root in ("api/omp_api", "shared/omp_stack"):
        base = os.path.dirname(root)
        for folder, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if d != "__pycache__"]
            for name in sorted(files):
                if name.endswith((".py", ".json")):
                    path = os.path.join(folder, name)
                    info = zipfile.ZipInfo(os.path.relpath(path, base), (2020, 1, 1, 0, 0, 0))
                    info.compress_type = zipfile.ZIP_DEFLATED
                    info.external_attr = 0o644 << 16
                    with open(path, "rb") as f:
                        z.writestr(info, f.read())
EOF
echo "build/api.zip"
