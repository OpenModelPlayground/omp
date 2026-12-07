import gzip
import http.server
import threading
import typing

import pytest
from omp_engine import web_fetch as wf

PUBLIC = "93.184.215.14"


class Resp:
    def __init__(self, status=200, body=b"", headers=None):
        self.status, self.body = status, body
        self.headers = {"Content-Type": "text/html; charset=utf-8", **(headers or {})}
        self.closed = False

    def getheader(self, name, default=None):
        return self.headers.get(name, default)

    def read1(self, n):
        chunk, self.body = self.body[:n], self.body[n:]
        return chunk

    def close(self):
        self.closed = True


class Net:
    """Fake DNS and server: `hosts` maps names to addresses, `pages` maps (host, path) to Resp."""

    def __init__(self, hosts=None, pages=None):
        self.hosts = {"example.com": [PUBLIC], **(hosts or {})}
        self.pages = pages or {}
        self.opened = []

    def resolve(self, host, port, timeout):
        if host in self.hosts:
            return self.hosts[host]
        return wf.resolve(host, port, timeout)  # numeric hosts never reach DNS

    def open(self, scheme, ip, port, host, path, timeout):
        self.opened.append((scheme, ip, port, host, path))
        return self.pages.get((host, path)) or Resp(body=b"<p>hello</p>")

    def fetch(self, url):
        return wf.web_fetch(url, self.resolve, self.open)


@pytest.mark.parametrize(
    "url",
    [
        "ftp://example.com/",
        "file:///etc/passwd",
        "gopher://example.com/",
        "javascript:alert(1)",
        "http://example.com:8080/",
        "http://example.com:22/",
        "https://user:pw@example.com/",
        "https://user@example.com/",
        "http:///nohost",
        "http://example.com:99999/",
    ],
)
def test_rejects_url_shape(url):
    net = Net()
    assert net.fetch(url).startswith("error:")
    assert net.opened == []


@pytest.mark.parametrize(
    "host",
    [
        "127.0.0.1",
        "127.1.2.3",
        "10.0.0.1",
        "172.16.5.4",
        "192.168.1.1",
        "169.254.169.254",  # EC2 instance metadata
        "169.254.170.2",  # ECS task credentials
        "100.64.0.1",
        "0.0.0.0",
        "224.0.0.1",
        "240.0.0.1",
        "255.255.255.255",
        "198.18.0.1",
        "192.0.0.170",
        "[::1]",
        "[::]",
        "[::ffff:169.254.169.254]",
        "[::ffff:127.0.0.1]",
        "[::127.0.0.1]",
        "[fd00:ec2::254]",  # EC2 metadata over IPv6
        "[fc00::1]",
        "[fe80::1]",
        "[fe80::1%25eth0]",
        "[fec0::1]",
        "[ff02::1]",
        "[64:ff9b::a9fe:a9fe]",
        "[2002:a9fe:a9fe::1]",
        "[2001::1]",
    ],
)
def test_blocks_non_public_literals(host):
    net = Net()
    assert "non-public address" in net.fetch(f"http://{host}/latest/meta-data/")
    assert net.opened == []


@pytest.mark.parametrize(
    "host",
    [
        "2852039166",  # 169.254.169.254 as one decimal number
        "0xa9fea9fe",
        "0xA9.0xFE.0xA9.0xFE",
        "0251.0376.0251.0376",  # octal
        "169.254.43518",
        "127.1",
        "0x7f.1",
        "017700000001",
    ],
)
def test_blocks_numeric_host_forms(host):
    net = Net()
    assert "numeric host forms" in net.fetch(f"http://{host}/")
    assert net.opened == []


@pytest.mark.parametrize(
    "addrs",
    [
        [PUBLIC, "10.0.0.5"],
        ["169.254.169.254", PUBLIC],
        [PUBLIC, "::1"],
        [PUBLIC, "fd00::1"],
        [],
    ],
)
def test_blocks_host_with_any_private_address(addrs):
    net = Net(hosts={"evil.test": addrs})
    out = net.fetch("http://evil.test/")
    assert out in ("error: host resolves to a non-public address", "error: could not resolve host")
    assert net.opened == []


def test_is_public():
    assert wf.is_public("93.184.215.14")
    assert wf.is_public("2606:4700:4700::1111")
    for addr in ("169.254.169.254", "169.254.170.2", "100.127.255.255", "::ffff:8.8.8.8", "x"):
        assert not wf.is_public(addr)


def test_connects_to_vetted_ip_with_name():
    net = Net(hosts={"site.test": ["2606:4700:4700::1111", PUBLIC]})
    out = net.fetch("https://site.test/a b?q=1#frag")
    assert out.startswith("URL: https://site.test/a b?q=1#frag\nStatus: 200")
    assert net.opened == [("https", "2606:4700:4700::1111", 443, "site.test", "/a%20b?q=1")]


def test_rebinding_cannot_swap_target():
    answers = iter([[PUBLIC], ["169.254.169.254"]])
    net = Net()
    net.resolve = lambda host, port, timeout: next(answers)
    net.fetch("http://example.com/")
    assert [o[1] for o in net.opened] == [PUBLIC]


