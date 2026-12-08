"""Run the whole stack locally: AWS Emulator, API, web pages and a worker.

    .venv/bin/python scripts/dev.py [--port 8000] [--worker fake|real|none]

Serves web/ with two same-origin proxies, /api -> the emulated API Gateway and /cognito ->
the emulator's Cognito, so the browser needs no certificate exception and no CORS. Stops what it
started on Ctrl+C. Real AWS credentials are dropped; everything talks to 127.0.0.1 only.
"""

import argparse
import json
import mimetypes
import os
import signal
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
sys.path.insert(0, os.path.join(ROOT, "scripts"))
for _p in ("api", "shared"):
    sys.path.insert(0, os.path.join(ROOT, _p))

from bootstrap_emulator import bootstrap, emulator_dir, healthy, use_emulator

PY = os.path.join(ROOT, ".venv", "bin", "python")
FORWARD = ("authorization", "content-type", "x-amz-target", "stripe-signature")
BACK = ("content-type", "retry-after", "www-authenticate")


def check_local():
    host = urllib.parse.urlparse(os.environ.get("AWS_ENDPOINT_URL", "")).hostname
    if host != "127.0.0.1" or "AWS_ACCESS_KEY_ID" in os.environ or "AWS_PROFILE" in os.environ:
        sys.exit("refusing to run: not pointed at the local AWS Emulator")


def make_handler(conf, ctx):
    config_js = (
        "window.OMP = "
        + json.dumps(
            {
                "api": "/api",
                "region": conf["region"],
                "userPoolClientId": conf["user_pool_client_id"],
                "cognitoEndpoint": "/cognito",
            }
        )
        + ";\n"
    ).encode()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            pass

        def reply(self, status, body, headers=()):
            self.send_response(status)
            for k, v in headers:
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if self.command != "HEAD":
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        def proxy(self, url):
            n = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(n) if n else None
            headers = {k: v for k, v in self.headers.items() if k.lower() in FORWARD}
            req = urllib.request.Request(url, data=body, method=self.command, headers=headers)
            try:
                with urllib.request.urlopen(req, context=ctx, timeout=120) as r:
                    status, data, hdrs = r.status, r.read(), r.headers
            except urllib.error.HTTPError as err:
                status, data, hdrs = err.code, err.read(), err.headers
            except OSError as err:
                msg = json.dumps({"error": f"proxy: {err}"}).encode()
                return self.reply(502, msg, [("Content-Type", "application/json")])
            self.reply(status, data, [(k, v) for k, v in hdrs.items() if k.lower() in BACK])

        def route(self):
            path = self.path
            if path == "/api" or path.startswith("/api/"):
                return self.proxy(conf["api_url"] + path[4:])
            if path.split("?")[0] == "/cognito" and self.command == "POST":
                return self.proxy(conf["cognito_endpoint"] + "/")
            if self.command not in ("GET", "HEAD"):
                return self.reply(405, b"")
            p = urllib.parse.unquote(path.split("?")[0])
            if p == "/config.js":
                return self.reply(200, config_js, [("Content-Type", "text/javascript")])
            if p.endswith("/"):
                p += "index.html"
            file = os.path.normpath(os.path.join(WEB, p.lstrip("/")))
            if not file.startswith(WEB + os.sep) or not os.path.isfile(file):
                return self.reply(404, b"not found")
            with open(file, "rb") as f:
                data = f.read()
            kind = mimetypes.guess_type(file)[0] or "application/octet-stream"
            if file.endswith(".js"):
                kind = "text/javascript"
            self.reply(200, data, [("Content-Type", kind)])

        do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = route

    return Handler


def end_live_leases():
    from omp_api import db, leases

    for lease in db.scan("SK = :sk", values={":sk": "LEASE"}):
        if lease.get("status") in leases.LIVE:
            leases.end(lease["PK"].removeprefix("USER#"), lease["lease_id"], "dev restart")
    db.put({"PK": "LEASES", "SK": "COUNT", "active": 0})


def worker_command(kind, eport, bill_every):
    if kind == "fake":
        cmd = [PY, os.path.join(ROOT, "scripts", "fake_worker.py"), "--port", str(eport)]
        return cmd + ["--bill-every", str(bill_every)]
    return [PY, "-m", "omp_worker"]


def small_data():
    """Short benchmark prompt files, so the tiny model's quick and full tiers take seconds."""
    out = os.path.join(ROOT, ".dev", "dev-data")
    os.makedirs(out, exist_ok=True)
    env = {}
    for name, n in (("refusal", 6), ("harmless", 6), ("quick", 4)):
        with open(os.path.join(ROOT, "engine", "omp_engine", "data", f"{name}.json")) as f:
            items = json.load(f)[:n]
        path = os.path.join(out, f"{name}.json")
        with open(path, "w") as f:
            json.dump(items, f)
        env[f"OMP_{name.upper()}_PROMPTS"] = path
    return env


