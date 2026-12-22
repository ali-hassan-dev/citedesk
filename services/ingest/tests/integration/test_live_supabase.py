"""Integration tests against a running local Supabase.

Run with: uv run pytest -m integration
Needs SUPABASE_URL and SUPABASE_SECRET_KEY (from `pnpm exec supabase status`).
Each test creates its own workspace, so tests don't depend on each other.
"""

from __future__ import annotations

import json
import os
import threading
import uuid
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ingest.config import Settings
from ingest.embeddings import get_embedder
from ingest.files import FileProblem
from ingest.log import get_logger
from ingest.main import create_app
from ingest.supabase import SupabaseClient
from ingest.worker import Claim, claim_job, claim_next_due_job, process_claim
from tests.pdfs import make_pdf
from tests.support import signed_headers
from tests.test_files import PNG, SMALL_PDF

pytestmark = pytest.mark.integration

URL = os.environ.get("SUPABASE_URL", "http://127.0.0.1:54321").rstrip("/")
KEY = os.environ.get("SUPABASE_SECRET_KEY", "")
SIGNING_SECRET = "whsec_aW50ZWdyYXRpb24gdGVzdCBzZWNyZXQgb25seS4uLi4="
CONTENT_TYPES = {"pdf": "application/pdf", "md": "text/markdown", "txt": "text/plain"}
LOG = get_logger()
GUIDE_PDF = make_pdf(
    [
        ["Returns", "You can return unused gear within 30 days of delivery for a full refund."],
        ["Shipping", "Standard shipping takes 3 to 5 working days. Express arrives the next day."],
    ],
    outline=[("Returns", 0), ("Shipping", 1)],
)


def long_guide(sections: int, tag: str) -> bytes:
    """Markdown with one heading and one 60-word paragraph per section."""
    words = " ".join(["gear"] * 60)
    return "\n\n".join(f"# Part {n} {tag}\n\n{words}." for n in range(sections)).encode()


@pytest.fixture(scope="module")
def admin() -> Iterator[httpx.Client]:
    if not KEY:
        pytest.skip("SUPABASE_SECRET_KEY is not set")
    with httpx.Client(base_url=URL, headers={"apikey": KEY}, timeout=20) as http:
        yield http


@pytest.fixture
def service(admin: httpx.Client) -> Iterator[SupabaseClient]:
    with httpx.Client(timeout=20) as http:
        yield SupabaseClient(URL, KEY, http)


@pytest.fixture
def api(admin: httpx.Client) -> Iterator[TestClient]:
    settings = Settings(supabase_url=URL, supabase_secret_key=KEY, signing_secret=SIGNING_SECRET)
    with TestClient(create_app(settings)) as test_client:
        yield test_client


def insert(admin: httpx.Client, table: str, row: dict[str, Any]) -> dict[str, Any]:
    response = admin.post(f"/rest/v1/{table}", json=row, headers={"Prefer": "return=representation"})
    assert response.status_code == 201, response.text
    created: dict[str, Any] = response.json()[0]
    return created


def select_one(admin: httpx.Client, table: str, row_id: str) -> dict[str, Any]:
    response = admin.get(f"/rest/v1/{table}", params={"id": f"eq.{row_id}", "select": "*"})
    response.raise_for_status()
    [row] = response.json()
    found: dict[str, Any] = row
    return found


@pytest.fixture
def workspace(admin: httpx.Client) -> str:
    tag = uuid.uuid4().hex[:10]
    user = admin.post("/auth/v1/admin/users", json={"email": f"ingest-{tag}@example.test", "email_confirm": True})
    assert user.status_code == 200, user.text
    user_id = user.json()["id"]
    ws = insert(admin, "workspaces", {"name": f"Ingest test {tag}", "slug": f"ingest-{tag}", "created_by": user_id})
    insert(admin, "workspace_members", {"workspace_id": ws["id"], "user_id": user_id, "role": "owner"})
    workspace_id: str = ws["id"]
    return workspace_id


def queued_document(admin: httpx.Client, workspace_id: str, data: bytes, extension: str = "pdf") -> tuple[str, str]:
    """Create a queued document with its file in Storage. Returns (document_id, job_id)."""
    document = insert(
        admin,
        "documents",
        {
            "workspace_id": workspace_id,
            "name": f"Test file.{extension}",
            "extension": extension,
            "content_type": CONTENT_TYPES[extension],
            "size_bytes": len(data),
            "status": "queued",
        },
    )
    upload = admin.post(
        f"/storage/v1/object/documents/{document['storage_path']}",
        content=data,
        headers={"Content-Type": CONTENT_TYPES[extension]},
    )
    assert upload.status_code == 200, upload.text
    job = insert(admin, "ingestion_jobs", {"workspace_id": workspace_id, "document_id": document["id"]})
    return document["id"], job["id"]


