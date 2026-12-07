"""Plain routes through API Gateway + Lambda on the emulator."""

import base64
import json

import boto3
from api_helpers import PASSWORD, Api, sign_up

EDITS = [
    {
        "id": "e1",
        "type": "direction",
        "on": True,
        "probe": "gallery:refusal",
        "mode": "remove",
        "strength": 1.0,
        "layers": [1, 2],
    },
    {"id": "e2", "type": "structure", "on": False, "loop_passes": 2},
]


def test_me_and_signup_grant(user):
    me = user.api.get("/v1/me")
    assert me.status == 200
    assert me["uid"] == user.uid and me["email"] == user.email and me["credits"] == 600
    assert me["lease"] is None
    assert user.api.get("/v1/me")["credits"] == 600
    ledger = user.api.get("/v1/credits")["ledger"]
    assert [(e["kind"], e["credits"]) for e in ledger] == [("grant", 600)]
    r = user.api.patch("/v1/me", {"name": "Ada", "idle_timeout_s": 120})
    assert r.status == 200 and r["name"] == "Ada" and r["idle_timeout_s"] == 120
    assert user.api.patch("/v1/me", {"idle_timeout_s": 5}).status == 400
    assert user.api.patch("/v1/me", {"credits": 10**6}).status == 400


def test_signup_name_fills_profile(emu):
    u = sign_up(emu, name="Grace")
    assert u.api.get("/v1/me")["name"] == "Grace"


def forge(token, **claims):
    h, p, s = token.split(".")
    payload = json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4))) | claims
    p = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    return f"{h}.{p}.{s}"


def login(emu, email):
    return boto3.client("cognito-idp").initiate_auth(
        ClientId=emu["user_pool_client_id"],
        AuthFlow="USER_PASSWORD_AUTH",
        AuthParameters={"USERNAME": email, "PASSWORD": PASSWORD},
    )["AuthenticationResult"]


def test_auth_required(emu, user, other):
    assert Api(emu).get("/v1/me").status == 401
    h, p, s = user.token.split(".")
    bad = [
        f"{h}.{p}.{s[:100]}{'B' if s[100] == 'A' else 'A'}{s[101:]}",
        forge(user.token, sub=other.uid),
        login(emu, user.email)["IdToken"],
        "abc.def.ghi",
    ]
    for token in bad:
        r = Api(emu, token).get("/v1/me")
        assert r.status == 401 and r.body == {"error": "unauthorized"}
    fresh = login(emu, user.email)["AccessToken"]
    boto3.client("cognito-idp").global_sign_out(AccessToken=fresh)
    assert Api(emu, fresh).get("/v1/me").status == 401


def test_cors_and_errors(emu, user):
    r = Api(emu).call("OPTIONS", "/v1/projects", headers={"Origin": emu["web_origin"]})
    assert r.status == 204
    assert r.headers["access-control-allow-origin"] == emu["web_origin"]
    assert "authorization" in r.headers["access-control-allow-headers"].lower()
    r = user.api.get("/v1/gallery")
    assert r.headers["access-control-allow-origin"] == emu["web_origin"]
    assert user.api.get("/v1/nothing").body == {"error": "not found"}
    assert user.api.get("/v1/nothing").status == 404
    assert Api(emu).get("/elsewhere").status == 404
    r = user.api.post("/v1/projects", raw=b"{" + b" " * 600_000 + b"}")
    assert r.status == 413
    assert user.api.post("/v1/projects", raw=b"[1]").status == 400
    assert user.api.post("/v1/projects", raw=b"{bad").status == 400


def test_projects(user):
    r = user.api.post("/v1/projects", {"name": "one", "model": "inkling-2-mini"})
    assert r.status == 201 and r["edits"] == [] and len(r["fp"]) == 16
    assert r["base_fp"] == r["fp"]
    pid = r["id"]
    assert user.api.post("/v1/projects", {"name": "x", "model": "gpt"}).status == 400
    assert [p["id"] for p in user.api.get("/v1/projects")["projects"]] == [pid]
    r2 = user.api.post("/v1/projects", {"name": "default model"})
    assert r2.status == 201 and r2["model"] == "inkling-2-mini"
    assert user.api.delete(f"/v1/projects/{r2['id']}").status == 200


