"""Stripe Checkout and webhook without the SDK."""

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

# Placeholder prices. One credit is one GPU second.
PACKS = [
    {"id": "small", "credits": 3_600, "price_cents": 500},
    {"id": "medium", "credits": 18_000, "price_cents": 2_000},
    {"id": "large", "credits": 72_000, "price_cents": 7_000},
]
TOLERANCE = 300


def pack(pack_id):
    for p in PACKS:
        if p["id"] == pack_id:
            return p
    raise ApiError(400, "unknown pack")


def checkout(uid, pack_id):
    p = pack(pack_id)
    origin = env("OMP_WEB_ORIGIN", "").rstrip("/")
    form = {
        "mode": "payment",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": str(p["price_cents"]),
        "line_items[0][price_data][product_data][name]": f"{p['credits']} GPU credits",
        "metadata[uid]": uid,
        "metadata[credits]": str(p["credits"]),
        "client_reference_id": uid,
        "success_url": f"{origin}/settings.html?checkout=success",
        "cancel_url": f"{origin}/settings.html?checkout=cancel",
    }
    base = env("OMP_STRIPE_API_BASE") or "https://api.stripe.com"
    req = urllib.request.Request(
        base.rstrip("/") + "/v1/checkout/sessions",
        data=urllib.parse.urlencode(form).encode(),
        headers={
            "Authorization": "Bearer " + secret("stripe_secret_key"),
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            session = json.loads(r.read())
    except urllib.error.HTTPError as err:
        log.error("stripe checkout failed with status %s", err.code)
        raise ApiError(502, "payment provider error") from None
    except (urllib.error.URLError, OSError, ValueError):
        log.error("stripe checkout unreachable")
        raise ApiError(502, "payment provider error") from None
    if not session.get("url"):
        raise ApiError(502, "payment provider error")
    return {"url": session["url"]}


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
    if event.get("type") != "checkout.session.completed":
        return {"received": True}
    session = (event.get("data") or {}).get("object") or {}
    meta = session.get("metadata") or {}
    uid, credits = meta.get("uid"), str(meta.get("credits", ""))
    if session.get("payment_status") != "paid" or not uid or not credits.isdigit():
        return {"received": True}
    credits = int(credits)
    codes = db.transact(
        [
            db.tx_put(
                {"PK": f"STRIPE#{event_id}", "SK": "EVENT", "ttl": now() + 30 * 86400},
                "attribute_not_exists(PK)",
            ),
            db.tx_update(
                f"USER#{uid}",
                "PROFILE",
                "SET credits = credits + :c",
                {":c": credits},
                cond="attribute_exists(credits)",
            ),
            ledger_put(uid, "purchase", credits, session.get("id") or event_id),
        ]
    )
    if codes and codes[0] == "ConditionalCheckFailed":
        return {"received": True, "duplicate": True}
    if codes:
        log.error("stripe event for an unknown user ignored")
        return {"received": True, "ignored": True}
    return {"received": True}