def post_signed(api: TestClient, path: str, payload: object) -> dict[str, Any]:
    body = json.dumps(payload, separators=(",", ":"))
    response = api.post(path, content=body, headers=signed_headers(body, SIGNING_SECRET))
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def sections_of(admin: httpx.Client, document_id: str) -> list[dict[str, Any]]:
    response = admin.get(
        "/rest/v1/document_chunks",
        params={
            "document_id": f"eq.{document_id}",
            "select": "run_id,ordinal,heading,content,embedding",
            "order": "ordinal",
        },
    )
    response.raise_for_status()
    rows: list[dict[str, Any]] = response.json()
    return rows


def test_the_doorbell_makes_a_good_file_ready(admin: httpx.Client, api: TestClient, workspace: str) -> None:
    document_id, job_id = queued_document(admin, workspace, GUIDE_PDF)
    assert post_signed(api, "/v1/jobs", {"job_id": job_id}) == {"outcome": "ready"}
    document = select_one(admin, "documents", document_id)
    assert document["status"] == "ready"
    assert len(document["content_sha256"]) == 64
    assert document["indexed_model"] == get_embedder().model_id
    assert document["section_count"] == 1
    assert document["index_progress_total"] is None
    assert select_one(admin, "ingestion_jobs", job_id)["status"] == "succeeded"
    [section] = sections_of(admin, document_id)
    assert section["run_id"] == document["active_run_id"]
    assert section["heading"] == "Shipping"
    assert section["embedding"] is not None


def test_a_pdf_without_text_fails_with_no_text(admin: httpx.Client, api: TestClient, workspace: str) -> None:
    document_id, job_id = queued_document(admin, workspace, make_pdf([[]]))
    assert post_signed(api, "/v1/jobs", {"job_id": job_id}) == {"outcome": "failed"}
    document = select_one(admin, "documents", document_id)
    assert (document["status"], document["error_code"]) == ("failed", "no_text")


def test_a_renamed_png_fails_at_once_without_retry(admin: httpx.Client, api: TestClient, workspace: str) -> None:
    document_id, job_id = queued_document(admin, workspace, PNG)
    assert post_signed(api, "/v1/jobs", {"job_id": job_id}) == {"outcome": "failed"}
    document = select_one(admin, "documents", document_id)
    assert (document["status"], document["error_code"]) == ("failed", "wrong_type")
    job = select_one(admin, "ingestion_jobs", job_id)
    assert (job["status"], job["attempts"]) == ("failed", 1)


def test_the_same_file_twice_is_a_duplicate(admin: httpx.Client, api: TestClient, workspace: str) -> None:
    first_id, first_job = queued_document(admin, workspace, b"Returns are free within 30 days.", "txt")
    second_id, second_job = queued_document(admin, workspace, b"Returns are free within 30 days.", "md")
    assert post_signed(api, "/v1/jobs", {"job_id": first_job}) == {"outcome": "ready"}
    assert post_signed(api, "/v1/jobs", {"job_id": second_job}) == {"outcome": "duplicate"}
    second = select_one(admin, "documents", second_id)
    assert (second["status"], second["error_code"], second["duplicate_of"]) == ("failed", "duplicate", first_id)


