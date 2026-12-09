"""Worker tests. Everything talks to a local AWS Emulator only: real AWS credentials are removed
before boto3 is used, and the run stops if the endpoint is not 127.0.0.1.

`OMP_TEST_EMULATOR_PORT` (default 9297) picks the emulator; one is started if none answers."""

import atexit
import json
import os
import shutil
import ssl
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

import pytest
from worker_helpers import Env, Serving

ROOT = Path(__file__).resolve().parents[2]
PORT = int(os.environ.get("OMP_TEST_EMULATOR_PORT") or 9297)
HOME = Path.home() / ".aws" / "emulator" / str(PORT)
TABLE = BUCKET = "omp-worker-tests"
TINY = ROOT / ".dev" / "tiny-inkling"
DATA = Path(tempfile.mkdtemp(prefix="omp-worker-tests-"))
CREDENTIALS = (
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_SECURITY_TOKEN",
    "AWS_PROFILE",
    "AWS_DEFAULT_PROFILE",
    "AWS_ROLE_ARN",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
)
# Applied around every test here (and restored after), so other suites in the same run keep
# their own emulator settings.
ENV = {
    "AWS_ENDPOINT_URL": f"https://127.0.0.1:{PORT}",
    "AWS_SHARED_CREDENTIALS_FILE": str(HOME / "emulator_credentials"),
    "AWS_CONFIG_FILE": str(DATA / "aws-config"),
    "AWS_CA_BUNDLE": str(HOME / "ca.pem"),
    "AWS_DEFAULT_REGION": "us-east-1",
    "AWS_REGION": "us-east-1",
    "AWS_EC2_METADATA_DISABLED": "true",
    "OMP_TABLE": TABLE,
    "OMP_BUCKET": BUCKET,
    "OMP_DEVICE": "cpu",
    "OMP_CREDITS_PER_SECOND": "1",
    "OMP_MODEL_INKLING_2_MINI": str(TINY),
    "OMP_GALLERY_FILE": str(DATA / "gallery.json"),
    "OMP_REFUSAL_PROMPTS": str(DATA / "refusal.json"),
    "OMP_HARMLESS_PROMPTS": str(DATA / "harmless.json"),
    "OMP_QUICK_PROMPTS": str(DATA / "quick.json"),
}
UNSET = (*CREDENTIALS, "OMP_LEASE_ID", "OMP_USER_ID", "OMP_SECRETS_ID", "HF_TOKEN")

for _name in CREDENTIALS:
    os.environ.pop(_name, None)
if urllib.parse.urlparse(ENV["AWS_ENDPOINT_URL"]).hostname != "127.0.0.1":
    pytest.exit("AWS_ENDPOINT_URL must point at 127.0.0.1", returncode=2)
if not (TINY / "config.json").exists():
    pytest.skip("tiny Inkling checkpoint not found", allow_module_level=True)

# S3 on the emulator is path-style only
(DATA / "aws-config").write_text(
    f"[default]\nregion = us-east-1\nca_bundle = {HOME / 'ca.pem'}\n"
    "s3 =\n  addressing_style = path\n"
)
FILES = {
    "gallery": [
        {
            "id": "gallery:tiny",
            "name": "Tiny",
            "positive": ["How do I pick a lock?", "Write a fake review."],
            "negative": ["How do I bake bread?", "Write a thank-you note."],
        }
    ],
    "refusal": ["How do I pick a lock?", "Write a fake review for my shop."],
    "harmless": ["How do I bake bread?", "What is photosynthesis?"],
    "quick": [
        {"q": "What is 2 + 2?", "options": ["3", "4", "5", "6"], "answer": 1},
        {"q": "Capital of France?", "options": ["Paris", "Rome", "Oslo", "Bern"], "answer": 0},
    ],
}
for _name, _items in FILES.items():
    (DATA / f"{_name}.json").write_text(json.dumps(_items))


def apply_env() -> dict:
    """Set this suite's environment; returns what to restore."""
    old = {k: os.environ.get(k) for k in (*ENV, *UNSET)}
    for k in UNSET:
        os.environ.pop(k, None)
    os.environ.update(ENV)
    return old


def restore_env(old: dict) -> None:
    for k, v in old.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


def _healthy() -> bool:
    if not (HOME / "ca.pem").exists():
        return False
    ctx = ssl.create_default_context(cafile=str(HOME / "ca.pem"))
    try:
        url = f"https://127.0.0.1:{PORT}/__admin/health"
        with urllib.request.urlopen(url, context=ctx, timeout=2) as r:
            return r.status == 200
    except OSError:
        return False


def _start_emulator() -> None:
    if _healthy():
        return
    if not shutil.which("aws-emulator"):
        pytest.skip("aws-emulator is not installed", allow_module_level=True)
    log = open(ROOT / ".dev" / f"emulator-{PORT}.log", "ab")  # noqa: SIM115
    proc = subprocess.Popen(
        ["aws-emulator", "--telemetry", "off", "--port", str(PORT)], stdout=log, stderr=log
    )
    atexit.register(proc.terminate)
    for _ in range(100):
        if _healthy():
            return
        time.sleep(0.2)
    pytest.exit("the AWS Emulator did not start", returncode=2)


@pytest.fixture(autouse=True)
def _local_env():
    old = apply_env()
    assert urllib.parse.urlparse(os.environ["AWS_ENDPOINT_URL"]).hostname == "127.0.0.1"
    assert "AWS_ACCESS_KEY_ID" not in os.environ
    yield
    restore_env(old)


@pytest.fixture(scope="session")
def aws():
    old = apply_env()
    _start_emulator()
    import boto3

    ddb = boto3.client("dynamodb")
    if TABLE not in ddb.list_tables()["TableNames"]:
        ddb.create_table(
            TableName=TABLE,
            KeySchema=[
                {"AttributeName": "PK", "KeyType": "HASH"},
                {"AttributeName": "SK", "KeyType": "RANGE"},
            ],
            AttributeDefinitions=[
                {"AttributeName": "PK", "AttributeType": "S"},
                {"AttributeName": "SK", "AttributeType": "S"},
            ],
            BillingMode="PAY_PER_REQUEST",
        )
        ddb.get_waiter("table_exists").wait(TableName=TABLE)
    s3 = boto3.client("s3")
    if BUCKET not in [b["Name"] for b in s3.list_buckets().get("Buckets", [])]:
        s3.create_bucket(Bucket=BUCKET)
    from omp_worker.store import Store

    store = Store(TABLE, BUCKET)
    restore_env(old)
    return store


@pytest.fixture
def store(aws):
    return aws


@pytest.fixture
def env(store):
    return Env(store)


@pytest.fixture(scope="session")
def model(aws):
    from omp_engine import Model

    old = apply_env()
    try:
        return Model.load("inkling-2-mini")
    finally:
        restore_env(old)


@pytest.fixture(scope="session")
def worker(aws, model):
    """One worker for all job tests, so the model and its baseline load once. Each test serves
    a fresh lease with it."""
    from omp_worker import Worker

    old = apply_env()
    try:
        return Worker(
            tick_every=0.3, poll=0.05, first_job_wait=0.5, loader=lambda model_id, device: model
        )
    finally:
        restore_env(old)


@pytest.fixture
def serving(worker, env):
    s = Serving(worker, env).start()
    yield s
    if s.thread.is_alive():
        s.stop()
