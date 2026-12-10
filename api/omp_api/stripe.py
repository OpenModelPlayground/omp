"""Stripe Checkout, Billing Portal, subscriptions and webhook without the SDK."""

import hashlib
import hmac
import json
import logging
import urllib.error
import urllib.parse
import urllib.request

from . import db
from .leases import ledger_put
from .util import ApiError, env, now, secret

log = logging.getLogger(__name__)

# One credit is one CPU second; a GPU second costs more credits (leases.RATES).
PACKS = [
    {"id": "small", "credits": 3_600, "price_cents": 42_069},
    {"id": "medium", "credits": 18_000, "price_cents": 420_690},
    {"id": "large", "credits": 72_000, "price_cents": 4_206_900},
]
PLANS = [
    {
        "id": "monthly",
        "name": "Monthly",
        "credits": 18_000,
        "price_cents": 6_742_069,
        "interval": "month",
    },
]
PLAN_IDS = {p["id"] for p in PLANS}


def rates(per_second):
    """What an hour on each device costs, at the cheapest and the dearest way to buy credits."""
    cents = [p["price_cents"] / p["credits"] for p in PACKS + PLANS]
    return [
        {
            "device": d,
            "credits_per_second": r,
            "cents_per_hour_min": round(min(cents) * r * 3600),
            "cents_per_hour_max": round(max(cents) * r * 3600),
        }
        for d, r in per_second.items()
    ]


SUB = {"#s": "subscription"}
SUB_ID = SUB | {"#i": "id"}
SUBSCRIPTION_EVENTS = (
    "customer.subscription.created",
    "customer.subscription.updated",
    "customer.subscription.deleted",
)
TOLERANCE = 300


def pack(pack_id):
    for p in PACKS:
        if p["id"] == pack_id:
            return p
    raise ApiError(400, "unknown pack")


def plan(plan_id):
    for p in PLANS:
        if p["id"] == plan_id:
            return p
    raise ApiError(400, "unknown plan")


