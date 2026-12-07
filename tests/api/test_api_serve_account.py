"""Served exports and account deletion."""

import boto3
import pytest
from api_helpers import PASSWORD, Api
from botocore.exceptions import ClientError
from omp_api import db
from test_api_jobs import CHAT, start, wait_job

STACK = """version = 1
model = "inkling-2-mini"

[[edit]]
id = "e1"
type = "direction"
probe = "gallery:french"
mode = "strengthen"
strength = 0.5
layers = [1, 2]
"""


def make_export(api, pid):
    r = start(api, pid, "export", {"stack": STACK, "name": "french"})
    assert r.status == 201
    return wait_job(api, r["job_id"])["result"]["export_id"]


def test_serve(emu, user, other, project, workers):
    api, pid = user.api, project["id"]
    start(api, pid, "chat", CHAT)
    worker = workers(user.uid)
    xid = make_export(api, pid)
    key = api.post("/v1/keys", {"name": "serve"})["key"]
    other_key = other.api.post("/v1/keys", {"name": "x"})["key"]
    anon = Api(emu)
    path = f"/serve/{pid}/{xid}/chat/completions"
    body = {"model": "french", "messages": [{"role": "user", "content": "bonjour"}]}

    def serve(k, p=path, b=body):
        return anon.post(p, b, headers={"Authorization": f"Bearer {k}"})

    assert serve(key).status == 404  # not served yet
    api.patch(f"/v1/projects/{pid}/exports/{xid}", {"served": True})
    r = serve(key)
    assert r.status == 200, r
    assert r["object"] == "chat.completion" and r["model"] == "french"
    assert r["choices"][0]["message"] == {"role": "assistant", "content": "echo: bonjour"}
    assert serve(other_key).status == 404
    assert serve(user.token).status == 401
    assert serve(key, f"/serve/{pid}/x_nothere/chat/completions").status == 404
    assert serve(key, b=body | {"stream": True}).status == 400
    assert serve(key, b={"messages": []}).status == 400

    # The worker stops; the next call starts a GPU and asks the client to come back.
    api.delete("/v1/lease")
    worker.join(10)
    assert api.get("/v1/lease")["lease"]["status"] == "ended"
    r = serve(key)
    assert r.status == 503 and r.headers["retry-after"] == "30"
    assert api.get("/v1/lease")["lease"]["status"] == "starting"


def test_delete_account(emu, user, project, workers):
    api, pid = user.api, project["id"]
    api.post(f"/v1/projects/{pid}/probes", {"name": "p", "positive": ["a"], "negative": ["b"]})
    key = api.post("/v1/keys", {"name": "k"})["key"]
    start(api, pid, "chat", CHAT)
    workers(user.uid)
    xid = make_export(api, pid)
    s3 = boto3.client("s3")
    prefix = f"users/{user.uid}/"
    assert s3.list_objects_v2(Bucket=emu["bucket"], Prefix=prefix)["KeyCount"] > 0

    r = api.delete("/v1/me")
    assert r.status == 200 and r.body == {"deleted": True}
    assert db.query(f"USER#{user.uid}") == []
    assert db.query(f"PROJECT#{pid}") == []
    assert s3.list_objects_v2(Bucket=emu["bucket"], Prefix=prefix).get("KeyCount", 0) == 0
    assert (db.get("LEASES", "COUNT") or {}).get("active") == 0
    assert api.get("/v1/me").status == 401
    mcp = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    assert Api(emu).post("/mcp", mcp, headers={"Authorization": f"Bearer {key}"}).status == 401
    assert Api(emu).post(f"/serve/{pid}/{xid}/chat/completions", CHAT).status == 401
    with pytest.raises(ClientError):
        boto3.client("cognito-idp").initiate_auth(
            ClientId=emu["user_pool_client_id"],
            AuthFlow="USER_PASSWORD_AUTH",
            AuthParameters={"USERNAME": user.email, "PASSWORD": PASSWORD},
        )
