"""The page download: which addresses are refused, redirects, and the limits.

No test here uses the internet. Most replace the network with a fake
transport that records each request; the last few talk to a real server on
this machine, one of them over TLS.
"""

from __future__ import annotations

import datetime
import gzip
import http.server
import ipaddress
import ssl
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from ingest.fetch import MAX_PAGE_BYTES, fetch_page, is_public_address, resolve_host
from ingest.files import FileProblem

PUBLIC = "93.184.216.34"
PUBLIC_2 = "151.101.1.69"
PUBLIC_V6 = "2606:2800:220:1:248:1893:25c8:1946"
HTML = {"content-type": "text/html; charset=utf-8"}


class Body(httpx.SyncByteStream):
    """A response body that arrives in pieces, as it does from a real server."""

    def __init__(self, *chunks: bytes) -> None:
        self.chunks = chunks

    def __iter__(self) -> Iterator[bytes]:
        yield from self.chunks


class Site:
    """A fake internet: DNS answers per host, and a page per address."""

    def __init__(self, handler: Callable[[httpx.Request], httpx.Response], dns: dict[str, list[list[str]]]) -> None:
        self.handler = handler
        self.dns = dns
        self.lookups: list[tuple[str, int]] = []
        self.requests: list[httpx.Request] = []

    def resolve(self, host: str, port: int) -> list[str]:
        self.lookups.append((host, port))
        answers = self.dns[host]
        # Each lookup gets the next answer, and the last one repeats.
        return answers.pop(0) if len(answers) > 1 else answers[0]

    def transport(self) -> httpx.BaseTransport:
        def handle(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return self.handler(request)

        return httpx.MockTransport(handle)

    def fetch(self, url: str, **options: float) -> str:
        return fetch_page(url, resolve=self.resolve, transport=self.transport, **options)  # type: ignore[arg-type]


def page(*chunks: bytes, headers: dict[str, str] | None = None, status: int = 200) -> httpx.Response:
    return httpx.Response(status, headers=headers or HTML, stream=Body(*chunks))


def redirect(to: str, status: int = 302) -> httpx.Response:
    return httpx.Response(status, headers={"location": to}, stream=Body())


def code_of(action: Callable[[], object]) -> str:
    with pytest.raises(FileProblem) as caught:
        action()
    return caught.value.code


def no_network() -> httpx.BaseTransport:
    raise AssertionError("A refused address must never be connected to.")


# ---------------------------------------------------------------------------
# Which addresses are public
# ---------------------------------------------------------------------------

BLOCKED_ADDRESSES = {
    "this network": "0.0.0.0",  # noqa: S104 (an address to refuse, not to listen on)
    "private 10/8": "10.0.0.1",
    "private 172.16/12, first": "172.16.0.1",
    "private 172.16/12, last": "172.31.255.255",
    "private 192.168/16": "192.168.1.1",
    "carrier-grade NAT, first": "100.64.0.1",
    "carrier-grade NAT, last": "100.127.255.254",
    "loopback": "127.0.0.1",
    "loopback, any": "127.8.8.8",
    "link-local": "169.254.0.1",
    "cloud metadata": "169.254.169.254",
    "protocol assignments": "192.0.0.1",
    "documentation 1": "192.0.2.1",
    "documentation 2": "198.51.100.1",
    "documentation 3": "203.0.113.1",
    "benchmarking": "198.18.0.1",
    "multicast, first": "224.0.0.1",
    "multicast, last": "239.255.255.255",
    "reserved": "240.0.0.1",
    "broadcast": "255.255.255.255",
    "IPv6 unspecified": "::",
    "IPv6 loopback": "::1",
    "IPv6 link-local": "fe80::1",
    "IPv6 link-local with a zone": "fe80::1%eth0",
    "IPv6 unique local fc": "fc00::1",
    "IPv6 cloud metadata": "fd00:ec2::254",
    "IPv6 site-local": "fec0::1",
    "IPv6 multicast": "ff02::1",
    "IPv6 documentation": "2001:db8::1",
    "IPv4 loopback inside IPv6": "::ffff:127.0.0.1",
    "IPv4 metadata inside IPv6": "::ffff:169.254.169.254",
    "public IPv4 inside IPv6": "::ffff:93.184.216.34",
    "NAT64 to loopback": "64:ff9b::7f00:1",
    "NAT64, local use": "64:ff9b:1::1",
    "6to4 to loopback": "2002:7f00:1::",
    "Teredo": "2001::1",
    "discard only": "100::1",
    "not an address": "example.com",
    "nothing": "",
}


@pytest.mark.parametrize("address", BLOCKED_ADDRESSES.values(), ids=BLOCKED_ADDRESSES.keys())
def test_addresses_that_are_not_public_are_refused(address: str) -> None:
    assert not is_public_address(address)
    site = Site(lambda _: page(b"secret"), {"example.com": [[address]]})
    assert code_of(lambda: site.fetch("https://example.com/")) == "page_address"
    assert site.requests == []


@pytest.mark.parametrize("address", [PUBLIC, PUBLIC_2, "8.8.8.8", "100.63.255.255", "172.32.0.1", PUBLIC_V6])
def test_public_addresses_are_allowed(address: str) -> None:
    assert is_public_address(address)


def test_one_private_address_among_public_ones_refuses_the_page() -> None:
    site = Site(lambda _: page(b"secret"), {"example.com": [[PUBLIC, "10.0.0.5"]]})
    assert code_of(lambda: site.fetch("https://example.com/")) == "page_address"
    assert site.requests == []


# ---------------------------------------------------------------------------
# Which URLs are refused, with the real DNS lookup (these need no network)
# ---------------------------------------------------------------------------

BLOCKED_URLS = [
    "http://127.0.0.1/",
    "http://127.0.0.1:80/admin",
    "http://localhost/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
    "http://100.64.0.1/",
    "http://192.168.0.1/",
    "http://0.0.0.0/",
    "http://224.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[fd00:ec2::254]/",
    "http://[fe80::1]/",
    # Not a web page's address at all.
    "ftp://example.com/file",
    "file:///etc/passwd",
    "gopher://example.com/",
    "//example.com/",
    "example.com",
    "https://",
    "",
    # Ports other than 80 and 443, and login details in the address.
    "http://example.com:0/",
    "http://example.com:22/",
    "https://example.com:8443/",
    "http://example.com:5432/",
    "https://user:password@example.com/",
    "https://user@example.com/",
    "https://example.com/" + "a" * 2000,
]


@pytest.mark.parametrize("url", BLOCKED_URLS, ids=lambda url: url[:45] or "empty")
def test_blocked_urls_never_reach_the_network(url: str) -> None:
    assert code_of(lambda: fetch_page(url, transport=no_network)) == "page_address"


@pytest.mark.parametrize("url", ["http://2130706433/", "http://0x7f000001/", "http://0177.0.0.1/", "http://127.1/"])
def test_other_spellings_of_loopback_never_reach_the_network(url: str) -> None:
    # Some systems read these as 127.0.0.1 and others find no such host.
    assert code_of(lambda: fetch_page(url, transport=no_network)) in ("page_address", "page_unreachable")


def test_a_host_that_does_not_exist_is_unreachable() -> None:
    # ".invalid" is reserved, so it never resolves.
    assert code_of(lambda: resolve_host("nothing.invalid", 443)) == "page_unreachable"


# ---------------------------------------------------------------------------
# Connecting to the address that was checked
# ---------------------------------------------------------------------------


def test_an_allowed_page_is_fetched_from_the_checked_address() -> None:
    site = Site(lambda _: page(b"<p>Hello</p>"), {"example.com": [[PUBLIC]]})
    assert site.fetch("https://example.com/help?topic=returns#refunds") == "<p>Hello</p>"

    request = site.requests[0]
    assert site.lookups == [("example.com", 443)]
    assert request.url == f"https://{PUBLIC}/help?topic=returns"
    assert request.headers["host"] == "example.com"
    assert request.extensions["sni_hostname"] == "example.com"
    assert "cookie" not in request.headers


def test_dns_rebinding_cannot_switch_the_address() -> None:
    # The name answers with a public address first and a private one after.
    site = Site(lambda _: page(b"public page"), {"rebind.example": [[PUBLIC], ["169.254.169.254"]]})
    assert site.fetch("http://rebind.example/") == "public page"
    assert site.lookups == [("rebind.example", 80)]
    assert [request.url.host for request in site.requests] == [PUBLIC]


def test_dns_rebinding_between_redirects_is_refused() -> None:
    site = Site(lambda _: redirect("/again"), {"rebind.example": [[PUBLIC], ["127.0.0.1"]]})
    assert code_of(lambda: site.fetch("http://rebind.example/")) == "page_address"
    assert [request.url.host for request in site.requests] == [PUBLIC]


def test_ipv6_addresses_work() -> None:
    site = Site(lambda _: page(b"ok"), {"example.com": [[PUBLIC_V6]]})
    assert site.fetch("https://example.com/") == "ok"
    assert site.requests[0].url.host == PUBLIC_V6


def test_the_next_address_is_tried_when_the_first_does_not_answer() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.host == PUBLIC:
            raise httpx.ConnectError("refused")
        return page(b"ok")

    assert Site(handle, {"example.com": [[PUBLIC, PUBLIC_2]]}).fetch("https://example.com/") == "ok"
    down = Site(handle, {"example.com": [[PUBLIC]]})
    assert code_of(lambda: down.fetch("https://example.com/")) == "page_unreachable"


# ---------------------------------------------------------------------------
# Redirects
# ---------------------------------------------------------------------------


def test_redirects_are_followed_and_checked_again() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        if request.headers["host"] == "example.com":
            return redirect("https://www.example.com/help", 301)
        return page(b"moved here")

    site = Site(handle, {"example.com": [[PUBLIC]], "www.example.com": [[PUBLIC_2]]})
    assert site.fetch("http://example.com/help") == "moved here"
    assert site.lookups == [("example.com", 80), ("www.example.com", 443)]
    assert [request.url.host for request in site.requests] == [PUBLIC, PUBLIC_2]


@pytest.mark.parametrize(
    "target",
    [
        "http://169.254.169.254/latest/meta-data/",
        "http://intranet.example/",
        "https://example.com:8443/",
        "file:///etc/passwd",
        "https://user:password@example.com/",
    ],
)
def test_a_redirect_to_a_blocked_address_is_refused(target: str) -> None:
    dns = {
        "example.com": [[PUBLIC]],
        "intranet.example": [["10.1.2.3"]],
        "169.254.169.254": [["169.254.169.254"]],
    }
    site = Site(lambda _: redirect(target), dns)
    assert code_of(lambda: site.fetch("https://example.com/")) == "page_address"
    assert len(site.requests) == 1


@pytest.mark.parametrize(("count", "allowed"), [(3, True), (4, False)])
def test_at_most_three_redirects(count: int, allowed: bool) -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        step = int(request.url.path.strip("/") or 0)
        return page(b"done") if step == count else redirect(f"/{step + 1}")

    site = Site(handle, {"example.com": [[PUBLIC]]})
    if allowed:
        assert site.fetch("https://example.com/") == "done"
    else:
        assert code_of(lambda: site.fetch("https://example.com/")) == "page_redirects"
        assert len(site.requests) == 4


def test_cookies_are_not_carried_to_the_next_request() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/":
            return httpx.Response(302, headers={"location": "/next", "set-cookie": "session=1"}, stream=Body())
        return page(b"ok")

    site = Site(handle, {"example.com": [[PUBLIC]]})
    site.fetch("https://example.com/")
    assert "cookie" not in site.requests[1].headers


# ---------------------------------------------------------------------------
# What came back
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (404, "page_not_found"),
        (410, "page_not_found"),
        (401, "page_refused"),
        (403, "page_refused"),
        (429, "page_refused"),
        (500, "page_unreachable"),
        (503, "page_unreachable"),
        (204, "page_unreachable"),
        (304, "page_unreachable"),
    ],
)
def test_other_answers_get_a_plain_reason(status: int, code: str) -> None:
    site = Site(lambda _: page(b"", status=status), {"example.com": [[PUBLIC]]})
    assert code_of(lambda: site.fetch("https://example.com/")) == code


