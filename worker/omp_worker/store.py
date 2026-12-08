"""DynamoDB and S3 access with plain Python values. Floats are stored as rounded Decimals."""

import base64
import math
import os
import secrets
import time
from decimal import Decimal

import boto3
from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.exceptions import ClientError

_ser, _de = TypeSerializer(), TypeDeserializer()


def dec(v):
    """A value DynamoDB accepts: floats become Decimals with 6 significant digits."""
    if isinstance(v, bool) or v is None or isinstance(v, (str, int, Decimal)):
        return v
    if isinstance(v, float):
        return Decimal(f"{v:.6g}") if math.isfinite(v) else None
    if isinstance(v, dict):
        return {str(k): dec(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [dec(x) for x in v]
    raise TypeError(f"cannot store {type(v).__name__}")


def plain(v):
    if isinstance(v, Decimal):
        return int(v) if v == v.to_integral_value() else float(v)
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    if isinstance(v, (list, set)):
        return [plain(x) for x in v]
    return v


def failed(err: ClientError) -> bool:
    return err.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException"


def new_id(prefix: str) -> str:
    return prefix + base64.b32encode(secrets.token_bytes(5)).decode().lower()


def iso_ms(t: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int(t * 1000) % 1000:03d}Z"


class Store:
    def __init__(self, table: str | None = None, bucket: str | None = None):
        self.table = table or os.environ["OMP_TABLE"]
        self.bucket = bucket or os.environ["OMP_BUCKET"]
        self.ddb = boto3.client("dynamodb")
        self.s3 = boto3.client("s3")

    @staticmethod
    def key(pk, sk):
        return {"PK": {"S": pk}, "SK": {"S": sk}}

    @staticmethod
    def marshal(d: dict) -> dict:
        return {k: _ser.serialize(dec(v)) for k, v in d.items()}

    @staticmethod
    def unmarshal(d: dict) -> dict:
        return {k: plain(_de.deserialize(v)) for k, v in d.items()}

    def _args(self, args, cond, names, values):
        if cond:
            args["ConditionExpression"] = cond
        if names:
            args["ExpressionAttributeNames"] = names
        if values:
            args["ExpressionAttributeValues"] = self.marshal(values)
        return args

    def get(self, pk, sk) -> dict | None:
        r = self.ddb.get_item(TableName=self.table, Key=self.key(pk, sk), ConsistentRead=True)
        return self.unmarshal(r["Item"]) if "Item" in r else None

    def put(self, item, cond=None, names=None, values=None) -> bool:
        args = self._args(
            {"TableName": self.table, "Item": self.marshal(item)}, cond, names, values
        )
        try:
            self.ddb.put_item(**args)
            return True
        except ClientError as err:
            if failed(err):
                return False
            raise

    def set(self, pk, sk, fields: dict, cond=None, names=None, values=None) -> bool:
        """SET the given fields; False if the condition failed."""
        names, values = dict(names or {}), dict(values or {})
        parts = []
        for i, (k, v) in enumerate(fields.items()):
            names[f"#f{i}"], values[f":f{i}"] = k, v
            parts.append(f"#f{i} = :f{i}")
        args = {"TableName": self.table, "Key": self.key(pk, sk)}
        args["UpdateExpression"] = "SET " + ", ".join(parts)
        try:
            self.ddb.update_item(**self._args(args, cond, names, values))
            return True
        except ClientError as err:
            if failed(err):
                return False
            raise

    def query(self, pk, prefix, filter=None, names=None, values=None, limit=None) -> list[dict]:
        values = {":pk": pk, ":pre": prefix} | dict(values or {})
        args = {
            "TableName": self.table,
            "KeyConditionExpression": "PK = :pk AND begins_with(SK, :pre)",
            "ConsistentRead": True,
        }
        if filter:
            args["FilterExpression"] = filter
        self._args(args, None, names, values)
        out = []
        while True:
            r = self.ddb.query(**args)
            out += [self.unmarshal(i) for i in r.get("Items", [])]
            if "LastEvaluatedKey" not in r or (limit and len(out) >= limit):
                return out[:limit] if limit else out
            args["ExclusiveStartKey"] = r["LastEvaluatedKey"]

    def scan(self, filter, names=None, values=None) -> list[dict]:
        args = self._args(
            {"TableName": self.table, "FilterExpression": filter}, None, names, values
        )
        out = []
        while True:
            r = self.ddb.scan(**args)
            out += [self.unmarshal(i) for i in r.get("Items", [])]
            if "LastEvaluatedKey" not in r:
                return out
            args["ExclusiveStartKey"] = r["LastEvaluatedKey"]

    # Transactions

    def tx_update(self, pk, sk, expr, values=None, names=None, cond=None) -> dict:
        args = {"TableName": self.table, "Key": self.key(pk, sk), "UpdateExpression": expr}
        return {"Update": self._args(args, cond, names, values)}

    def tx_put(self, item) -> dict:
        return {"Put": {"TableName": self.table, "Item": self.marshal(item)}}

    def transact(self, items) -> list[str] | None:
        """None on success, else the cancellation code of each item."""
        try:
            self.ddb.transact_write_items(TransactItems=items)
            return None
        except ClientError as err:
            if err.response.get("Error", {}).get("Code") != "TransactionCanceledException":
                raise
            reasons = err.response.get("CancellationReasons")
            if not reasons:
                msg = err.response.get("Error", {}).get("Message", "")
                codes = msg[msg.rfind("[") + 1 : msg.rfind("]")].split(",")
                reasons = [{"Code": c.strip()} for c in codes]
            return [r.get("Code", "None") for r in reasons]

    # S3

    def read(self, key: str) -> bytes | None:
        try:
            return self.s3.get_object(Bucket=self.bucket, Key=key)["Body"].read()
        except ClientError as err:
            if err.response.get("Error", {}).get("Code") in ("NoSuchKey", "404", "NotFound"):
                return None
            raise

    def write(self, key: str, body: bytes) -> None:
        self.s3.put_object(Bucket=self.bucket, Key=key, Body=body)

    def upload(self, key: str, path) -> None:
        self.s3.upload_file(str(path), self.bucket, key)
