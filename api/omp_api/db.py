"""Thin helpers over the DynamoDB client with plain Python values."""

import time

from botocore.exceptions import ClientError

from .util import client, env


def table():
    return env("OMP_TABLE")


def to_av(v):
    if isinstance(v, bool):
        return {"BOOL": v}
    if v is None:
        return {"NULL": True}
    if isinstance(v, str):
        return {"S": v}
    if isinstance(v, (int, float)):
        return {"N": repr(v)}
    if isinstance(v, (list, tuple)):
        return {"L": [to_av(x) for x in v]}
    if isinstance(v, dict):
        return {"M": {k: to_av(x) for k, x in v.items()}}
    raise TypeError(f"cannot store {type(v).__name__}")


def from_av(av):
    (kind, v), *_ = av.items()
    if kind == "S" or kind == "BOOL":
        return v
    if kind == "N":
        return int(v) if v.lstrip("-").isdigit() else float(v)
    if kind == "NULL":
        return None
    if kind == "L":
        return [from_av(x) for x in v]
    if kind == "M":
        return {k: from_av(x) for k, x in v.items()}
    if kind in ("SS", "NS"):
        return [from_av({kind[0]: x}) for x in v]
    return v


def marshal(d):
    return {k: to_av(v) for k, v in d.items()}


def unmarshal(d):
    return {k: from_av(v) for k, v in d.items()}


def key(pk, sk):
    return {"PK": {"S": pk}, "SK": {"S": sk}}


def _expr(args, cond, names, values):
    if cond:
        args["ConditionExpression"] = cond
    if names:
        args["ExpressionAttributeNames"] = names
    if values:
        args["ExpressionAttributeValues"] = marshal(values)
    return args


def _failed(err):
    return err.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException"


def get(pk, sk):
    r = client("dynamodb").get_item(TableName=table(), Key=key(pk, sk), ConsistentRead=True)
    return unmarshal(r["Item"]) if "Item" in r else None


def put(item, cond=None, names=None, values=None):
    """Write an item; False if the condition failed."""
    args = _expr({"TableName": table(), "Item": marshal(item)}, cond, names, values)
    try:
        client("dynamodb").put_item(**args)
        return True
    except ClientError as err:
        if _failed(err):
            return False
        raise


def update(pk, sk, expr, values=None, names=None, cond=None):
    """Apply an update expression; returns the new item, or None if the condition failed."""
    args = {"TableName": table(), "Key": key(pk, sk), "UpdateExpression": expr}
    args["ReturnValues"] = "ALL_NEW"
    try:
        r = client("dynamodb").update_item(**_expr(args, cond, names, values))
        return unmarshal(r.get("Attributes", {}))
    except ClientError as err:
        if _failed(err):
            return None
        raise


def set_fields(pk, sk, fields, cond=None, names=None, values=None, remove=()):
    names = dict(names or {})
    values = dict(values or {})
    parts = []
    for i, (k, v) in enumerate(fields.items()):
        names[f"#f{i}"] = k
        values[f":f{i}"] = v
        parts.append(f"#f{i} = :f{i}")
    expr = "SET " + ", ".join(parts) if parts else ""
    if remove:
        rm = []
        for i, k in enumerate(remove):
            names[f"#r{i}"] = k
            rm.append(f"#r{i}")
        expr += " REMOVE " + ", ".join(rm)
    return update(pk, sk, expr.strip(), values, names, cond)


def delete(pk, sk, cond=None, names=None, values=None):
    args = _expr({"TableName": table(), "Key": key(pk, sk)}, cond, names, values)
    try:
        client("dynamodb").delete_item(**args)
        return True
    except ClientError as err:
        if _failed(err):
            return False
        raise


def query(pk, prefix=None, forward=True, limit=None, filter=None, names=None, values=None):
    names = dict(names or {})
    values = dict(values or {})
    values[":pk"] = pk
    expr = "PK = :pk"
    if prefix:
        values[":pre"] = prefix
        expr += " AND begins_with(SK, :pre)"
    args = {"TableName": table(), "KeyConditionExpression": expr, "ScanIndexForward": forward}
    args["ConsistentRead"] = True
    if filter:
        args["FilterExpression"] = filter
    _expr(args, None, names, values)
    if limit and not filter:
        args["Limit"] = limit
    out = []
    while True:
        r = client("dynamodb").query(**args)
        out += [unmarshal(i) for i in r.get("Items", [])]
        if "LastEvaluatedKey" not in r or (limit and len(out) >= limit):
            return out[:limit] if limit else out
        args["ExclusiveStartKey"] = r["LastEvaluatedKey"]


def scan(filter, names=None, values=None):
    args = _expr({"TableName": table(), "FilterExpression": filter}, None, names, values)
    out = []
    while True:
        r = client("dynamodb").scan(**args)
        out += [unmarshal(i) for i in r.get("Items", [])]
        if "LastEvaluatedKey" not in r:
            return out
        args["ExclusiveStartKey"] = r["LastEvaluatedKey"]


def delete_many(keys):
    keys = list(keys)
    for i in range(0, len(keys), 25):
        reqs = {table(): [{"DeleteRequest": {"Key": key(pk, sk)}} for pk, sk in keys[i : i + 25]]}
        for attempt in range(8):
            r = client("dynamodb").batch_write_item(RequestItems=reqs)
            reqs = r.get("UnprocessedItems") or {}
            if not reqs:
                break
            time.sleep(0.05 * 2**attempt)


def delete_partition(pk, prefix=None):
    delete_many((i["PK"], i["SK"]) for i in query(pk, prefix))


# Transactions: build items with tx_put / tx_update, run with transact().


def tx_put(item, cond=None, names=None, values=None):
    return {"Put": _expr({"TableName": table(), "Item": marshal(item)}, cond, names, values)}


def tx_update(pk, sk, expr, values=None, names=None, cond=None):
    args = {"TableName": table(), "Key": key(pk, sk), "UpdateExpression": expr}
    return {"Update": _expr(args, cond, names, values)}


def transact(items):
    """Run a transaction; None on success, else the list of cancellation codes per item."""
    try:
        client("dynamodb").transact_write_items(TransactItems=items)
        return None
    except ClientError as err:
        if err.response.get("Error", {}).get("Code") != "TransactionCanceledException":
            raise
        reasons = err.response.get("CancellationReasons")
        if not reasons:
            # Some SDKs only put the codes in the message: "... [ConditionalCheckFailed, None]".
            msg = err.response.get("Error", {}).get("Message", "")
            codes = msg[msg.rfind("[") + 1 : msg.rfind("]")].split(",")
            reasons = [{"Code": c.strip()} for c in codes]
        return [r.get("Code", "None") for r in reasons]