@pytest.mark.parametrize("content_type", ["application/pdf", "text/plain", "application/json", "image/png", ""])
def test_only_html_is_accepted(content_type: str) -> None:
    site = Site(lambda _: page(b"x", headers={"content-type": content_type}), {"example.com": [[PUBLIC]]})
    assert code_of(lambda: site.fetch("https://example.com/")) == "page_not_html"


def test_pages_up_to_2_mb_are_accepted_and_reading_stops_after_that() -> None:
    sent = 0

    class Endless(httpx.SyncByteStream):
        def __iter__(self) -> Iterator[bytes]:
            nonlocal sent
            while True:
                sent += 65536
                yield b"a" * 65536

    exact = Site(lambda _: page(b"a" * MAX_PAGE_BYTES), {"example.com": [[PUBLIC]]})
    assert len(exact.fetch("https://example.com/")) == MAX_PAGE_BYTES

    endless = Site(lambda _: httpx.Response(200, headers=HTML, stream=Endless()), {"example.com": [[PUBLIC]]})
    assert code_of(lambda: endless.fetch("https://example.com/")) == "page_too_large"
    assert sent <= MAX_PAGE_BYTES + 65536


def test_gzip_is_unpacked_only_up_to_the_limit() -> None:
    zipped = {**HTML, "content-encoding": "gzip"}
    small = gzip.compress(b"<p>zipped</p>")
    site = Site(lambda _: page(small[:9], small[9:], headers=zipped), {"example.com": [[PUBLIC]]})
    assert site.fetch("https://example.com/") == "<p>zipped</p>"

    bomb = gzip.compress(b"\0" * (200 * 1024 * 1024), compresslevel=1)
    assert len(bomb) < MAX_PAGE_BYTES
    site = Site(lambda _: page(bomb, headers=zipped), {"example.com": [[PUBLIC]]})
    assert code_of(lambda: site.fetch("https://example.com/")) == "page_too_large"