def test_redirect_to_private_is_blocked():
    net = Net(
        pages={
            ("example.com", "/"): Resp(302, headers={"Location": "http://169.254.169.254/x"}),
        }
    )
    assert net.fetch("http://example.com/").startswith("error:")
    assert len(net.opened) == 1


def test_redirect_to_internal_name_is_blocked():
    net = Net(
        hosts={"internal.test": ["10.1.2.3"]},
        pages={("example.com", "/"): Resp(301, headers={"Location": "//internal.test/"})},
    )
    assert net.fetch("http://example.com/").startswith("error:")
    assert len(net.opened) == 1


def test_redirect_followed_and_capped():
    pages = {
        ("example.com", f"/{i}"): Resp(302, headers={"Location": f"/{i + 1}"}) for i in range(9)
    }
    net = Net(pages=dict(pages))
    out = net.fetch("http://example.com/0")
    assert out == "error: too many redirects"
    assert len(net.opened) == wf.MAX_REDIRECTS + 1

    pages[("example.com", "/2")] = Resp(body=b"done")
    out = Net(pages=pages).fetch("http://example.com/0")
    assert out.startswith("URL: http://example.com/2\nStatus: 200") and out.endswith("done")


def test_redirect_loop_capped():
    net = Net(pages={("example.com", "/"): Resp(302, headers={"Location": "/"})})
    assert net.fetch("http://example.com/") == "error: too many redirects"
    assert len(net.opened) == wf.MAX_REDIRECTS + 1


def test_size_cap():
    body = b"<p>" + b"a " * 600_000 + b"</p>"
    resp = Resp(body=body)
    out = Net(pages={("example.com", "/"): resp}).fetch("http://example.com/")
    assert out.endswith("[truncated]")
    assert len(out) < wf.MAX_CHARS + 100
    assert len(body) - len(resp.body) <= wf.MAX_BYTES + 1  # read no more than the cap


def test_gzip_bomb_capped():
    bomb = gzip.compress(b"a" * 50_000_000)
    assert len(bomb) < wf.MAX_BYTES
    resp = Resp(body=bomb, headers={"Content-Type": "text/plain", "Content-Encoding": "gzip"})
    out = Net(pages={("example.com", "/"): resp}).fetch("http://example.com/")
    assert out.endswith("[truncated]") and len(out) < wf.MAX_CHARS + 100


def test_gzip_text():
    resp = Resp(
        body=gzip.compress(b"plain   text\n\n here"),
        headers={"Content-Type": "text/plain", "Content-Encoding": "gzip"},
    )
    out = Net(pages={("example.com", "/"): resp}).fetch("http://example.com/")
    assert out.endswith("\n\nplain text\nhere")


@pytest.mark.parametrize(
    "headers",
    [
        {"Content-Type": "application/octet-stream"},
        {"Content-Type": "image/png"},
        {"Content-Type": ""},
        {"Content-Type": "text/plain", "Content-Encoding": "br"},
    ],
)
def test_content_type_rejected(headers):
    resp = Resp(body=b"x", headers=headers)
    assert Net(pages={("example.com", "/"): resp}).fetch("http://example.com/").startswith("error:")


def test_json_allowed():
    resp = Resp(body=b'{"a": 1}', headers={"Content-Type": "application/json"})
    assert Net(pages={("example.com", "/"): resp}).fetch("http://example.com/").endswith('{"a": 1}')


def test_html_to_text():
    html = b"""<html><head><title>T</title><style>p{color:red}</style></head>
    <body><script>var secret = 1;</script><h1>Title</h1>
    <p>One   &amp; two</p><div>three<br>four</div><noscript>no</noscript></body></html>"""
    out = Net(pages={("example.com", "/"): Resp(body=html)}).fetch("http://example.com/")
    assert out.split("\n\n", 1)[1] == "T\nTitle\nOne & two\nthree\nfour"


def test_errors_are_short():
    net = Net()

    def boom(*a):
        raise ConnectionRefusedError("refused")

    net.open = boom
    assert net.fetch("http://example.com/") == "error: fetch failed"


class _Handler(http.server.BaseHTTPRequestHandler):
    seen: typing.ClassVar[list] = []

    def do_GET(self):
        _Handler.seen.append((self.path, dict(self.headers)))
        body = b"<p>local</p>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def test_connect_sends_name_and_fixed_headers(monkeypatch):
    # The real connection code, against a local server (the address check is bypassed here).
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:9")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "do-not-send")
    server = http.server.HTTPServer(("127.0.0.1", 0), _Handler)
    threading.Thread(target=server.handle_request, daemon=True).start()
    port = server.server_address[1]
    try:
        resp = wf.connect("http", "127.0.0.1", port, "site.test", "/p?x=1", 5)
        assert resp.status == 200 and resp.read() == b"<p>local</p>"
        resp.close()
    finally:
        server.server_close()
    path, headers = _Handler.seen[-1]
    assert path == "/p?x=1"
    assert headers["Host"] == f"site.test:{port}"
    assert headers["User-Agent"] == wf.USER_AGENT
    assert "Cookie" not in headers and "Authorization" not in headers
    assert "do-not-send" not in str(headers)
