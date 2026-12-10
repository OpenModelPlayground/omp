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
    assert form["line_items[0][price_data][unit_amount]"] == "42069"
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


def deliver(emu, ev):
    body = json.dumps(ev).encode()
    r = Api(emu).post("/stripe/webhook", raw=body, headers=signed(body))
    assert r.status == 200, r
    return r.body


def sub_started(uid, sub_id, customer):
    obj = {"id": "cs_test_" + uuid.uuid4().hex[:8], "mode": "subscription"}
    obj |= {"payment_status": "paid", "subscription": sub_id, "customer": customer}
    obj["metadata"] = {"uid": uid, "plan": "monthly"}
    return {
        "id": "evt_" + uuid.uuid4().hex,
        "type": "checkout.session.completed",
        "data": {"object": obj},
    }


def invoice_paid(uid, sub_id, customer, period_end):
    details = {"subscription": sub_id, "metadata": {"uid": uid, "plan": "monthly"}}
    obj = {"id": "in_" + uuid.uuid4().hex[:8], "customer": customer}
    obj |= {"parent": {"type": "subscription_details", "subscription_details": details}}
    obj["lines"] = {"data": [{"period": {"start": period_end - 30 * 86400, "end": period_end}}]}
    return {"id": "evt_" + uuid.uuid4().hex, "type": "invoice.paid", "data": {"object": obj}}


def sub_changed(kind, uid, sub_id, status="active", canceling=False, period_end=None):
    obj = {"id": sub_id, "object": "subscription", "status": status}
    obj |= {"cancel_at_period_end": canceling, "metadata": {"uid": uid, "plan": "monthly"}}
    obj["items"] = {"data": [{"current_period_end": period_end}]}
    return {"id": "evt_" + uuid.uuid4().hex, "type": kind, "data": {"object": obj}}


def stored_form(emu, url, folder):
    key = f"{folder}/{url.rsplit('/', 1)[1]}.json"
    obj = boto3.client("s3").get_object(Bucket=emu["stripe_bucket"], Key=key)
    return json.loads(obj["Body"].read())


def test_plan_checkout_and_validation(emu, user):
    credits = user.api.get("/v1/credits").body
    assert credits["plans"] == [
        {"id": "monthly", "name": "Monthly", "credits": 18000, "price_cents": 6742069}
        | {"interval": "month"}
    ]
    assert credits["subscription"] is None
    assert (credits["device"], credits["credits_per_second"]) == ("cpu", 1)
    assert credits["rates"] == [
        {"device": "cpu", "credits_per_second": 2}
        | {"cents_per_hour_min": 84138, "cents_per_hour_max": 2696828},
        {"device": "gpu", "credits_per_second": 3}
        | {"cents_per_hour_min": 126207, "cents_per_hour_max": 4045241},
    ]
    r = user.api.post("/v1/credits/checkout", {"plan": "monthly"})
    assert r.status == 200, r
    form = stored_form(emu, r["url"], "sessions")
    assert form["mode"] == "subscription"
    assert form["line_items[0][price_data][unit_amount]"] == "6742069"
    assert form["line_items[0][price_data][recurring][interval]"] == "month"
    assert form["subscription_data[metadata][uid]"] == user.uid
    assert form["subscription_data[metadata][plan]"] == "monthly"
    assert "customer" not in form
    for body in ({}, {"pack": "small", "plan": "monthly"}, {"plan": "yearly"}):
        assert user.api.post("/v1/credits/checkout", body).status == 400
    assert user.api.post("/v1/credits/portal").status == 404


def test_subscription_lifecycle(emu, user):
    api, uid = user.api, user.uid
    sub_id, cus = "sub_" + uuid.uuid4().hex[:10], "cus_" + uuid.uuid4().hex[:10]
    deliver(emu, sub_started(uid, sub_id, cus))
    sub = {"plan": "monthly", "status": "active", "renews": None}
    assert api.get("/v1/credits")["subscription"] == sub
    r = api.post("/v1/credits/checkout", {"plan": "monthly"})
    assert r.status == 409 and r.body == {"error": "already subscribed"}
    assert api.post("/v1/credits/checkout", {"pack": "small"}).status == 200

    # The first invoice grants the plan's credits once, however often it is delivered.
    end = int(time.time()) + 30 * 86400
    first = invoice_paid(uid, sub_id, cus, end)
    assert deliver(emu, first) == {"received": True}
    assert deliver(emu, first) == {"received": True, "duplicate": True}
    credits = api.get("/v1/credits").body
    assert credits["credits"] == 600 + 18000
    assert credits["subscription"] == sub | {"renews": end}
    assert credits["ledger"][0] == {
        "kind": "subscription",
        "credits": 18000,
        "ref": first["data"]["object"]["id"],
        "created": credits["ledger"][0]["created"],
    }

    # A renewal grants again.
    later = end + 30 * 86400
    deliver(emu, invoice_paid(uid, sub_id, cus, later))
    deliver(emu, sub_changed("customer.subscription.updated", uid, sub_id, period_end=later))
    credits = api.get("/v1/credits").body
    assert credits["credits"] == 600 + 2 * 18000
    assert [e["kind"] for e in credits["ledger"]] == ["subscription", "subscription", "grant"]
    assert credits["subscription"] == sub | {"renews": later}

    deliver(emu, sub_changed("customer.subscription.updated", uid, sub_id, "past_due"))
    assert api.get("/v1/credits")["subscription"]["status"] == "past_due"

    r = api.post("/v1/credits/portal")
    assert r.status == 200 and r["url"].startswith("https://billing.stripe.test/p/session/")
    form = stored_form(emu, r["url"], "portal")
    assert form["customer"] == cus
    assert form["return_url"] == emu["web_origin"] + "/settings.html"

    ev = sub_changed("customer.subscription.updated", uid, sub_id, canceling=True, period_end=later)
    deliver(emu, ev)
    assert api.get("/v1/credits")["subscription"] == sub | {"status": "canceling", "renews": later}
    # An event for another subscription does not touch this one.
    deliver(emu, sub_changed("customer.subscription.deleted", uid, "sub_other", "canceled"))
    assert api.get("/v1/credits")["subscription"]["status"] == "canceling"
    deliver(emu, sub_changed("customer.subscription.deleted", uid, sub_id, "canceled"))
    assert api.get("/v1/credits")["subscription"] is None
    assert api.get("/v1/me")["credits"] == 600 + 2 * 18000

    # Subscribing again reuses the Stripe customer.
    r = api.post("/v1/credits/checkout", {"plan": "monthly"})
    assert r.status == 200 and stored_form(emu, r["url"], "sessions")["customer"] == cus


def test_delete_account_cancels_subscription(emu, user):
    sub_id = "sub_" + uuid.uuid4().hex[:10]
    deliver(emu, sub_started(user.uid, sub_id, "cus_" + uuid.uuid4().hex[:10]))
    assert user.api.delete("/v1/me").status == 200
    obj = boto3.client("s3").get_object(Bucket=emu["stripe_bucket"], Key=f"cancelled/{sub_id}.json")
    assert json.loads(obj["Body"].read()) == {"id": sub_id}
