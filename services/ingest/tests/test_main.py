from __future__ import annotations

import json
from collections.abc import Iterator

import httpx
import pytest
from fastapi.testclient import TestClient

from ingest.config import Settings
from ingest.main import create_app
from tests.support import PREVIOUS_SECRET, FakeSupabase, claim_row, signed_headers, storage_path
from tests.test_files import SMALL_PDF

JOB_ID = "3f1c1a52-6a0e-4c56-9c62-2c9d0d6b1a01"


@pytest.fixture
def api(fake: FakeSupabase, settings: Settings) -> Iterator[TestClient]:
    app = create_app(settings, transport=httpx.MockTransport(fake.handler), clock=fake.clock)
    with TestClient(app) as test_client:
        yield test_client


def post_signed(api: TestClient, path: str, payload: object, secret: str | None = None) -> httpx.Response:
    body = json.dumps(payload, separators=(",", ":"))
    headers = signed_headers(body, secret) if secret else signed_headers(body)
    response: httpx.Response = api.post(path, content=body, headers=headers)
    return response


def test_healthz(api: TestClient) -> None:
    assert api.get("/healthz").json() == {"status": "ok"}


def test_readyz_makes_one_real_request(api: TestClient, fake: FakeSupabase) -> None:
    response = api.get("/readyz")
    assert response.status_code == 200
    assert fake.rpc_calls("ingest_take_cleanup_batch") == [{"p_limit": 0}]


def test_readyz_reports_when_supabase_is_down(api: TestClient, fake: FakeSupabase) -> None:
    fake.down = True
    response = api.get("/readyz")
    assert response.status_code == 503
    assert response.json() == {"status": "not_ready"}


def test_readyz_reports_missing_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    with TestClient(create_app()) as test_client:
        assert test_client.get("/readyz").status_code == 503


def test_docs_are_off_in_production(api: TestClient) -> None:
    assert api.get("/docs").status_code == 404
    assert api.get("/openapi.json").status_code == 404


def test_docs_are_on_in_development(settings: Settings) -> None:
    dev = Settings(**{**{f: getattr(settings, f) for f in settings.__dataclass_fields__}, "environment": "development"})
    with TestClient(create_app(dev)) as test_client:
        assert test_client.get("/openapi.json").status_code == 200


def test_job_requests_must_be_signed(api: TestClient, fake: FakeSupabase) -> None:
    response = api.post("/v1/jobs", json={"job_id": JOB_ID})
    assert response.status_code == 401
    assert fake.calls == []


def test_job_requests_with_a_bad_signature_are_refused(api: TestClient, fake: FakeSupabase) -> None:
    body = json.dumps({"job_id": JOB_ID})
    headers = signed_headers(body)
    headers["webhook-signature"] = "v1,AAAA"
    assert api.post("/v1/jobs", content=body, headers=headers).status_code == 401
    assert fake.calls == []


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"job_id": "not-a-uuid"},
        {"job_id": JOB_ID, "path": "../../etc/passwd"},
        {"job_id": JOB_ID, "url": "http://169.254.169.254/"},
        [JOB_ID],
    ],
)
def test_job_requests_accept_only_a_job_id(api: TestClient, fake: FakeSupabase, payload: object) -> None:
    assert post_signed(api, "/v1/jobs", payload).status_code == 422
    assert fake.calls == []


def test_oversized_bodies_are_refused(api: TestClient) -> None:
    assert post_signed(api, "/v1/jobs", {"job_id": JOB_ID, "padding": "x" * 2000}).status_code == 413


def test_a_signed_doorbell_processes_the_job(api: TestClient, fake: FakeSupabase) -> None:
    path = storage_path()
    fake.objects[path] = SMALL_PDF
    fake.answer("ingest_claim_job", [claim_row(path)])
    response = post_signed(api, "/v1/jobs", {"job_id": JOB_ID})
    assert response.json() == {"outcome": "ready"}
    assert fake.rpc_calls("ingest_claim_job") == [{"p_job_id": JOB_ID}]


def test_a_doorbell_signed_with_the_previous_secret_still_works(api: TestClient) -> None:
    response = post_signed(api, "/v1/jobs", {"job_id": JOB_ID}, PREVIOUS_SECRET)
    assert response.json() == {"outcome": "nothing_to_do"}


def test_a_second_doorbell_for_a_claimed_job_does_nothing(api: TestClient) -> None:
    assert post_signed(api, "/v1/jobs", {"job_id": JOB_ID}).json() == {"outcome": "nothing_to_do"}


def test_doorbell_reports_503_when_supabase_is_down(api: TestClient, fake: FakeSupabase) -> None:
    fake.down = True
    assert post_signed(api, "/v1/jobs", {"job_id": JOB_ID}).status_code == 503


def test_sweep_takes_only_an_empty_object(api: TestClient, fake: FakeSupabase) -> None:
    assert post_signed(api, "/v1/sweep", {"path": "x"}).status_code == 422
    assert fake.calls == []


def test_sweep_must_be_signed(api: TestClient, fake: FakeSupabase) -> None:
    assert api.post("/v1/sweep", json={}).status_code == 401
    assert fake.calls == []


def test_a_signed_sweep_runs(api: TestClient, fake: FakeSupabase) -> None:
    response = post_signed(api, "/v1/sweep", {})
    assert response.status_code == 200
    assert response.json()["jobs_processed"] == 0
    assert fake.rpc_calls("ingest_housekeeping") == [{}]
