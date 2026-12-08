import base64
import json
import os
import secrets
import time

import boto3


class ApiError(Exception):
    def __init__(self, status, message, headers=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.headers = headers or {}


def not_found():
    return ApiError(404, "not found")


def env(name, default=None):
    return os.environ.get(name, default)


def env_int(name, default):
    return int(os.environ.get(name) or default)


def now():
    return int(time.time())


def iso(t=None):
    """UTC ISO time with milliseconds, so ledger keys sort in write order."""
    t = time.time() if t is None else t
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int(t * 1000) % 1000:03d}Z"


def new_id(prefix):
    return prefix + base64.b32encode(secrets.token_bytes(5)).decode().lower()


def new_job_id(lease_id):
    return f"{lease_id}.{int(time.time() * 1000):013d}.{secrets.token_hex(2)}"


_clients = {}


def client(name):
    if name not in _clients:
        _clients[name] = boto3.client(name)
    return _clients[name]


_secret = {"value": None, "at": 0}


def secret(key):
    """A field of the JSON secret in Secrets Manager, cached for five minutes."""
    if _secret["value"] is None or time.time() - _secret["at"] > 300:
        raw = client("secretsmanager").get_secret_value(SecretId=env("OMP_SECRETS_ID"))
        _secret["value"] = json.loads(raw["SecretString"])
        _secret["at"] = time.time()
    return _secret["value"].get(key) or ""
