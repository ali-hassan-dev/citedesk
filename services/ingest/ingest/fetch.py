"""Downloads one web page that a customer asked us to import, safely.

The address comes from a user, so it could point at something only our server
can reach: a cloud provider's metadata service, a database on a private
network, or this machine itself. That attack is called SSRF (server-side
request forgery). These rules prevent it, on the first request and again on
every redirect:

  1. http and https only, on ports 80 and 443, with no user name or password.
  2. Look the host name up once. If any of its addresses isn't on the public
     internet, refuse the page.
  3. Connect to the exact address we checked. Looking the name up a second
     time would let a hostile DNS server answer "public" for the check and
     "private" for the connection (DNS rebinding). The site's name still goes
     in the Host header and is what its TLS certificate must match.
  4. At most 3 redirects, 10 seconds and 2 MB, and only text/html.

A problem with the page ends the job with a short error code. It isn't
retried on its own: people see the reason and press Retry, so we never keep
knocking on somebody else's site. The address is never logged, because links
can carry private tokens.
"""

from __future__ import annotations

import codecs
import ipaddress
import queue
import re
import socket
import threading
import time
import zlib
from collections.abc import Callable
from dataclasses import dataclass

import httpx

from ingest.files import FileProblem

FETCH_SECONDS = 10.0
CONNECT_SECONDS = 4.0
MAX_PAGE_BYTES = 2 * 1024 * 1024
MAX_REDIRECTS = 3
MAX_URL_CHARACTERS = 2000
MAX_ADDRESSES_TRIED = 2
ALLOWED_PORTS = {"http": 80, "https": 443}
USER_AGENT = "CiteDesk/1.0 (help page import)"

Resolver = Callable[[str, int], list[str]]
AddressCheck = Callable[[str], bool]
TransportFactory = Callable[[], httpx.BaseTransport]

_IPV6_PUBLIC = ipaddress.ip_network("2000::/3")
# 6to4 addresses carry an IPv4 address inside, which could be a private one.
_IPV6_6TO4 = ipaddress.ip_network("2002::/16")
_REDIRECTS = frozenset({301, 302, 303, 307, 308})
_NOT_FOUND = frozenset({404, 410})
_REFUSED = frozenset({401, 403, 429, 451})
_META_CHARSET = re.compile(rb"<meta[^>]{0,200}?charset\s*=\s*[\"']?\s*([A-Za-z0-9_:.-]{1,40})", re.IGNORECASE)


def is_public_address(value: str) -> bool:
    """True only for an address on the public internet.

    For IPv6 this accepts just the public range (2000::/3), which leaves out
    loopback, link-local and private addresses, and also IPv4 addresses
    written as IPv6 (::ffff:127.0.0.1, 64:ff9b::7f00:1).
    """
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return False
    if not address.is_global or address.is_multicast or address.is_reserved:
        return False
    if isinstance(address, ipaddress.IPv6Address):
        return address in _IPV6_PUBLIC and address not in _IPV6_6TO4
    return True


def resolve_host(host: str, port: int) -> list[str]:
    """Every address the host name points to, IPv4 first."""
    try:
        found = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError) as error:
        raise FileProblem("page_unreachable") from error
    found.sort(key=lambda item: item[0] != socket.AF_INET)
    return list(dict.fromkeys(str(item[4][0]) for item in found))


@dataclass(frozen=True, slots=True)
class _Rules:
    resolve: Resolver
    is_allowed: AddressCheck
    transport: TransportFactory
    dev_origin: str | None
    deadline: float


def fetch_page(
    url: str,
    *,
    resolve: Resolver = resolve_host,
    is_allowed: AddressCheck = is_public_address,
    transport: TransportFactory = httpx.HTTPTransport,
    dev_origin: str | None = None,
    seconds: float = FETCH_SECONDS,
) -> str:
    """Download a page and return its HTML. Raises FileProblem with a page_* code.

    dev_origin is one origin (for example "http://127.0.0.1:4010") that skips
    rules 1 and 2, so the end-to-end tests can serve their own page. The
    service refuses to start with it set outside development.
    """
    # Timeouts inside a request apply to each step (connect, each read), so a
    # site that sends one byte at a time could hold a request open. Running
    # the download in its own thread puts one limit on everything, the DNS
    # lookup included.
    answers: queue.SimpleQueue[str | Exception] = queue.SimpleQueue()
    rules = _Rules(resolve, is_allowed, transport, dev_origin, time.monotonic() + seconds)

    def work() -> None:
        try:
            answers.put(_follow(url, rules))
        except Exception as error:  # noqa: BLE001 (passed to the waiting thread, which raises it)
            answers.put(error)

    threading.Thread(target=work, name="page-fetch", daemon=True).start()
    try:
        answer = answers.get(timeout=seconds)
    except queue.Empty as error:
        raise FileProblem("page_unreachable") from error
    if isinstance(answer, FileProblem):
        raise answer
    if isinstance(answer, Exception):
        raise FileProblem("page_unreachable") from answer
    return answer


