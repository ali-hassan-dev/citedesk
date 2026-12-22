"""A small Supabase client with only the calls the ingest service needs.

The secret key travels only in the "apikey" header. Database writes go
through the ingest_* SQL functions, and Storage calls are limited to the
"documents" bucket.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import httpx

BUCKET = "documents"
MAX_REMOVE_BATCH = 1000

# Paths always come from the database and look like
# "{workspace_id}/{document_id}.{ext}". Anything else is refused.
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_PATH = re.compile(rf"^{_UUID}/{_UUID}\.(pdf|md|txt)$")


class SupabaseError(Exception):
    """A request to Supabase failed. Trying again later may work."""


class ObjectMissing(Exception):
    """The file is not in Storage."""


class ObjectTooLarge(Exception):
    """The file is bigger than the limit."""


@dataclass(frozen=True, slots=True)
class Download:
    data: bytes
    sha256: str


def check_path(path: str) -> str:
    if not _PATH.fullmatch(path):
        raise ValueError("Unexpected storage path.")
    return path


class SupabaseClient:
    def __init__(self, base_url: str, secret_key: str, http: httpx.Client) -> None:
        self._base = base_url.rstrip("/")
        self._http = http
        self._headers = {"apikey": secret_key}

    def rpc(self, name: str, params: Mapping[str, object] | None = None) -> Any:
        """Call one of the ingest_* SQL functions and return its JSON result."""
        if not name.startswith("ingest_"):
            raise ValueError("The service may only call ingest_* functions.")
        response = self._send("POST", f"/rest/v1/rpc/{name}", json=dict(params or {}))
        # A function that returns nothing (void) answers 204 with no body.
        return response.json() if response.content else None

    def download(self, path: str, max_bytes: int) -> Download:
        """Read a file into memory, hashing it on the way.

        Reads at most max_bytes plus one byte: one byte more than the limit is
        enough to know the file is too big.
        """
        url = f"{self._base}/storage/v1/object/{BUCKET}/{check_path(path)}"
        digest = hashlib.sha256()
        parts: list[bytes] = []
        size = 0
        try:
            with self._http.stream("GET", url, headers=self._headers) as response:
                if _is_not_found(response):
                    raise ObjectMissing(path)
                if response.status_code != 200:
                    raise SupabaseError(f"Storage download returned {response.status_code}")
                for chunk in response.iter_bytes():
                    chunk = chunk[: max_bytes + 1 - size]
                    size += len(chunk)
                    if size > max_bytes:
                        raise ObjectTooLarge(path)
                    digest.update(chunk)
                    parts.append(chunk)
        except httpx.HTTPError as error:
            raise SupabaseError(f"Storage download failed: {type(error).__name__}") from error
        return Download(data=b"".join(parts), sha256=digest.hexdigest())

    def remove(self, paths: Sequence[str]) -> None:
        """Delete files from the documents bucket. Missing files are skipped."""
        if not paths:
            return
        if len(paths) > MAX_REMOVE_BATCH:
            raise ValueError(f"At most {MAX_REMOVE_BATCH} files per call.")
        self._send(
            "DELETE",
            f"/storage/v1/object/{BUCKET}",
            json={"prefixes": [check_path(path) for path in paths]},
        )

    def _send(self, method: str, path: str, *, json: object) -> httpx.Response:
        try:
            response = self._http.request(method, f"{self._base}{path}", headers=self._headers, json=json)
        except httpx.HTTPError as error:
            raise SupabaseError(f"{method} {path} failed: {type(error).__name__}") from error
        if response.status_code >= 400:
            raise SupabaseError(f"{method} {path} returned {response.status_code}")
        return response


def _is_not_found(response: httpx.Response) -> bool:
    if response.status_code == 404:
        return True
    # Some Storage versions answer 400 with a "not found" body instead of 404.
    if response.status_code == 400:
        response.read()
        try:
            body = response.json()
        except ValueError:
            return False
        return isinstance(body, dict) and (
            str(body.get("statusCode")) == "404" or body.get("error") in ("not_found", "Not found")
        )
    return False
