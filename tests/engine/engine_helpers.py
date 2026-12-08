"""Constants shared by the engine tests (not in conftest.py: other suites have one too)."""

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
os.environ.setdefault("OMP_MODEL_INKLING_2_MINI", str(ROOT / ".dev" / "tiny-inkling"))
TINY = Path(os.environ["OMP_MODEL_INKLING_2_MINI"])

# Tensors of the second model that differ from the first (on-disk names).
PERTURBED_ATTN = [2, 8]
PERTURBED_EXPERTS = 3
