#!/usr/bin/env bash
# Lint, unit and service tests, mocked browser checks, then the live suite; stops at the first failure.
# All AWS calls go to the local AWS Emulator; real credentials are dropped here and by each suite.
set -euo pipefail
cd "$(dirname "$0")/.."
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_SECURITY_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE
# One emulator for the API and worker suites in one pytest session.
export OMP_TEST_EMULATOR_PORT="${OMP_TEST_EMULATOR_PORT:-9297}"
.venv/bin/ruff check .
.venv/bin/ruff format --check --exclude .claude .
.venv/bin/python -m pytest tests -q
node tests/e2e/run.mjs
node tests/e2e/live.mjs "$@"
