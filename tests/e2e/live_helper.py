"""What the live browser tests need from outside the browser, on the local AWS Emulator only.

live_helper.py PORT code EMAIL KIND AFTER_MS     the code Cognito "mailed" (fake mail)
live_helper.py PORT pay SESSION_ID WEB_URL       complete a fake Stripe Checkout: sign and
                                                 deliver checkout.session.completed
"""

import hashlib
import hmac
import json
import os
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

from bootstrap_emulator import NAMES, use_emulator


def pay(session_id, web):
    import boto3

    s3 = boto3.client("s3")
    key = f"sessions/{session_id}.json"
    form = json.loads(s3.get_object(Bucket=NAMES["stripe_bucket"], Key=key)["Body"].read())
    secret = boto3.client("secretsmanager").get_secret_value(SecretId=NAMES["secret"])
    secret = json.loads(secret["SecretString"])["stripe_webhook_secret"]
    meta = {k[9:-1]: v for k, v in form.items() if k.startswith("metadata[")}
    event = {
        "id": "evt_" + session_id,
        "type": "checkout.session.completed",
        "data": {"object": {"id": session_id, "payment_status": "paid", "metadata": meta}},
    }
    body = json.dumps(event).encode()
    t = str(int(time.time()))
    sig = hmac.new(secret.encode(), t.encode() + b"." + body, hashlib.sha256).hexdigest()
    req = urllib.request.Request(
        web.rstrip("/") + "/api/stripe/webhook",
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", "Stripe-Signature": f"t={t},v1={sig}"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def main():
    port, cmd, *args = sys.argv[1:]
    use_emulator(int(port))
    if urllib.parse.urlparse(os.environ["AWS_ENDPOINT_URL"]).hostname != "127.0.0.1":
        sys.exit("refusing: not the local emulator")
    if "AWS_ACCESS_KEY_ID" in os.environ:
        sys.exit("refusing: AWS credentials in the environment")
    if cmd == "code":
        from mail_code import latest_code

        print(latest_code(args[0], args[1], int(args[2])))
    elif cmd == "pay":
        print(json.dumps(pay(*args)))
    else:
        sys.exit(f"unknown command {cmd}")


if __name__ == "__main__":
    main()
