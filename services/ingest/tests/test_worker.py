from __future__ import annotations

import hashlib

import pytest

from ingest.log import get_logger
from ingest.supabase import SupabaseClient
from ingest.worker import MAX_FILE_BYTES, Claim, claim_job, process_claim, run_sweep
from tests.support import FakeSupabase, claim_row, storage_path
from tests.test_files import PNG, SMALL_PDF

LOG = get_logger()


def claim_for(fake: FakeSupabase, data: bytes | None, extension: str = "pdf", *, attempt: int = 1) -> Claim:
    path = storage_path(extension)
    if data is not None:
        fake.objects[path] = data
    return Claim.from_row(claim_row(path, attempt=attempt))


def test_a_good_file_completes_with_its_hash_and_size(fake: FakeSupabase, client: SupabaseClient) -> None:
    claim = claim_for(fake, SMALL_PDF)
    assert process_claim(client, claim, LOG) == "ready"
    [params] = fake.rpc_calls("ingest_complete_job")
    assert params == {
        "p_job_id": claim.job_id,
        "p_lease_id": claim.lease_id,
        "p_content_sha256": hashlib.sha256(SMALL_PDF).hexdigest(),
        "p_size_bytes": len(SMALL_PDF),
    }


def test_duplicate_outcome_is_passed_through(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.answer("ingest_complete_job", "duplicate")
    assert process_claim(client, claim_for(fake, SMALL_PDF), LOG) == "duplicate"


@pytest.mark.parametrize(
    ("data", "extension", "code"),
    [
        (PNG, "pdf", "wrong_type"),
        (SMALL_PDF[:20], "pdf", "damaged_file"),
        (b"", "txt", "empty_file"),
        (b"\xff\xfe broken", "md", "not_utf8"),
    ],
)
def test_file_problems_fail_permanently_without_retry(
    fake: FakeSupabase, client: SupabaseClient, data: bytes, extension: str, code: str
) -> None:
    claim = claim_for(fake, data, extension)
    assert process_claim(client, claim, LOG) == "failed"
    assert fake.rpc_calls("ingest_fail_job") == [
        {"p_job_id": claim.job_id, "p_lease_id": claim.lease_id, "p_error_code": code, "p_permanent": True}
    ]
    assert fake.rpc_calls("ingest_complete_job") == []


def test_a_missing_file_fails_permanently(fake: FakeSupabase, client: SupabaseClient) -> None:
    assert process_claim(client, claim_for(fake, None), LOG) == "failed"
    assert fake.rpc_calls("ingest_fail_job")[0]["p_error_code"] == "file_missing"


def test_storage_400_not_found_counts_as_missing(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.missing_status = 400
    assert process_claim(client, claim_for(fake, None), LOG) == "failed"
    assert fake.rpc_calls("ingest_fail_job")[0]["p_error_code"] == "file_missing"


def test_files_over_the_size_cap_fail_permanently(fake: FakeSupabase, client: SupabaseClient) -> None:
    claim = claim_for(fake, b"%PDF-" + b"0" * MAX_FILE_BYTES)
    assert process_claim(client, claim, LOG) == "failed"
    [params] = fake.rpc_calls("ingest_fail_job")
    assert (params["p_error_code"], params["p_permanent"]) == ("too_large", True)


def test_a_file_exactly_at_the_cap_is_accepted(fake: FakeSupabase, client: SupabaseClient) -> None:
    data = b"%PDF-" + b"0" * (MAX_FILE_BYTES - 12) + b"\n%%EOF\n"
    assert len(data) == MAX_FILE_BYTES
    assert process_claim(client, claim_for(fake, data), LOG) == "ready"


def test_storage_errors_are_temporary_and_retried(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.storage_status = 503
    assert process_claim(client, claim_for(fake, SMALL_PDF), LOG) == "retry_scheduled"
    [params] = fake.rpc_calls("ingest_fail_job")
    assert (params["p_error_code"], params["p_permanent"]) == ("storage_unavailable", False)


def test_an_error_while_completing_is_temporary(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.rpc_status["ingest_complete_job"] = 500
    assert process_claim(client, claim_for(fake, SMALL_PDF), LOG) == "retry_scheduled"


def test_when_supabase_is_unreachable_the_lease_is_left_to_expire(fake: FakeSupabase, client: SupabaseClient) -> None:
    claim = claim_for(fake, SMALL_PDF)
    fake.down = True
    assert process_claim(client, claim, LOG) == "lease_left_to_expire"


def test_a_deleted_document_is_treated_as_finished(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.answer("ingest_fail_job", "stale")
    assert process_claim(client, claim_for(fake, None), LOG) == "stale"


def test_claim_job_returns_none_when_nothing_is_waiting(fake: FakeSupabase, client: SupabaseClient) -> None:
    assert claim_job(client, "3f1c1a52-6a0e-4c56-9c62-2c9d0d6b1a01") is None


def test_sweep_runs_housekeeping_cleanup_then_due_jobs(fake: FakeSupabase, client: SupabaseClient) -> None:
    old_files = [storage_path("pdf"), storage_path("md")]
    for path in old_files:
        fake.objects[path] = b"old"
    fake.answer(
        "ingest_take_cleanup_batch",
        [
            {"id": 1, "bucket_id": "documents", "object_path": old_files[0]},
            {"id": 2, "bucket_id": "documents", "object_path": old_files[1]},
        ],
        [],
    )
    good = storage_path("txt")
    fake.objects[good] = b"Hello"
    fake.answer("ingest_claim_due_jobs", [claim_row(good)], [])

    summary = run_sweep(client, LOG, budget_seconds=50, clock=fake.clock)

    assert [name for name, _ in fake.calls][:1] == ["ingest_housekeeping"]
    assert fake.removed == old_files
    assert not any(path in fake.objects for path in old_files)
    assert fake.rpc_calls("ingest_finish_cleanup") == [{"p_ids": [1, 2]}]
    assert summary["files_removed"] == 2
    assert summary["jobs_processed"] == 1
    assert summary["out_of_time"] is False


def test_sweep_keeps_cleanup_rows_when_storage_fails(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.answer("ingest_take_cleanup_batch", [{"id": 7, "bucket_id": "documents", "object_path": storage_path()}])
    fake.storage_status = 503
    summary = run_sweep(client, LOG, budget_seconds=50, clock=fake.clock)
    assert fake.rpc_calls("ingest_finish_cleanup") == []
    assert summary["files_removed"] == 0


def test_sweep_stops_when_its_time_budget_is_used(fake: FakeSupabase, client: SupabaseClient) -> None:
    rows = []
    for _ in range(8):
        path = storage_path("txt")
        fake.objects[path] = b"Hello"
        rows.append([claim_row(path)])
    fake.answer("ingest_claim_due_jobs", *rows)
    fake.seconds_per_download = 10

    summary = run_sweep(client, LOG, budget_seconds=50, clock=fake.clock)

    assert summary["jobs_processed"] == 5
    assert summary["out_of_time"] is True
    assert len(fake.rpc_calls("ingest_claim_due_jobs")) == 5


def test_sweep_survives_supabase_being_down(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.down = True
    summary = run_sweep(client, LOG, budget_seconds=50, clock=fake.clock)
    assert summary == {"files_removed": 0, "jobs_processed": 0, "out_of_time": False}