@pytest.mark.parametrize("encoding", ["br", "zstd", "gzip"])
def test_a_body_we_cannot_unpack_is_unreachable(encoding: str) -> None:
    headers = {**HTML, "content-encoding": encoding}
    site = Site(lambda _: page(b"not really packed", headers=headers), {"example.com": [[PUBLIC]]})
    assert code_of(lambda: site.fetch("https://example.com/")) == "page_unreachable"


@pytest.mark.parametrize(
    ("content_type", "body", "text"),
    [
        ("text/html; charset=windows-1252", b"caf\xe9", "café"),
        ('text/html; charset="utf-8"', "café".encode(), "café"),
        ("text/html", b'<meta charset="iso-8859-1">caf\xe9', '<meta charset="iso-8859-1">café'),
        ("text/html", "café".encode(), "café"),
        ("text/html; charset=no-such-thing", "café".encode(), "café"),
        ("text/html; charset=zip", "café".encode(), "café"),
        ("TEXT/HTML", b"caf\xe9", "caf\ufffd"),
    ],
)
def test_the_encoding_comes_from_the_header_then_the_page(content_type: str, body: bytes, text: str) -> None:
    site = Site(lambda _: page(body, headers={"content-type": content_type}), {"example.com": [[PUBLIC]]})
    assert site.fetch("https://example.com/") == text


