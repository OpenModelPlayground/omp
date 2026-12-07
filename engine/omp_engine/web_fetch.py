"""The `web_fetch` tool: readable text from a public web page.

The URL comes from a model anyone can prompt, and the worker can reach cloud credential
endpoints, so every hop is checked: http(s) on port 80/443 only, no credentials in the URL, and
every address the name resolves to must be public. The connection then goes to the vetted
address itself (Host header and SNI carry the name), so a second DNS answer cannot change the
target. Proxies are never used: a proxy would resolve the name again, out of our sight.
"""

import concurrent.futures
import http.client
import ipaddress
import re
import socket
import ssl
import time
import zlib
from collections.abc import Callable
from html.parser import HTMLParser
from urllib.parse import quote, urljoin, urlsplit

TIMEOUT = 10.0
MAX_BYTES = 500_000
MAX_DECODED = 2_000_000
MAX_CHARS = 6_000
MAX_REDIRECTS = 3
USER_AGENT = "Mozilla/5.0 (compatible; OMPFetch/1.0)"
TEXT_TYPES = ("application/json", "application/xhtml+xml")

# Explicit blocks on top of `ipaddress.is_global`, so a change in its tables cannot open a hole.
BLOCKED = [
    ipaddress.ip_network(n)
    for n in (
        "0.0.0.0/8",
        "10.0.0.0/8",
        "100.64.0.0/10",  # carrier-grade NAT
        "127.0.0.0/8",
        "169.254.0.0/16",  # link-local, incl. EC2 and ECS credential endpoints
        "172.16.0.0/12",
        "192.0.0.0/24",
        "192.0.2.0/24",
        "192.168.0.0/16",
        "198.18.0.0/15",
        "198.51.100.0/24",
        "203.0.113.0/24",
        "224.0.0.0/4",
        "240.0.0.0/4",
        "::/96",  # unspecified, loopback and IPv4-compatible
        "::ffff:0:0/96",  # IPv4-mapped
        "64:ff9b::/96",  # NAT64: reaches IPv4 hosts through a gateway
        "64:ff9b:1::/48",
        "100::/64",
        "2001::/32",  # Teredo
        "2001:db8::/32",
        "2002::/16",  # 6to4
        "fc00::/7",  # unique local
        "fe80::/10",  # link-local
        "fec0::/10",  # site-local
        "ff00::/8",
    )
]
_NUMERIC_LABEL = re.compile(r"(0x[0-9a-f]*|[0-9]+)")


class FetchError(Exception):
    pass


