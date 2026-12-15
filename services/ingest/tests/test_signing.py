from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from standardwebhooks import webhooks
from standardwebhooks.webhooks import Webhook

from ingest.signing import InvalidSignature, verify
from tests.support import PREVIOUS_SECRET, SIGNING_SECRET, signed_headers

VECTORS_FILE = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "signing-vectors.json"
VECTORS: list[dict[str, Any]] = json.loads(VECTORS_FILE.read_text(encoding="utf-8"))["vectors"]


@pytest.mark.parametrize("vector", VECTORS, ids=[v["name"] for v in VECTORS])
def test_signer_matches_shared_vectors(vector: dict[str, Any]) -> None:
    moment = datetime.fromtimestamp(vector["timestamp"], tz=UTC)
    assert Webhook(vector["secret"]).sign(vector["msg_id"], moment, vector["body"]) == vector["signature"]


@pytest.mark.parametrize("vector", VECTORS, ids=[v["name"] for v in VECTORS])
def test_verify_accepts_shared_vectors(vector: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    class FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> FrozenDatetime:
            return cls.fromtimestamp(vector["timestamp"], tz=tz)

    monkeypatch.setattr(webhooks, "datetime", FrozenDatetime)
    headers = {
        "webhook-id": vector["msg_id"],
        "webhook-timestamp": str(vector["timestamp"]),
        "webhook-signature": vector["signature"],
    }
    assert verify(vector["body"].encode(), headers, [vector["secret"]]) == json.loads(vector["body"])


def test_verify_accepts_the_previous_secret_during_rotation() -> None:
    body = '{"job_id":"3f1c1a52-6a0e-4c56-9c62-2c9d0d6b1a01"}'
    assert verify(
        body.encode(), signed_headers(body, PREVIOUS_SECRET), [SIGNING_SECRET, PREVIOUS_SECRET]
    ) == json.loads(body)


def test_verify_rejects_a_secret_we_no_longer_accept() -> None:
    body = "{}"
    with pytest.raises(InvalidSignature):
        verify(body.encode(), signed_headers(body, PREVIOUS_SECRET), [SIGNING_SECRET])


def test_verify_rejects_a_changed_body() -> None:
    headers = signed_headers('{"job_id":"3f1c1a52-6a0e-4c56-9c62-2c9d0d6b1a01"}')
    with pytest.raises(InvalidSignature):
        verify(b'{"job_id":"00000000-0000-4000-8000-000000000000"}', headers, [SIGNING_SECRET])


def test_verify_rejects_old_timestamps() -> None:
    body = "{}"
    headers = signed_headers(body, when=datetime.now(UTC) - timedelta(minutes=6))
    with pytest.raises(InvalidSignature):
        verify(body.encode(), headers, [SIGNING_SECRET])


def test_verify_rejects_missing_headers() -> None:
    with pytest.raises(InvalidSignature):
        verify(b"{}", {}, [SIGNING_SECRET])


def test_verify_reads_header_names_in_any_case() -> None:
    body = "{}"
    headers = {name.upper(): value for name, value in signed_headers(body).items()}
    assert verify(body.encode(), headers, [SIGNING_SECRET]) == {}


def test_verify_rejects_a_signed_body_that_is_not_json() -> None:
    body = "not json"
    with pytest.raises(InvalidSignature, match="not valid JSON"):
        verify(body.encode(), signed_headers(body), [SIGNING_SECRET])
