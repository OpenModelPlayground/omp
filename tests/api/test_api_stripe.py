"""Stripe Checkout against the fake Stripe on the emulator, and the signed webhook."""

import hashlib
import hmac
import json
import time
import uuid

import boto3
from api_helpers import Api

WEBHOOK_SECRET = "whsec_test_fake"


def signed(body, secret=WEBHOOK_SECRET, t=None):
    t = t or int(time.time())
    sig = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return {"Stripe-Signature": f"t={t},v1={sig}"}


def event(uid, credits, paid=True):
    return {
        "id": "evt_" + uuid.uuid4().hex,
        "type": "checkout.session.completed",
        "data": {
            "object": {
                "id": "cs_test_" + uuid.uuid4().hex[:8],
                "payment_status": "paid" if paid else "unpaid",
                "metadata": {"uid": uid, "credits": str(credits)},
            }
        },
    }


def test_checkout_calls_stripe(emu, user):
    r = user.api.post("/v1/credits/checkout", {"pack": "small"})
    assert r.status == 200, r
    assert r["url"].startswith("https://checkout.stripe.test/c/pay/cs_test_")
    session_id = r["url"].rsplit("/", 1)[1]
    obj = boto3.client("s3").get_object(
        Bucket=emu["stripe_bucket"], Key=f"sessions/{session_id}.json"
    )
    form = json.loads(obj["Body"].read())
    assert form["mode"] == "payment"
    assert form["metadata[uid]"] == user.uid
    assert form["metadata[credits]"] == "3600"
    assert form["line_items[0][price_data][unit_amount]"] == "500"
    assert form["line_items[0][price_data][currency]"] == "usd"
    assert form["success_url"].startswith(emu["web_origin"] + "/settings.html")
    assert form["cancel_url"].startswith(emu["web_origin"] + "/settings.html")
    assert user.api.post("/v1/credits/checkout", {"pack": "huge"}).status == 400
    packs = user.api.get("/v1/credits")["packs"]
    assert [p["id"] for p in packs] == ["small", "medium", "large"]


def test_webhook_credits_once(emu, user):
    hook = Api(emu)
    body = json.dumps(event(user.uid, 3600)).encode()
    r = hook.post("/stripe/webhook", raw=body, headers=signed(body))
    assert r.status == 200 and r.body == {"received": True}
    assert user.api.get("/v1/me")["credits"] == 600 + 3600
    ledger = user.api.get("/v1/credits")["ledger"]
    assert [(e["kind"], e["credits"]) for e in ledger] == [("purchase", 3600), ("grant", 600)]

    # Stripe retries deliver the same event again.
    r = hook.post("/stripe/webhook", raw=body, headers=signed(body))
    assert r.status == 200 and r["duplicate"] is True
    assert user.api.get("/v1/me")["credits"] == 4200

    fresh = json.dumps(event(user.uid, 100)).encode()
    bad = [
        signed(fresh, secret="whsec_wrong"),
        signed(fresh, t=int(time.time()) - 600),
        {"Stripe-Signature": "t=1,v1=00"},
        {},
    ]
    for headers in bad:
        r = hook.post("/stripe/webhook", raw=fresh, headers=headers)
        assert r.status == 400 and r.body == {"error": "bad signature"}
    tampered = fresh.replace(b'"100"', b'"999999"')
    assert hook.post("/stripe/webhook", raw=tampered, headers=signed(fresh)).status == 400
    assert user.api.get("/v1/me")["credits"] == 4200


def test_webhook_binary_body_and_unpaid(emu, user):
    hook = Api(emu)
    # A non-text content type makes API Gateway base64-encode the body.
    body = json.dumps(event(user.uid, 50)).encode()
    headers = signed(body) | {"Content-Type": "application/octet-stream"}
    assert hook.post("/stripe/webhook", raw=body, headers=headers).status == 200
    assert user.api.get("/v1/me")["credits"] == 650
    unpaid = json.dumps(event(user.uid, 50, paid=False)).encode()
    assert hook.post("/stripe/webhook", raw=unpaid, headers=signed(unpaid)).status == 200
    other_type = json.dumps({"id": "evt_x", "type": "invoice.paid"}).encode()
    assert hook.post("/stripe/webhook", raw=other_type, headers=signed(other_type)).status == 200
    assert user.api.get("/v1/me")["credits"] == 650
