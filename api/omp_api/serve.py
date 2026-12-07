"""OpenAI-style chat completions for a served export."""

import json
import time

from . import db, jobs
from .schema import check, obj
from .util import ApiError, not_found

WAIT_S = 25
BODY = obj(
    {
        "model": {"type": "string", "maxLength": 200},
        "messages": jobs.MESSAGES,
        "max_tokens": {"type": "integer", "minimum": 1, "maximum": 1024},
        "stream": {"type": "boolean"},
        "temperature": {"type": "number"},
        "top_p": {"type": "number"},
        "user": {"type": "string", "maxLength": 200},
    },
    ["messages"],
)


def chat(user, pid, export_id, raw, context=None):
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        raise ApiError(400, "invalid JSON") from None
    check(BODY, body)
    if body.get("stream"):
        raise ApiError(400, "stream is not supported")
    project = db.get(f"USER#{user['uid']}", f"PROJECT#{pid}")
    export = db.get(f"PROJECT#{pid}", f"EXPORT#{export_id}") if project else None
    if not export or export.get("served") is not True or not export.get("stack"):
        raise not_found()
    data = {"messages": body["messages"], "stack": export["stack"]}
    data["max_tokens"] = body.get("max_tokens", 256)
    status, out = jobs.create(user, pid, project, "chat", data, export_id)
    if status == 503:
        raise ApiError(503, "the model is starting, retry shortly", {"Retry-After": "30"})
    job_id = out["job_id"]
    wait = WAIT_S
    if context is not None:
        wait = min(wait, context.get_remaining_time_in_millis() / 1000 - 3)
    deadline = time.time() + wait
    while time.time() < deadline:
        job = jobs.get(user, job_id)
        if job["status"] == "done":
            text = (job.get("result") or {}).get("text", "")
            return {
                "id": "chatcmpl-" + job_id,
                "object": "chat.completion",
                "created": int(time.time()),
                "model": export.get("name") or export_id,
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": text},
                        "finish_reason": "stop",
                    }
                ],
            }
        if job["status"] == "error":
            raise ApiError(500, "generation failed")
        time.sleep(0.4)
    jobs.cancel(user, job_id)
    raise ApiError(503, "busy, retry shortly", {"Retry-After": "5"})
