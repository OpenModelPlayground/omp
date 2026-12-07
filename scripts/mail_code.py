"""Print the latest code Cognito "sent" to an address on the AWS Emulator (local dev only).

The pool's custom email sender (scripts/fake_mail.py) stores each message in S3 with the code
encrypted in the AWS Encryption SDK format; this decrypts it with the emulator's KMS.

    .venv/bin/python scripts/mail_code.py EMAIL [--port 9297] [--kind SignUp|ForgotPassword]
"""

import argparse
import base64
import hashlib
import hmac
import json
import os
import struct
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bootstrap_emulator import NAMES, use_emulator  # noqa: E402

SUITE = 0x0478  # AES-256-GCM, HKDF-SHA512, key commitment, no signature


def _hkdf(ikm, salt, info, n=32):
    prk = hmac.new(salt, ikm, hashlib.sha512).digest()
    return hmac.new(prk, info + b"\x01", hashlib.sha512).digest()[:n]


def _aes_gcm_decrypt(key, iv, ct):
    """AES-GCM without the tag check is AES-CTR from counter 2; openssl does the AES."""
    r = subprocess.run(
        ["openssl", "enc", "-d", "-aes-256-ctr", "-K", key.hex(), "-iv", (iv + b"\0\0\0\2").hex()],
        input=ct,
        capture_output=True,
        check=True,
    )
    return r.stdout


def decrypt(blob, kms):
    """Plaintext of a v2 Encryption SDK message (framed, one final frame)."""
    pos = 0

    def take(n):
        nonlocal pos
        pos += n
        return blob[pos - n : pos]

    def u16():
        return struct.unpack(">H", take(2))[0]

    if take(1) != b"\x02" or u16() != SUITE:
        raise ValueError("unsupported message format")
    msg_id = take(32)
    take(u16())  # encryption context
    keys = []
    for _ in range(u16()):
        provider, _info, ct = take(u16()), take(u16()), take(u16())
        if provider == b"aws-kms":
            keys.append(ct)
    take(1 + 4 + 32 + 16)  # content type, frame length, commitment, header tag
    data_key = kms.decrypt(CiphertextBlob=keys[0])["Plaintext"]
    key = _hkdf(data_key, msg_id, struct.pack(">H", SUITE) + b"DERIVEKEY")
    if take(4) != b"\xff\xff\xff\xff":
        raise ValueError("expected a single final frame")
    take(4)
    iv = take(12)
    return _aes_gcm_decrypt(key, iv, take(struct.unpack(">I", take(4))[0])).decode()


def latest_code(email, kind=None, after=0, timeout=20):
    """Code from the newest message to `email` (optionally of a trigger kind, newer than `after`
    in Unix ms); waits up to `timeout` seconds for it to arrive."""
    import boto3

    s3 = boto3.client("s3")
    deadline = time.time() + timeout
    while True:
        objs = s3.list_objects_v2(Bucket=NAMES["mail_bucket"], Prefix=email + "/").get("Contents")
        keys = sorted(o["Key"] for o in objs or [])
        keys = [k for k in keys if int(k.split("/")[-1][:13]) > after]
        if kind:
            keys = [k for k in keys if k.endswith(f"_{kind}.json")]
        if keys:
            ev = json.loads(s3.get_object(Bucket=NAMES["mail_bucket"], Key=keys[-1])["Body"].read())
            return decrypt(base64.b64decode(ev["request"]["code"]), boto3.client("kms"))
        if time.time() > deadline:
            raise TimeoutError(f"no mail for {email}")
        time.sleep(0.3)


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("email")
    p.add_argument("--port", type=int, default=9297)
    p.add_argument("--kind", help="SignUp, ResendCode, ForgotPassword, ...")
    p.add_argument("--after", type=int, default=0, help="only messages newer than this (Unix ms)")
    a = p.parse_args()
    use_emulator(a.port)
    print(latest_code(a.email, a.kind, a.after))


if __name__ == "__main__":
    main()