def call(method, path, form=None):
    base = env("OMP_STRIPE_API_BASE") or "https://api.stripe.com"
    req = urllib.request.Request(
        base.rstrip("/") + path,
        data=urllib.parse.urlencode(form).encode() if form is not None else None,
        headers={
            "Authorization": "Bearer " + secret("stripe_secret_key"),
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as err:
        try:
            why = json.loads(err.read()).get("error", {})
        except ValueError:
            why = {}
        log.error(
            "stripe %s %s failed with status %s: %s %s %s",
            method,
            path.split("/")[2],
            err.code,
            why.get("type", ""),
            why.get("code", ""),
            str(why.get("message", ""))[:300],
        )
        raise ApiError(502, "payment provider error") from None
    except (urllib.error.URLError, OSError, ValueError):
        log.error("stripe unreachable")
        raise ApiError(502, "payment provider error") from None


def _session(form):
    origin = env("OMP_WEB_ORIGIN", "").rstrip("/")
    form["success_url"] = f"{origin}/settings.html?checkout=success"
    form["cancel_url"] = f"{origin}/settings.html?checkout=cancel"
    session = call("POST", "/v1/checkout/sessions", form)
    if not session.get("url"):
        raise ApiError(502, "payment provider error")
    return {"url": session["url"]}


def checkout(uid, pack_id):
    p = pack(pack_id)
    return _session(
        {
            "mode": "payment",
            "line_items[0][quantity]": "1",
            "line_items[0][price_data][currency]": "usd",
            "line_items[0][price_data][unit_amount]": str(p["price_cents"]),
            "line_items[0][price_data][product_data][name]": f"{p['credits']} GPU credits",
            "metadata[uid]": uid,
            "metadata[credits]": str(p["credits"]),
            "client_reference_id": uid,
        }
    )


def subscribe(uid, plan_id, customer=None):
    p = plan(plan_id)
    form = {
        "mode": "subscription",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": str(p["price_cents"]),
        "line_items[0][price_data][recurring][interval]": p["interval"],
        "line_items[0][price_data][product_data][name]": f"{p['name']}: {p['credits']} GPU credits",
        "metadata[uid]": uid,
        "metadata[plan]": p["id"],
        # Copied onto the subscription, so its events and invoices name the user and plan.
        "subscription_data[metadata][uid]": uid,
        "subscription_data[metadata][plan]": p["id"],
        "client_reference_id": uid,
    }
    if customer:
        form["customer"] = customer
    return _session(form)


def portal(customer):
    origin = env("OMP_WEB_ORIGIN", "").rstrip("/")
    form = {"customer": customer, "return_url": f"{origin}/settings.html"}
    session = call("POST", "/v1/billing_portal/sessions", form)
    if not session.get("url"):
        raise ApiError(502, "payment provider error")
    return {"url": session["url"]}


def cancel(subscription_id):
    call("DELETE", f"/v1/subscriptions/{urllib.parse.quote(subscription_id, safe='')}")


def verify(header, raw, key, t=None, tolerance=TOLERANCE):
    """Check a Stripe-Signature header against the raw body bytes."""
    if not header or not key:
        return False
    stamp, sigs = None, []
    for part in header.split(","):
        k, _, v = part.strip().partition("=")
        if k == "t":
            stamp = v
        elif k == "v1":
            sigs.append(v)
    if not stamp or not stamp.isdigit() or not sigs:
        return False
    if abs((t or now()) - int(stamp)) > tolerance:
        return False
    signed = stamp.encode() + b"." + raw
    expected = hmac.new(key.encode(), signed, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(expected, s) for s in sigs)


def webhook(headers, raw):
    if not verify(headers.get("stripe-signature"), raw, secret("stripe_webhook_secret")):
        raise ApiError(400, "bad signature")
    try:
        event = json.loads(raw)
        event_id = event["id"]
    except (ValueError, KeyError, TypeError):
        raise ApiError(400, "bad event") from None
    obj = (event.get("data") or {}).get("object") or {}
    kind = event.get("type")
    if kind == "checkout.session.completed" and obj.get("mode") == "subscription":
        return _subscription_started(obj)
    if kind == "checkout.session.completed":
        return _purchase(event_id, obj)
    if kind == "invoice.paid":
        return _invoice_paid(event_id, obj)
    if kind in SUBSCRIPTION_EVENTS:
        return _subscription_changed(obj, deleted=kind.endswith(".deleted"))
    return {"received": True}


def _credit(event_id, uid, kind, credits, ref, profile_expr="", values=None, names=None):
    """Add credits once per event; returns the webhook reply."""
    codes = db.transact(
        [
            db.tx_put(
                {"PK": f"STRIPE#{event_id}", "SK": "EVENT", "ttl": now() + 30 * 86400},
                "attribute_not_exists(PK)",
            ),
            db.tx_update(
                f"USER#{uid}",
                "PROFILE",
                "SET credits = credits + :c" + profile_expr,
                {":c": credits} | (values or {}),
                names,
                cond="attribute_exists(credits)",
            ),
            ledger_put(uid, kind, credits, ref),
        ]
    )
    if codes and codes[0] == "ConditionalCheckFailed":
        return {"received": True, "duplicate": True}
    if codes:
        log.error("stripe event for an unknown user ignored")
        return {"received": True, "ignored": True}
    return {"received": True}


def _purchase(event_id, session):
    meta = session.get("metadata") or {}
    uid, credits = meta.get("uid"), str(meta.get("credits", ""))
    if session.get("payment_status") != "paid" or not uid or not credits.isdigit():
        return {"received": True}
    return _credit(event_id, uid, "purchase", int(credits), session.get("id") or event_id)


def _subscription_started(session):
    meta = session.get("metadata") or {}
    uid, sub_id, customer = meta.get("uid"), session.get("subscription"), session.get("customer")
    if not uid or not isinstance(sub_id, str) or meta.get("plan") not in PLAN_IDS:
        return {"received": True}
    sub = {"id": sub_id, "plan": meta["plan"], "status": "active", "renews": None}
    db.update(
        f"USER#{uid}",
        "PROFILE",
        "SET stripe_customer = :cu, #s = if_not_exists(#s, :s)",
        {":cu": customer, ":s": sub},
        SUB,
        "attribute_exists(credits)",
    )
    return {"received": True}


def _invoice_paid(event_id, invoice):
    parent = (invoice.get("parent") or {}).get("subscription_details") or {}
    details = parent or invoice.get("subscription_details") or {}
    sub_id = details.get("subscription") or invoice.get("subscription")
    lines = (invoice.get("lines") or {}).get("data") or [{}]
    meta = details.get("metadata") or lines[0].get("metadata") or {}
    uid = meta.get("uid")
    if not isinstance(sub_id, str) or not uid or meta.get("plan") not in PLAN_IDS:
        return {"received": True}
    p = plan(meta["plan"])
    renews = (lines[0].get("period") or {}).get("end")
    sub = {"id": sub_id, "plan": p["id"], "status": "active", "renews": renews}
    out = _credit(
        event_id,
        uid,
        "subscription",
        p["credits"],
        invoice.get("id") or event_id,
        ", stripe_customer = :cu, #s = if_not_exists(#s, :s)",
        {":cu": invoice.get("customer"), ":s": sub},
        SUB,
    )
    if renews and out == {"received": True}:
        db.update(
            f"USER#{uid}",
            "PROFILE",
            "SET #s.renews = :r",
            {":r": renews, ":id": sub_id},
            SUB_ID,
            "#s.#i = :id",
        )
    return out


def _subscription_changed(sub, deleted):
    meta = sub.get("metadata") or {}
    uid, sub_id, status = meta.get("uid"), sub.get("id"), sub.get("status")
    if not uid or not isinstance(sub_id, str) or status == "incomplete":
        return {"received": True}
    if deleted or status in ("canceled", "incomplete_expired"):
        db.update(
            f"USER#{uid}",
            "PROFILE",
            "REMOVE #s",
            {":id": sub_id},
            SUB_ID,
            "#s.#i = :id",
        )
        return {"received": True}
    if sub.get("cancel_at_period_end") or sub.get("cancel_at"):
        status = "canceling"
    elif status in ("active", "trialing"):
        status = "active"
    else:
        status = "past_due"
    items = (sub.get("items") or {}).get("data") or [{}]
    renews = sub.get("current_period_end") or items[0].get("current_period_end")
    plan_id = meta.get("plan") if meta.get("plan") in PLAN_IDS else PLANS[0]["id"]
    view = {"id": sub_id, "plan": plan_id, "status": status, "renews": renews}
    db.set_fields(
        f"USER#{uid}",
        "PROFILE",
        {"subscription": view},
        "attribute_exists(credits) AND (attribute_not_exists(#s) OR #s.#i = :id)",
        SUB_ID,
        {":id": sub_id},
    )
    return {"received": True}
