"""Model files kept in the project bucket, so a start reads them in-region instead of the hub."""

import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from boto3.s3.transfer import TransferConfig

log = logging.getLogger("omp_worker")

MARK = ".complete"
FILES = 8
CONFIG = TransferConfig(max_concurrency=16, multipart_chunksize=64 * 1024 * 1024)
uploads: dict[str, threading.Thread] = {}


def root() -> Path:
    home = os.environ.get("HF_HOME") or str(Path.home() / ".cache")
    return Path(os.environ.get("OMP_MODEL_CACHE") or Path(home) / "omp-models")


def keys(store, prefix: str) -> dict[str, int]:
    """Key to size for everything under the prefix."""
    out, token = {}, None
    while True:
        kw = {"ContinuationToken": token} if token else {}
        r = store.s3.list_objects_v2(Bucket=store.bucket, Prefix=prefix, **kw)
        out |= {o["Key"]: o["Size"] for o in r.get("Contents", [])}
        token = r.get("NextContinuationToken")
        if not token:
            return out


def pull(store, prefix: str, to: Path, on_bytes=None) -> bool:
    found = keys(store, prefix)
    if prefix + MARK not in found:
        return False
    total, done, lock = sum(found.values()), [0], threading.Lock()

    def count(n):
        with lock:
            done[0] += n
        if on_bytes:
            on_bytes(done[0], total)

    def one(key):
        path = to / key.removeprefix(prefix)
        path.parent.mkdir(parents=True, exist_ok=True)
        store.s3.download_file(store.bucket, key, str(path), Config=CONFIG, Callback=count)

    with ThreadPoolExecutor(FILES) as pool:
        list(pool.map(one, [k for k in found if not k.endswith(("/", MARK))]))
    (to / MARK).touch()
    return True


def push(store, prefix: str, path: Path) -> None:
    """Upload a model folder; the marker goes last, so a half upload is never read."""
    try:
        files = [f for f in path.rglob("*") if f.is_file() and f.name != MARK]

        def one(f):
            key = prefix + f.relative_to(path).as_posix()
            store.s3.upload_file(str(f.resolve()), store.bucket, key, Config=CONFIG)

        with ThreadPoolExecutor(FILES) as pool:
            list(pool.map(one, files))
        store.s3.put_object(Bucket=store.bucket, Key=prefix + MARK, Body=b"")
        log.info("cached %s in the bucket", prefix)
    except Exception:
        log.exception("could not cache %s", prefix)


def fetch(store, model_id: str, hub, on_bytes=None) -> str:
    """A local folder for the model: from the bucket if it is there, else from the hub, after
    which the bucket is filled in the background."""
    prefix = f"models/{model_id}/"
    to = root() / model_id
    if (to / MARK).exists():
        return str(to)
    try:
        if pull(store, prefix, to, on_bytes):
            log.info("%s read from the bucket", model_id)
            return str(to)
    except Exception:
        log.exception("could not read %s from the bucket", model_id)
    path = hub(model_id)
    if model_id not in uploads:
        uploads[model_id] = threading.Thread(target=push, args=(store, prefix, Path(path)))
        uploads[model_id].start()
    return path
