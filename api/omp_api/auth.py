"""Who is calling: a Cognito access token (checked with Cognito GetUser), or an API key."""

import base64
import hashlib
import hmac
import json
import re
import secrets
import time

from botocore.exceptions import ClientError

from . import db
from .leases import ledger_put
from .util import ApiError, client, env, env_int, new_id, now

UNAUTHORIZED = ApiError(401, "unauthorized", {"WWW-Authenticate": "Bearer"})
KEY_RE = re.compile(r"^omp_([A-Za-z0-9-]{1,64})\.(k_[a-z0-9]{1,20})\.([A-Za-z0-9_-]{20,100})$")
CACHE_S = 300
_tokens = {}


def bearer(headers):
    auth = headers.get("authorization") or ""
    return auth[7:].strip() if auth[:7].lower() == "bearer " else ""


def _claims(token):
    """Unverified JWT payload, used only to reject foreign tokens before asking Cognito."""
    try:
        part = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except (IndexError, ValueError):
        raise UNAUTHORIZED from None
    if not isinstance(claims, dict):
        raise UNAUTHORIZED
    return claims


def from_token(headers):
    """The user behind a Cognito access token. Cognito GetUser checks signature, expiry and
    revocation; results are cached per warm container for a few minutes."""
    token = bearer(headers)
    if not token or len(token) > 8192:
        raise UNAUTHORIZED
    digest = hashlib.sha256(token.encode()).hexdigest()
    hit = _tokens.get(digest)
    if hit and hit[0] > time.time():
        return hit[1]
    c = _claims(token)
    ok = c.get("token_use") == "access" and c.get("client_id") == env("OMP_USER_POOL_CLIENT_ID")
    ok = ok and str(c.get("iss", "")).endswith("/" + env("OMP_USER_POOL_ID", "-"))
    if not ok or not isinstance(c.get("exp"), int) or c["exp"] <= time.time():
        raise UNAUTHORIZED
    try:
        r = client("cognito-idp").get_user(AccessToken=token)
    except ClientError as err:
        code = err.response.get("Error", {}).get("Code")
        if code in ("NotAuthorizedException", "UserNotFoundException", "InvalidParameterException"):
            raise UNAUTHORIZED from None
        raise
    attrs = {a["Name"]: a["Value"] for a in r.get("UserAttributes", [])}
    if not attrs.get("sub") or attrs["sub"] != c.get("sub"):
        raise UNAUTHORIZED
    user = {"uid": attrs["sub"], "username": r["Username"], "email": attrs.get("email", "")}
    user["name"] = attrs.get("name", "")
    if len(_tokens) > 2000:
        _tokens.clear()
    _tokens[digest] = (min(time.time() + CACHE_S, c["exp"]), user)
    return user


def forget(user):
    for k, (_, u) in list(_tokens.items()):
        if u["uid"] == user["uid"]:
            _tokens.pop(k, None)


def _hash(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


def create_key(uid, name):
    if len(db.query(f"USER#{uid}", "KEY#")) >= 20:
        raise ApiError(400, "too many keys")
    kid = new_id("k_")
    secret = secrets.token_urlsafe(32)
    t = now()
    db.put(
        {"PK": f"USER#{uid}", "SK": f"KEY#{kid}", "name": name, "hash": _hash(secret)}
        | {"created": t}
    )
    return {"kid": kid, "name": name, "created": t, "key": f"omp_{uid}.{kid}.{secret}"}


def from_api_key(headers):
    m = KEY_RE.match(bearer(headers))
    if not m:
        raise UNAUTHORIZED
    uid, kid, secret = m.groups()
    item = db.get(f"USER#{uid}", f"KEY#{kid}")
    if not item or not hmac.compare_digest(item.get("hash", ""), _hash(secret)):
        raise UNAUTHORIZED
    return {"uid": uid, "username": uid}


def profile(user):
    """The caller's profile; created with the signup grant on first use."""
    uid = user["uid"]
    found = db.get(f"USER#{uid}", "PROFILE")
    if found:
        return found
    grant = env_int("OMP_SIGNUP_CREDITS", 600)
    item = {"PK": f"USER#{uid}", "SK": "PROFILE", "name": user.get("name", "")}
    item |= {"email": user.get("email", "")}
    item |= {"credits": grant, "idle_timeout_s": 300, "created": now()}
    db.transact(
        [db.tx_put(item, "attribute_not_exists(PK)"), ledger_put(uid, "grant", grant, "signup")]
    )
    return db.get(f"USER#{uid}", "PROFILE")