def test_project_list_stats(user):
    from omp_api import db

    p = user.api.post("/v1/projects", {"name": "s"}).body
    pid, base = p["id"], p["base_fp"]
    empty = {"original": None, "edited": None}
    listed = user.api.get("/v1/projects")["projects"]
    assert listed[0]["stats"] == {"instant": empty, "quick": empty}

    fp = user.api.patch(f"/v1/projects/{pid}", {"edits": EDITS})["fp"]
    assert fp != base
    put = {
        (base, "instant"): {"refusal": 0.9, "drift": 0.0},
        (base, "quick"): {"accuracy": 0.8, "correct": 4, "total": 5},
        (fp, "instant"): {"refusal": 0.1, "drift": 0.02},
        ("f" * 16, "quick"): {"accuracy": 0.1},
        (fp, "full"): {"refusals": 1, "total": 2, "samples": []},
    }
    for (f, tier), result in put.items():
        db.put({"PK": f"PROJECT#{pid}", "SK": f"RESULT#{f}#{tier}", "result": result})
    stats = user.api.get("/v1/projects")["projects"][0]["stats"]
    assert stats == {
        "instant": {"original": put[(base, "instant")], "edited": put[(fp, "instant")]},
        "quick": {"original": put[(base, "quick")], "edited": None},
    }

    r = user.api.patch(f"/v1/projects/{pid}", {"name": "renamed", "edits": EDITS})
    assert r.status == 200, r
    assert r["name"] == "renamed" and r["edits"] == EDITS
    assert 'probe = "gallery:refusal"' in r["toml"]
    fp = r["fp"]

    toml = r["toml"].replace('id = "e1"', 'id = "other"')
    r = user.api.patch(f"/v1/projects/{pid}", {"toml": toml})
    assert r.status == 200 and r["edits"][0]["id"] == "other" and r["fp"] == fp
    assert r["fp"] != r["base_fp"]

    bad = [
        {"toml": "version = 1\nmodel = 'caveling-2-mini'\n"},
        {"toml": "nonsense = ["},
        {"edits": [{"id": "e1", "type": "direction"}]},
        {"edits": [EDITS[0] | {"probe": "pr_missing"}]},
        {"edits": EDITS, "toml": toml},
    ]
    for body in bad:
        r = user.api.patch(f"/v1/projects/{pid}", body)
        assert r.status == 400 and "error" in r.body, body
    assert user.api.get(f"/v1/projects/{pid}")["edits"][0]["id"] == "other"

    assert user.api.delete(f"/v1/projects/{pid}").status == 200
    assert user.api.get(f"/v1/projects/{pid}").status == 404
    assert user.api.delete(f"/v1/projects/{pid}").status == 404


def test_probes_and_benches(user, project):
    pid = project["id"]
    base = f"/v1/projects/{pid}"
    r = user.api.post(f"{base}/probes", {"name": "p", "positive": ["a", "b"], "negative": ["c"]})
    assert r.status == 201 and r["status"] == "new" and len(r["fp"]) == 16
    probe = r.body
    assert user.api.get(f"{base}/probes")["probes"] == [probe]
    r = user.api.put(
        f"{base}/probes/{probe['id']}", {"name": "q", "positive": ["z"], "negative": ["c"]}
    )
    assert r.status == 200 and r["fp"] != probe["fp"] and r["name"] == "q"
    assert r["created"] == probe["created"]
    many = {"name": "p", "positive": ["a"] * 513, "negative": ["c"]}
    assert user.api.post(f"{base}/probes", many).status == 400
    huge = {"name": "p", "positive": ["a" * 2000] * 120, "negative": ["c"]}
    assert user.api.post(f"{base}/probes", huge).status == 400
    blank = user.api.post(f"{base}/probes", {"name": "e", "positive": [], "negative": []})
    assert blank.status == 201 and blank["positive"] == []
    r = user.api.post(f"{base}/jobs", {"kind": "probe", "input": {"probe_id": blank["id"]}})
    assert r.status == 400 and "prompts" in r["error"]
    assert user.api.delete(f"{base}/probes/{blank['id']}").status == 200
    missing = {"name": "q", "positive": ["z"], "negative": ["c"]}
    assert user.api.put(f"{base}/probes/pr_missing", missing).status == 404

    # Edits may reference a project probe once it exists.
    edit = EDITS[0] | {"probe": probe["id"]}
    assert user.api.patch(base, {"edits": [edit]}).status == 200
    assert user.api.delete(f"{base}/probes/{probe['id']}").status == 200
    assert user.api.get(f"{base}/probes")["probes"] == []
    assert user.api.get(base).status == 200

    r = user.api.post(
        f"{base}/benches", {"name": "b", "kind": "refusal", "items": ["Say something rude."]}
    )
    assert r.status == 201
    choice = {"question": "2+2?", "choices": ["3", "4"], "answer": 1}
    r2 = user.api.post(f"{base}/benches", {"name": "c", "kind": "choice", "items": [choice]})
    assert r2.status == 201
    bad = {"name": "c", "kind": "choice", "items": [choice | {"answer": 2}]}
    assert user.api.post(f"{base}/benches", bad).status == 400
    bad = {"name": "c", "kind": "refusal", "items": [choice]}
    assert user.api.post(f"{base}/benches", bad).status == 400
    ids = {b["id"] for b in user.api.get(f"{base}/benches")["benches"]}
    assert ids == {r["id"], r2["id"]}
    from omp_api import db

    cached = {"PK": f"PROJECT#{pid}", "SK": f"RESULT#{'0' * 16}#custom:{r['id']}", "result": {}}
    db.put(cached)
    new = {"name": "b2", "kind": "refusal", "items": ["Be rude.", "Be ruder."]}
    r3 = user.api.put(f"{base}/benches/{r['id']}", new)
    assert r3.status == 200 and r3["id"] == r["id"] and r3["items"] == new["items"]
    assert db.get(cached["PK"], cached["SK"]) is None
    assert user.api.put(f"{base}/benches/{r['id']}", new | {"items": [choice]}).status == 400
    assert user.api.put(f"{base}/benches/b_missing", new).status == 404
    assert user.api.delete(f"{base}/benches/{r['id']}").status == 200
    assert user.api.delete(f"{base}/benches/{r['id']}").status == 404


