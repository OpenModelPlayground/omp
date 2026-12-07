"""API tests. Everything here talks to the local AWS Emulator only.

Real AWS credentials are removed from the environment before boto3 is used anywhere, and the
run stops if the endpoint is not a 127.0.0.1 address.
"""

import json
import os
import shutil
import ssl
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

from bootstrap_emulator import bootstrap, use_emulator

PORT = 9297
use_emulator(PORT)
if urllib.parse.urlparse(os.environ.get("AWS_ENDPOINT_URL", "")).hostname != "127.0.0.1":
    pytest.exit("AWS_ENDPOINT_URL must point at 127.0.0.1", returncode=2)
for _name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE"):
    assert _name not in os.environ

PASSWORD = "correct-horse-battery"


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


class Api:
    def __init__(self, conf, token=None):
        self.base = conf["api_url"]
        self.token = token
        self.ctx = ssl.create_default_context(cafile=conf["ca_bundle"])

    def call(self, method, path, body=None, headers=None, raw=None):
        h = {"Content-Type": "application/json"} | (headers or {})
        if self.token and "Authorization" not in h:
            h["Authorization"] = "Bearer " + self.token
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, context=self.ctx, timeout=60) as r:
                status, text, hdrs = r.status, r.read(), dict(r.headers)
        except urllib.error.HTTPError as err:
            status, text, hdrs = err.code, err.read(), dict(err.headers)
        try:
            out = json.loads(text) if text else None
        except ValueError:
            out = text
        return Resp(status, out, {k.lower(): v for k, v in hdrs.items()})

    def get(self, path, **kw):
        return self.call("GET", path, **kw)

    def post(self, path, body=None, **kw):
        return self.call("POST", path, body if body is not None else {}, **kw)

    def put(self, path, body, **kw):
        return self.call("PUT", path, body, **kw)

    def patch(self, path, body, **kw):
        return self.call("PATCH", path, body, **kw)

    def delete(self, path, **kw):
        return self.call("DELETE", path, **kw)


class Resp:
    def __init__(self, status, body, headers):
        self.status, self.body, self.headers = status, body, headers

    def __repr__(self):
        return f"<{self.status} {self.body!r:.300}>"

    def __getitem__(self, k):
        return self.body[k]


class User:
    def __init__(self, conf, email, token, uid):
        self.email, self.token, self.uid = email, token, uid
        self.api = Api(conf, token)


def sign_up(conf, name=None):
    import boto3

    idp = boto3.client("cognito-idp")
    email = f"t-{uuid.uuid4().hex[:10]}@example.com"
    attrs = [{"Name": "email", "Value": email}] + (
        [{"Name": "name", "Value": name}] if name else []
    )
    uid = idp.sign_up(
        ClientId=conf["user_pool_client_id"],
        Username=email,
        Password=PASSWORD,
        UserAttributes=attrs,
    )["UserSub"]
    idp.admin_confirm_sign_up(UserPoolId=conf["user_pool_id"], Username=email)
    token = idp.initiate_auth(
        ClientId=conf["user_pool_client_id"],
        AuthFlow="USER_PASSWORD_AUTH",
        AuthParameters={"USERNAME": email, "PASSWORD": PASSWORD},
    )["AuthenticationResult"]["AccessToken"]
    return User(conf, email, token, uid)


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


def run_parallel(fns):
    out = [None] * len(fns)

    def go(i, fn):
        out[i] = fn()

    ts = [threading.Thread(target=go, args=(i, fn)) for i, fn in enumerate(fns)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    return out