def test_the_time_limit_covers_the_whole_download() -> None:
    class Slow(httpx.SyncByteStream):
        def __iter__(self) -> Iterator[bytes]:
            for _ in range(50):
                time.sleep(0.02)
                yield b"."

    site = Site(lambda _: httpx.Response(200, headers=HTML, stream=Slow()), {"example.com": [[PUBLIC]]})
    started = time.monotonic()
    assert code_of(lambda: site.fetch("https://example.com/", seconds=0.1)) == "page_unreachable"
    assert time.monotonic() - started < 0.6


def test_the_time_limit_covers_a_stuck_dns_lookup() -> None:
    def stuck(_host: str, _port: int) -> list[str]:
        time.sleep(1)
        return [PUBLIC]

    started = time.monotonic()
    assert code_of(lambda: fetch_page("https://example.com/", resolve=stuck, seconds=0.1)) == "page_unreachable"
    assert time.monotonic() - started < 0.6


def test_an_unexpected_error_becomes_unreachable() -> None:
    def broken(_: httpx.Request) -> httpx.Response:
        raise RuntimeError("bug")

    site = Site(broken, {"example.com": [[PUBLIC]]})
    assert code_of(lambda: site.fetch("https://example.com/")) == "page_unreachable"


# ---------------------------------------------------------------------------
# A real server on this machine
# ---------------------------------------------------------------------------


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        body = f"<p>{self.headers['Host']}</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def server() -> Iterator[http.server.ThreadingHTTPServer]:
    running = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=running.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
    yield running
    running.shutdown()
    running.server_close()


def test_the_development_origin_is_the_only_exception(server: http.server.ThreadingHTTPServer) -> None:
    port = server.server_address[1]
    origin = f"http://127.0.0.1:{port}"
    assert fetch_page(f"{origin}/help", dev_origin=origin) == f"<p>127.0.0.1:{port}</p>"
    # Without it, or for any other port on the same machine, nothing changes.
    assert code_of(lambda: fetch_page(f"{origin}/help")) == "page_address"
    assert code_of(lambda: fetch_page("http://127.0.0.1:5432/", dev_origin=origin)) == "page_address"
    assert code_of(lambda: fetch_page("http://127.0.0.1/", dev_origin=origin)) == "page_address"


@pytest.mark.parametrize(("name_in_certificate", "accepted"), [("pages.test", True), ("someone-else.test", False)])
def test_the_certificate_must_match_the_sites_name(
    server: http.server.ThreadingHTTPServer, tmp_path: Path, name_in_certificate: str, accepted: bool
) -> None:
    certificate = tmp_path / "server.pem"
    certificate.write_bytes(self_signed(name_in_certificate))
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(certificate)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    trusts_it = ssl.create_default_context(cafile=str(certificate))

    port = server.server_address[1]
    origin = f"https://pages.test:{port}"

    def fetch() -> str:
        return fetch_page(
            f"{origin}/",
            resolve=lambda _host, _port: ["127.0.0.1"],
            transport=lambda: httpx.HTTPTransport(verify=trusts_it),
            dev_origin=origin,
        )

    if accepted:
        assert fetch() == f"<p>pages.test:{port}</p>"
    else:
        assert code_of(fetch) == "page_unreachable"


def self_signed(name: str) -> bytes:
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    now = datetime.datetime.now(datetime.UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(hours=1))
        # The address is listed too: only the name we ask for may decide.
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(name)]), critical=False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .sign(key, hashes.SHA256())
    )
    assert ipaddress.ip_address("127.0.0.1").is_loopback
    return key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ) + certificate.public_bytes(serialization.Encoding.PEM)
