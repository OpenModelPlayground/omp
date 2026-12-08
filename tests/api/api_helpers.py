"""Helpers for the API tests: an HTTP client for the emulated API and Cognito sign-up."""

import json
import ssl
import threading
import urllib.error
import urllib.request
import uuid

PASSWORD = "correct-horse-battery"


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