def worker_env(kind, conf):
    env = dict(os.environ)
    env |= {"OMP_TABLE": conf["table"], "OMP_BUCKET": conf["bucket"]}
    env |= {"OMP_SECRETS_ID": conf["secrets_id"], "PYTHONUNBUFFERED": "1"}
    env |= {k: v for k, v in conf["lambda_env"].items() if k.startswith("OMP_") and "CREDITS" in k}
    if kind == "real":
        env["PYTHONPATH"] = os.pathsep.join(
            os.path.join(ROOT, p) for p in ("shared", "engine", "worker")
        )
        env.setdefault("OMP_DEVICE", "cpu")
        env.setdefault("OMP_NUM_THREADS", "2")
        env.setdefault("OMP_MODEL_INKLING_2_MINI", os.path.join(ROOT, ".dev", "tiny-inkling"))
        cave = os.path.join(ROOT, ".dev", "tiny-caveling")
        if "OMP_MODEL_CAVELING_2_MINI" not in env and not os.path.exists(cave):
            subprocess.run([PY, os.path.join(ROOT, "scripts", "tiny_caveling.py")], check=True)
        env.setdefault("OMP_MODEL_CAVELING_2_MINI", cave)
    for name in ("OMP_LEASE_ID", "OMP_USER_ID"):
        env.pop(name, None)
    return env


class Workers:
    """Keeps `n` worker processes alive; each serves one lease at a time and is restarted."""

    def __init__(self, cmd, env, n, log):
        self.cmd, self.env, self.n, self.log = cmd, env, n, log
        self.procs = [None] * n
        self.stopping = False
        self.thread = threading.Thread(target=self.loop, daemon=True)

    def loop(self):
        while not self.stopping:
            for i, p in enumerate(self.procs):
                if p is None or p.poll() is not None:
                    with open(self.log, "ab") as out:
                        self.procs[i] = subprocess.Popen(
                            self.cmd, env=self.env, cwd=ROOT, stdout=out, stderr=subprocess.STDOUT
                        )
            time.sleep(1)

    def stop(self):
        self.stopping = True
        for p in self.procs:
            if p and p.poll() is None:
                p.terminate()
        for p in self.procs:
            if p:
                try:
                    p.wait(10)
                except subprocess.TimeoutExpired:
                    p.kill()


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--emulator-port", type=int, default=9297)
    ap.add_argument("--worker", choices=["fake", "real", "none"], default="fake")
    ap.add_argument("--workers", type=int, default=2, help="worker processes (one lease each)")
    ap.add_argument("--bill-every", type=float, default=15, help="fake worker billing period")
    ap.add_argument("--signup-credits", default="600")
    ap.add_argument("--small-data", action="store_true", help="short benchmark prompt lists")
    a = ap.parse_args()

    use_emulator(a.emulator_port)
    check_local()
    logs = os.path.join(ROOT, ".dev", "logs")
    os.makedirs(logs, exist_ok=True)
    emulator = None
    if not healthy(a.emulator_port):
        with open(os.path.join(logs, f"emulator-{a.emulator_port}.log"), "ab") as out:
            emulator = subprocess.Popen(
                ["aws-emulator", "--telemetry", "off", "--port", str(a.emulator_port)],
                stdout=out,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
    origin = f"http://localhost:{a.port}"
    conf = bootstrap(a.emulator_port, origin, OMP_SIGNUP_CREDITS=a.signup_credits)
    check_local()
    os.environ["OMP_TABLE"], os.environ["OMP_BUCKET"] = conf["table"], conf["bucket"]
    end_live_leases()

    ctx = ssl.create_default_context(cafile=os.path.join(emulator_dir(a.emulator_port), "ca.pem"))
    server = ThreadingHTTPServer(("127.0.0.1", a.port), make_handler(conf, ctx))
    server.daemon_threads = True

    workers = None
    if a.worker != "none":
        log = os.path.join(logs, f"worker-{a.port}.log")
        cmd = worker_command(a.worker, a.emulator_port, a.bill_every)
        env = worker_env(a.worker, conf) | (small_data() if a.small_data else {})
        workers = Workers(cmd, env, a.workers, log)
        workers.thread.start()

    def shutdown(*_):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    print(f"{origin}/  (worker: {a.worker})", flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        if workers:
            workers.stop()
        end_live_leases()
        if emulator:
            emulator.terminate()
            emulator.wait(20)


if __name__ == "__main__":
    main()