def is_public(addr: str) -> bool:
    try:
        ip = ipaddress.ip_address(addr.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        return False
    if any(ip in net for net in BLOCKED if net.version == ip.version):
        return False
    return ip.is_global and not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def check_url(url: str) -> tuple[str, str, int, str]:
    """(scheme, host, port, path) of an allowed URL, or FetchError."""
    if len(url) > 2000:
        raise FetchError("URL too long")
    try:
        parts = urlsplit(url.strip())
        port = parts.port
    except ValueError as err:
        raise FetchError("bad URL") from err
    scheme, host = parts.scheme.lower(), (parts.hostname or "").rstrip(".")
    if scheme not in ("http", "https"):
        raise FetchError("only http and https URLs are allowed")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise FetchError("credentials in URLs are not allowed")
    if not host:
        raise FetchError("URL has no host")
    try:
        host = host.encode("idna").decode("ascii")
    except UnicodeError as err:
        raise FetchError("bad host name") from err
    if port is None:
        port = 443 if scheme == "https" else 80
    if port not in (80, 443):
        raise FetchError("only ports 80 and 443 are allowed")
    # Shorthand IPv4 forms (decimal, hex, octal, fewer than four parts) are parsed differently
    # by different libraries; refuse them rather than guess.
    try:
        ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        if all(_NUMERIC_LABEL.fullmatch(label) for label in host.split(".")):
            raise FetchError("numeric host forms other than dotted IPv4 are not allowed") from None
    else:
        if not is_public(host):
            raise FetchError("non-public address")
    path = parts.path or "/"
    if parts.query:
        path += "?" + parts.query
    path = quote(path, safe="/%?=&:@!$'()*+,;~-._")  # also encodes spaces and control characters
    return scheme, host, port, path


def resolve(host: str, port: int, timeout: float) -> list[str]:
    pool = concurrent.futures.ThreadPoolExecutor(1)
    try:
        infos = pool.submit(socket.getaddrinfo, host, port, 0, socket.SOCK_STREAM).result(timeout)
    except concurrent.futures.TimeoutError as err:
        raise FetchError("DNS lookup timed out") from err
    except OSError as err:
        raise FetchError("could not resolve host") from err
    finally:
        pool.shutdown(wait=False)
    return list(dict.fromkeys(str(info[4][0]) for info in infos))


def vetted(host: str, port: int, timeout: float, resolver) -> str:
    addrs = resolver(host, port, timeout)
    if not addrs:
        raise FetchError("could not resolve host")
    if not all(is_public(a) for a in addrs):
        raise FetchError("host resolves to a non-public address")
    return addrs[0]


_TLS = ssl.create_default_context()


def connect(scheme: str, ip: str, port: int, host: str, path: str, timeout: float):
    """GET `path` from `ip`, presenting `host` in the Host header and TLS SNI and checking the
    certificate against `host`. Returns an http.client.HTTPResponse."""
    sock = socket.create_connection((ip.split("%", 1)[0], port), timeout=timeout)
    try:
        if scheme == "https":
            sock = _TLS.wrap_socket(sock, server_hostname=host)
        conn = http.client.HTTPConnection(host, port, timeout=timeout)
        conn.sock = sock  # already connected: http.client will not resolve or connect again
        conn.putrequest("GET", path, skip_host=True, skip_accept_encoding=True)
        default = 443 if scheme == "https" else 80
        name = f"[{host}]" if ":" in host else host
        conn.putheader("Host", name if port == default else f"{name}:{port}")
        conn.putheader("User-Agent", USER_AGENT)
        conn.putheader("Accept", "text/html, text/plain, application/json;q=0.9, */*;q=0.1")
        conn.putheader("Accept-Encoding", "gzip")
        conn.putheader("Connection", "close")
        conn.endheaders()
        resp = conn.getresponse()
        resp.sock = sock  # lets the reader bound each recv by the overall deadline
        return resp
    except BaseException:
        sock.close()
        raise


def _read(resp, deadline: float) -> tuple[bytes, bool]:
    chunks, size = [], 0
    while size <= MAX_BYTES:
        left = deadline - time.monotonic()
        if left <= 0:
            raise FetchError("timed out")
        if getattr(resp, "sock", None) is not None:
            resp.sock.settimeout(left)
        chunk = resp.read1(min(65536, MAX_BYTES + 1 - size))
        if not chunk:
            return b"".join(chunks), False
        chunks.append(chunk)
        size += len(chunk)
    return b"".join(chunks)[:MAX_BYTES], True


def _gunzip(data: bytes) -> bytes:
    d = zlib.decompressobj(16 + zlib.MAX_WBITS)
    try:
        return d.decompress(data, MAX_DECODED)
    except zlib.error as err:
        raise FetchError("bad gzip data") from err


SKIP = frozenset({"script", "style", "noscript", "template", "svg"})
BLOCK = frozenset(
    ["p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article"]
)


class _Text(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts, self.skip = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in SKIP:
            self.skip += 1
        elif tag in BLOCK:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in SKIP and self.skip:
            self.skip -= 1
        elif tag in BLOCK:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def html_text(html: str) -> str:
    p = _Text()
    p.feed(html)
    p.close()
    return collapse("".join(p.parts))


def collapse(text: str) -> str:
    lines = (" ".join(line.split()) for line in text.splitlines())
    return "\n".join(line for line in lines if line)


def _content_type(resp) -> tuple[str, str]:
    raw = resp.getheader("Content-Type") or ""
    mime = raw.split(";", 1)[0].strip().lower()
    m = re.search(r"charset=[\"']?([\w.:-]+)", raw, re.IGNORECASE)
    return mime, (m.group(1) if m else "utf-8")


def fetch(url: str, resolver: Callable = resolve, opener: Callable = connect) -> str:
    deadline = time.monotonic() + TIMEOUT
    for _ in range(MAX_REDIRECTS + 1):
        scheme, host, port, path = check_url(url)
        ip = vetted(host, port, max(0.1, deadline - time.monotonic()), resolver)
        resp = opener(scheme, ip, port, host, path, max(0.1, deadline - time.monotonic()))
        try:
            status = resp.status
            if status in (301, 302, 303, 307, 308):
                location = resp.getheader("Location")
                if not location:
                    raise FetchError(f"redirect {status} without a location")
                url = urljoin(url, location)
                continue
            mime, charset = _content_type(resp)
            if not (mime.startswith("text/") or mime in TEXT_TYPES):
                raise FetchError(f"unsupported content type {mime or 'none'}")
            encoding = (resp.getheader("Content-Encoding") or "identity").strip().lower()
            if encoding not in ("identity", "gzip"):
                raise FetchError(f"unsupported content encoding {encoding}")
            data, cut = _read(resp, deadline)
        finally:
            resp.close()
        if encoding == "gzip":
            data = _gunzip(data)
        try:
            text = data.decode(charset, "replace")
        except LookupError:
            text = data.decode("utf-8", "replace")
        text = html_text(text) if "html" in mime else collapse(text)
        if cut or len(text) > MAX_CHARS:
            text = text[:MAX_CHARS] + "\n[truncated]"
        return f"URL: {url}\nStatus: {status}\n\n{text}"
    raise FetchError("too many redirects")


def web_fetch(url: str, resolver: Callable = resolve, opener: Callable = connect) -> str:
    try:
        return fetch(url, resolver, opener)
    except FetchError as err:
        return f"error: {err}"
    except TimeoutError:
        return "error: timed out"
    except ssl.SSLError:
        return "error: TLS failure"
    except (OSError, http.client.HTTPException, ValueError):
        return "error: fetch failed"
