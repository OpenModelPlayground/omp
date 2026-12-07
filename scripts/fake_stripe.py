"""Fake Stripe API, deployed as a Lambda behind an HTTP API on the AWS Emulator (tests only).

The emulator's Lambda sandbox can only reach services the emulator serves, so a plain local
HTTP server would be unreachable from the API Lambda. Checkout and portal sessions and
cancelled subscriptions are stored in S3 so tests can inspect what the API sent. The unit
tests check the API key header against a local server.
"""

import base64
import json
import os
import secrets
import urllib.parse

import boto3


def handler(event, context):
    method = event["requestContext"]["http"]["method"]
    path = event.get("rawPath") or ""
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    # The emulator drops the Authorization header on calls made from inside a Lambda, so a
    # missing key is accepted here; a wrong one is not.
    auth = headers.get("authorization")
    if auth is not None and auth != "Bearer " + os.environ["FAKE_STRIPE_KEY"]:
        return _reply(401, {"error": {"message": "invalid api key"}})
    body = event.get("body") or ""
    if event.get("isBase64Encoded"):
        body = base64.b64decode(body).decode()
    form = dict(urllib.parse.parse_qsl(body))
    if method == "POST" and path == "/v1/checkout/sessions":
        session_id = "cs_test_" + secrets.token_hex(12)
        _save(f"sessions/{session_id}.json", form)
        url = f"https://checkout.stripe.test/c/pay/{session_id}"
        return _reply(200, {"id": session_id, "object": "checkout.session", "url": url})
    if method == "POST" and path == "/v1/billing_portal/sessions":
        session_id = "bps_test_" + secrets.token_hex(12)
        _save(f"portal/{session_id}.json", form)
        url = f"https://billing.stripe.test/p/session/{session_id}"
        return _reply(200, {"id": session_id, "object": "billing_portal.session", "url": url})
    if method == "DELETE" and path.startswith("/v1/subscriptions/"):
        sub_id = path.rsplit("/", 1)[1]
        _save(f"cancelled/{sub_id}.json", {"id": sub_id})
        return _reply(200, {"id": sub_id, "object": "subscription", "status": "canceled"})
    return _reply(404, {"error": {"message": "unknown route"}})


def _save(key, data):
    boto3.client("s3").put_object(
        Bucket=os.environ["FAKE_STRIPE_BUCKET"], Key=key, Body=json.dumps(data).encode()
    )


def _reply(status, body):
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json"},
        "body": json.dumps(body),
    }
