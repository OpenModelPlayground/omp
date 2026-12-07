"""API tests. Everything here talks to the local AWS Emulator only.

Real AWS credentials are removed from the environment before boto3 is used anywhere, and the
run stops if the endpoint is not a 127.0.0.1 address.
"""

import os
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

from api_helpers import Api, sign_up
from bootstrap_emulator import bootstrap, use_emulator

PORT = int(os.environ.get("OMP_TEST_EMULATOR_PORT") or 9297)
use_emulator(PORT)
if urllib.parse.urlparse(os.environ.get("AWS_ENDPOINT_URL", "")).hostname != "127.0.0.1":
    pytest.exit("AWS_ENDPOINT_URL must point at 127.0.0.1", returncode=2)
for _name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE"):
    assert _name not in os.environ


@pytest.fixture(autouse=True)
def _still_local():
    assert urllib.parse.urlparse(os.environ["AWS_ENDPOINT_URL"]).hostname == "127.0.0.1"
    assert "AWS_ACCESS_KEY_ID" not in os.environ


@pytest.fixture(scope="session")
def emu():
    if not shutil.which("aws-emulator"):
        pytest.skip("aws-emulator is not installed")
    conf = bootstrap(PORT)
    os.environ["OMP_TABLE"] = conf["table"]
    os.environ["OMP_BUCKET"] = conf["bucket"]
    os.environ["OMP_USER_POOL_ID"] = conf["user_pool_id"]
    end_all_leases()
    from omp_api import db

    db.put({"PK": "LEASES", "SK": "COUNT", "active": 0})
    return conf


def end_all_leases():
    from omp_api import db, leases

    for lease in db.scan("SK = :sk", values={":sk": "LEASE"}):
        if lease.get("status") in leases.LIVE:
            leases.end(lease["PK"].removeprefix("USER#"), lease["lease_id"], "test cleanup")


@pytest.fixture
def workers(emu):
    """Start fake workers in threads; they are stopped and all leases ended after the test."""
    from fake_worker import FakeWorker

    started = []

    def start(uid, **kw):
        w = FakeWorker(uid=uid, **kw)
        w.start()
        started.append(w)
        return w

    yield start
    for w in started:
        w.halt.set()
    for w in started:
        w.join(10)
    end_all_leases()


@pytest.fixture(autouse=True)
def _clean_pool(request):
    yield
    if "emu" in request.fixturenames:
        end_all_leases()


@pytest.fixture
def user(emu):
    u = sign_up(emu)
    assert u.api.get("/v1/me").status == 200
    return u


@pytest.fixture
def other(emu):
    u = sign_up(emu)
    assert u.api.get("/v1/me").status == 200
    return u


@pytest.fixture
def anon(emu):
    return Api(emu)


@pytest.fixture
def project(user):
    r = user.api.post("/v1/projects", {"name": "test", "model": "inkling-2-mini"})
    assert r.status == 201, r
    return r.body