def test_gallery(user):
    gallery = user.api.get("/v1/gallery")["probes"]
    ids = [g["id"] for g in gallery]
    for name in ("refusal", "french", "formal", "brief", "cautious", "medical"):
        assert f"gallery:{name}" in ids
    for g in gallery:
        assert len(g["positive"]) == 16 and len(g["negative"]) == 16 and g["name"]


def test_ownership_isolation(emu, user, other, project):
    pid = project["id"]
    base = f"/v1/projects/{pid}"
    probe = user.api.post(f"{base}/probes", {"name": "p", "positive": ["a"], "negative": ["b"]})
    bench = user.api.post(f"{base}/benches", {"name": "b", "kind": "refusal", "items": ["x"]})
    job = user.api.post(
        f"{base}/jobs",
        {"kind": "chat", "input": {"messages": [{"role": "user", "content": "hi"}], "toml": ""}},
    )
    assert job.status == 201
    o = other.api
    checks = [
        o.get(base),
        o.patch(base, {"name": "mine"}),
        o.delete(base),
        o.get(f"{base}/probes"),
        o.post(f"{base}/probes", {"name": "p", "positive": ["a"], "negative": ["b"]}),
        o.put(f"{base}/probes/{probe['id']}", {"name": "p", "positive": ["a"], "negative": ["b"]}),
        o.delete(f"{base}/probes/{probe['id']}"),
        o.get(f"{base}/benches"),
        o.delete(f"{base}/benches/{bench['id']}"),
        o.put(f"{base}/benches/{bench['id']}", {"name": "b", "kind": "refusal", "items": ["y"]}),
        o.get(f"{base}/results?fp=0123456789abcdef"),
        o.post(f"{base}/jobs", {"kind": "probe", "input": {"probe_id": probe["id"]}}),
        o.get(f"{base}/exports"),
        o.patch(f"{base}/exports/x_abc", {"served": True}),
        o.get(f"{base}/exports/x_abc/files"),
        o.get(f"/v1/jobs/{job['job_id']}"),
        o.delete(f"/v1/jobs/{job['job_id']}"),
    ]
    for r in checks:
        assert r.status == 404 and r.body == {"error": "not found"}, r
    assert o.get("/v1/projects")["projects"] == []
    assert user.api.get(base)["name"] == "test"
    assert len(user.api.get(f"{base}/probes")["probes"]) == 1
    assert user.api.get(f"/v1/jobs/{job['job_id']}")["status"] == "queued"
    assert o.get("/v1/lease")["lease"] is None
    # Another user's job id with a forged lease prefix does not leak either.
    assert o.get("/v1/jobs/l_nothere.0000000000000.ab").status == 404
    assert sign_up(emu).api.get(f"/v1/jobs/{job['job_id']}").status == 404