def test_two_concurrent_claims_of_one_job_have_one_winner(admin: httpx.Client, workspace: str) -> None:
    _, job_id = queued_document(admin, workspace, SMALL_PDF)
    barrier = threading.Barrier(2)
    results: list[Claim | None] = []

    def claim() -> None:
        with httpx.Client(timeout=20) as http:
            client = SupabaseClient(URL, KEY, http)
            barrier.wait()
            results.append(claim_job(client, job_id))

    threads = [threading.Thread(target=claim) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    winners = [result for result in results if result is not None]
    assert len(results) == 2
    assert len(winners) == 1
    assert winners[0].attempt == 1


def test_concurrent_sweeps_claim_different_jobs(admin: httpx.Client, workspace: str) -> None:
    jobs = {queued_document(admin, workspace, SMALL_PDF)[1] for _ in range(2)}
    barrier = threading.Barrier(2)
    claimed: list[str] = []

    def claim() -> None:
        with httpx.Client(timeout=20) as http:
            client = SupabaseClient(URL, KEY, http)
            barrier.wait()
            # Other tests may leave due jobs behind; keep claiming until one of ours turns up.
            while (result := claim_next_due_job(client)) is not None:
                if result.job_id in jobs:
                    claimed.append(result.job_id)
                    return

    threads = [threading.Thread(target=claim) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(claimed) == sorted(jobs)


def test_an_expired_lease_is_reclaimed_and_the_old_lease_cannot_finish(
    admin: httpx.Client, service: SupabaseClient, workspace: str
) -> None:
    _, job_id = queued_document(admin, workspace, SMALL_PDF)
    first = claim_job(service, job_id)
    assert first is not None

    expired = admin.patch(
        "/rest/v1/ingestion_jobs",
        params={"id": f"eq.{job_id}"},
        json={"locked_until": "2000-01-01T00:00:00Z"},
    )
    assert expired.status_code == 204, expired.text

    second = None
    while (candidate := claim_next_due_job(service)) is not None:
        if candidate.job_id == job_id:
            second = candidate
            break
    assert second is not None
    assert second.attempt == 2

    def begin(lease_id: str) -> Any:
        return service.rpc(
            "ingest_begin_indexing",
            {
                "p_job_id": job_id,
                "p_lease_id": lease_id,
                "p_content_sha256": "a" * 64,
                "p_size_bytes": 10,
                "p_embedding_model": "test",
                "p_section_count": 1,
                "p_page_count": 1,
            },
        )["outcome"]

    assert begin(first.lease_id) == "stale"
    assert begin(second.lease_id) == "started"


def test_the_sweep_processes_jobs_whose_doorbell_was_lost(admin: httpx.Client, api: TestClient, workspace: str) -> None:
    document_id, _ = queued_document(admin, workspace, b"# Shipping\n\nWe ship in 2 days.", "md")
    summary = post_signed(api, "/v1/sweep", {})
    assert isinstance(summary["jobs_processed"], int)
    assert summary["jobs_processed"] >= 1
    assert select_one(admin, "documents", document_id)["status"] == "ready"


def test_the_sweep_removes_files_of_deleted_documents(admin: httpx.Client, api: TestClient, workspace: str) -> None:
    document_id, _ = queued_document(admin, workspace, SMALL_PDF)
    path = select_one(admin, "documents", document_id)["storage_path"]
    assert admin.get(f"/storage/v1/object/documents/{path}").status_code == 200

    deleted = admin.delete("/rest/v1/documents", params={"id": f"eq.{document_id}"})
    assert deleted.status_code == 204, deleted.text

    summary = post_signed(api, "/v1/sweep", {})
    assert isinstance(summary["files_removed"], int)
    assert summary["files_removed"] >= 1
    assert admin.get(f"/storage/v1/object/documents/{path}").status_code in (400, 404)


def test_a_long_document_is_indexed_over_several_requests(
    admin: httpx.Client, service: SupabaseClient, workspace: str
) -> None:
    document_id, job_id = queued_document(admin, workspace, long_guide(6, "long"), "md")

    first = claim_job(service, job_id)
    assert first is not None
    # No time for embedding: phase 1 saves the sections, then the job waits.
    assert process_claim(service, first, LOG, budget_seconds=0) == "continuing"
    document = select_one(admin, "documents", document_id)
    assert (document["status"], document["index_progress_done"], document["index_progress_total"]) == (
        "processing",
        0,
        6,
    )
    job = select_one(admin, "ingestion_jobs", job_id)
    assert (job["status"], job["attempts"]) == ("queued", 0)
    assert all(row["embedding"] is None for row in sections_of(admin, document_id))

    second = claim_job(service, job_id)
    assert second is not None
    assert process_claim(service, second, LOG) == "ready"
    document = select_one(admin, "documents", document_id)
    assert (document["status"], document["section_count"], document["index_progress_total"]) == ("ready", 6, None)
    assert all(row["embedding"] is not None for row in sections_of(admin, document_id))


def test_reindexing_switches_over_and_removes_the_old_sections(
    admin: httpx.Client, api: TestClient, workspace: str
) -> None:
    document_id, job_id = queued_document(admin, workspace, long_guide(2, "reindex"), "md")
    assert post_signed(api, "/v1/jobs", {"job_id": job_id}) == {"outcome": "ready"}
    old_run = select_one(admin, "documents", document_id)["active_run_id"]

    queued = admin.patch("/rest/v1/documents", params={"id": f"eq.{document_id}"}, json={"status": "queued"})
    assert queued.status_code == 204, queued.text
    job = insert(admin, "ingestion_jobs", {"workspace_id": workspace, "document_id": document_id})
    assert post_signed(api, "/v1/jobs", {"job_id": job["id"]}) == {"outcome": "ready"}

    new_run = select_one(admin, "documents", document_id)["active_run_id"]
    assert new_run != old_run
    assert {row["run_id"] for row in sections_of(admin, document_id)} == {new_run}
    runs = admin.get("/rest/v1/indexing_runs", params={"document_id": f"eq.{document_id}", "select": "id"}).json()
    assert runs == [{"id": new_run}]


def queued_page(admin: httpx.Client, workspace_id: str, url: str) -> tuple[str, str]:
    """Create a queued web page. Returns (document_id, job_id)."""
    row = {"name": "example.com", "extension": "html", "content_type": "text/html", "status": "queued"}
    document = insert(admin, "documents", {**row, "workspace_id": workspace_id, "source_url": url})
    job = insert(admin, "ingestion_jobs", {"workspace_id": workspace_id, "document_id": document["id"]})
    return document["id"], job["id"]


def test_a_web_page_is_indexed_refreshed_and_kept_when_a_refresh_fails(
    admin: httpx.Client, service: SupabaseClient, workspace: str
) -> None:
    url = "https://example.com/help/returns"
    document_id, job_id = queued_page(admin, workspace, url)
    fetched: list[str] = []

    def attempt(job: str, page: str | FileProblem) -> str:
        def pages(address: str) -> str:
            fetched.append(address)
            if isinstance(page, FileProblem):
                raise page
            return page

        claim = claim_job(service, job)
        assert claim is not None
        return process_claim(service, claim, LOG, pages=pages)

    def refresh() -> str:
        queued = admin.patch("/rest/v1/documents", params={"id": f"eq.{document_id}"}, json={"status": "queued"})
        assert queued.status_code == 204, queued.text
        job: str = insert(admin, "ingestion_jobs", {"workspace_id": workspace, "document_id": document_id})["id"]
        return job

    def state() -> tuple[Any, ...]:
        document = select_one(admin, "documents", document_id)
        texts = [row["content"] for row in sections_of(admin, document_id)]
        return document["status"], document["name"], document["refresh_error_code"], texts

    first = "<title>Returns</title><h1>Returns</h1><p>Send items back within 30 days.</p>"
    assert attempt(job_id, first) == "ready"
    assert state() == ("ready", "Returns", None, ["Send items back within 30 days."])

    assert attempt(refresh(), FileProblem("page_unreachable")) == "failed"
    assert state() == ("ready", "Returns", "page_unreachable", ["Send items back within 30 days."])

    second = "<title>Refunds</title><h1>Refunds</h1><p>Send items back within 60 days.</p>"
    assert attempt(refresh(), second) == "ready"
    assert state() == ("ready", "Refunds", None, ["Send items back within 60 days."])
    assert fetched == [url] * 3


def test_a_page_on_a_private_address_is_refused(admin: httpx.Client, api: TestClient, workspace: str) -> None:
    document_id, job_id = queued_page(admin, workspace, "http://127.0.0.1/")
    assert post_signed(api, "/v1/jobs", {"job_id": job_id}) == {"outcome": "failed"}
    document = select_one(admin, "documents", document_id)
    assert (document["status"], document["error_code"]) == ("failed", "page_address")


def test_search_finds_a_section_by_meaning_and_by_keyword(admin: httpx.Client, api: TestClient, workspace: str) -> None:
    document_id, job_id = queued_document(admin, workspace, GUIDE_PDF)
    assert post_signed(api, "/v1/jobs", {"job_id": job_id}) == {"outcome": "ready"}

    question = "Can I send a tent back if I change my mind?"
    embedding = post_signed(api, "/v1/embed", {"text": question})["embedding"]
    response = admin.post(
        "/rest/v1/rpc/search_chunks",
        json={
            "p_workspace_id": workspace,
            "p_query_embedding": "[" + ",".join(map(str, embedding)) + "]",
            "p_query_text": question,
            "p_k": 5,
        },
    )
    assert response.status_code == 200, response.text
    [hit] = response.json()
    assert hit["document_id"] == document_id
    assert hit["similarity"] > 0.5
    assert hit["page_start"] == 1