def _follow(url: str, rules: _Rules) -> str:
    try:
        current = httpx.URL(url)
        for _ in range(MAX_REDIRECTS + 1):
            result = _request(current, rules)
            if isinstance(result, str):
                return result
            current = result
    except httpx.InvalidURL as error:
        raise FileProblem("page_address") from error
    except (httpx.HTTPError, zlib.error) as error:
        raise FileProblem("page_unreachable") from error
    raise FileProblem("page_redirects")


def _request(url: httpx.URL, rules: _Rules) -> str | httpx.URL:
    """One request. Returns the page's HTML, or the address it redirects to."""
    addresses = _checked_addresses(url, rules)
    for position, address in enumerate(addresses):
        try:
            return _get(url, address, rules)
        except httpx.ConnectError, httpx.ConnectTimeout:
            if position == len(addresses) - 1:
                raise
    raise FileProblem("page_unreachable")


def _checked_addresses(url: httpx.URL, rules: _Rules) -> list[str]:
    if url.scheme not in ALLOWED_PORTS or not url.host or url.userinfo or len(str(url)) > MAX_URL_CHARACTERS:
        raise FileProblem("page_address")
    port = ALLOWED_PORTS[url.scheme] if url.port is None else url.port
    is_dev_page = rules.dev_origin is not None and _origin(url) == rules.dev_origin
    if port not in ALLOWED_PORTS.values() and not is_dev_page:
        raise FileProblem("page_address")

    addresses = rules.resolve(url.raw_host.decode("ascii").strip("[]"), port)
    if not addresses:
        raise FileProblem("page_unreachable")
    # One private address among public ones is enough to refuse: which one we
    # would connect to must never depend on luck.
    if not is_dev_page and not all(rules.is_allowed(address) for address in addresses):
        raise FileProblem("page_address")
    return addresses[:MAX_ADDRESSES_TRIED]


def _origin(url: httpx.URL) -> str:
    return f"{url.scheme}://{url.netloc.decode('ascii')}"


def _get(url: httpx.URL, address: str, rules: _Rules) -> str | httpx.URL:
    remaining = max(rules.deadline - time.monotonic(), 0.1)
    # A new client for every request, so no cookie or connection carries over.
    # trust_env=False ignores proxy settings: a proxy would look the name up again.
    with (
        httpx.Client(
            transport=rules.transport(),
            timeout=httpx.Timeout(remaining, connect=min(CONNECT_SECONDS, remaining)),
            trust_env=False,
            follow_redirects=False,
        ) as http,
        http.stream(
            "GET",
            url.copy_with(host=address, fragment=None),
            headers={
                "Host": url.netloc.decode("ascii"),
                "User-Agent": USER_AGENT,
                "Accept": "text/html",
                "Accept-Encoding": "gzip",
            },
            # The certificate is checked against this name, not the address.
            extensions={"sni_hostname": url.raw_host.decode("ascii")},
        ) as response,
    ):
        status = response.status_code
        if status in _REDIRECTS and response.headers.get("location"):
            return url.join(response.headers["location"])
        if status in _NOT_FOUND:
            raise FileProblem("page_not_found")
        if status in _REFUSED:
            raise FileProblem("page_refused")
        if status != 200:
            raise FileProblem("page_unreachable")

        content_type, _, parameters = response.headers.get("content-type", "").partition(";")
        if content_type.strip().lower() != "text/html":
            raise FileProblem("page_not_html")
        return _decode(_read(response, rules.deadline), parameters)


def _read(response: httpx.Response, deadline: float) -> bytes:
    """The body, unzipped here so a small download can't unpack into a huge one."""
    encoding = response.headers.get("content-encoding", "identity").strip().lower()
    if encoding not in ("identity", "", "gzip"):
        raise FileProblem("page_unreachable")
    unzip = zlib.decompressobj(16 + zlib.MAX_WBITS) if encoding == "gzip" else None

    body = bytearray()
    received = 0
    for chunk in response.iter_raw():
        received += len(chunk)
        body += unzip.decompress(chunk, MAX_PAGE_BYTES + 1 - len(body)) if unzip else chunk
        if len(body) > MAX_PAGE_BYTES or received > MAX_PAGE_BYTES:
            raise FileProblem("page_too_large")
        if time.monotonic() > deadline:
            raise FileProblem("page_unreachable")
    return bytes(body)


def _decode(body: bytes, content_type_parameters: str) -> str:
    """Bytes to text: the encoding from the header, then from the page, then UTF-8."""
    header = re.search(r"charset\s*=\s*\"?([A-Za-z0-9_:.-]{1,40})", content_type_parameters, re.IGNORECASE)
    meta = _META_CHARSET.search(body[:4096])
    for name in (header and header.group(1), meta and meta.group(1).decode("ascii")):
        if not name:
            continue
        try:
            codecs.lookup(name)
            return body.decode(name, errors="replace")
        except LookupError, UnicodeError:
            continue
    return body.decode("utf-8", errors="replace")
