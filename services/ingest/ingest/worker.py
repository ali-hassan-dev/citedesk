"""Processes ingestion jobs: download, check, then complete or fail.

Every write goes through an ingest_* SQL function that takes the job's
lease_id, so an attempt can only finish the job it claimed. If a request is
cut off halfway, the lease runs out after 5 minutes and the sweep picks the
job up again.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from ingest.files import FileProblem, check_file
from ingest.supabase import BUCKET, MAX_REMOVE_BATCH, ObjectMissing, ObjectTooLarge, SupabaseClient, SupabaseError

MAX_FILE_BYTES = 10 * 1024 * 1024

Clock = Callable[[], float]


@dataclass(frozen=True, slots=True)
class Claim:
    job_id: str
    lease_id: str
    attempt: int
    document_id: str
    workspace_id: str
    storage_path: str
    extension: str

    @classmethod
    def from_row(cls, row: Mapping[str, Any]) -> Claim:
        return cls(
            job_id=str(row["job_id"]),
            lease_id=str(row["lease_id"]),
            attempt=int(row["attempt"]),
            document_id=str(row["document_id"]),
            workspace_id=str(row["workspace_id"]),
            storage_path=str(row["storage_path"]),
            extension=str(row["extension"]),
        )

    def log_fields(self) -> dict[str, object]:
        return {
            "job_id": self.job_id,
            "document_id": self.document_id,
            "workspace_id": self.workspace_id,
            "attempt": self.attempt,
        }


def claim_job(client: SupabaseClient, job_id: str) -> Claim | None:
    rows = client.rpc("ingest_claim_job", {"p_job_id": job_id})
    return Claim.from_row(rows[0]) if rows else None


def claim_next_due_job(client: SupabaseClient) -> Claim | None:
    rows = client.rpc("ingest_claim_due_jobs", {"p_max_jobs": 1})
    return Claim.from_row(rows[0]) if rows else None


def process_claim(client: SupabaseClient, claim: Claim, log: logging.Logger, clock: Clock = time.monotonic) -> str:
    """Run one attempt and return its outcome.

    Outcomes: "ready", "duplicate", "failed", "retry_scheduled", "stale"
    (the document was deleted or a newer attempt owns the job) or
    "lease_left_to_expire" (Supabase couldn't be reached to record the result).
    """
    started = clock()
    error_code: str | None = None
    try:
        download = client.download(claim.storage_path, MAX_FILE_BYTES)
        check_file(download.data, claim.extension)
        outcome = str(
            client.rpc(
                "ingest_complete_job",
                {
                    "p_job_id": claim.job_id,
                    "p_lease_id": claim.lease_id,
                    "p_content_sha256": download.sha256,
                    "p_size_bytes": len(download.data),
                },
            )
        )
    except ObjectMissing:
        error_code = "file_missing"
        outcome = _fail(client, claim, error_code, permanent=True, log=log)
    except ObjectTooLarge:
        error_code = "too_large"
        outcome = _fail(client, claim, error_code, permanent=True, log=log)
    except FileProblem as problem:
        error_code = problem.code
        outcome = _fail(client, claim, error_code, permanent=True, log=log)
    except SupabaseError as error:
        error_code = "storage_unavailable"
        log.warning("Attempt hit a temporary error", extra={**claim.log_fields(), "error": str(error)})
        outcome = _fail(client, claim, error_code, permanent=False, log=log)

    log.info(
        "Job attempt finished",
        extra={
            **claim.log_fields(),
            "outcome": outcome,
            "error_code": error_code,
            "duration_ms": round((clock() - started) * 1000),
        },
    )
    return outcome


def _fail(client: SupabaseClient, claim: Claim, code: str, *, permanent: bool, log: logging.Logger) -> str:
    try:
        return str(
            client.rpc(
                "ingest_fail_job",
                {
                    "p_job_id": claim.job_id,
                    "p_lease_id": claim.lease_id,
                    "p_error_code": code,
                    "p_permanent": permanent,
                },
            )
        )
    except SupabaseError as error:
        # The lease runs out in 5 minutes and the sweep tries again.
        log.error("Could not record a failed attempt", extra={**claim.log_fields(), "error": str(error)})
        return "lease_left_to_expire"


def run_sweep(
    client: SupabaseClient, log: logging.Logger, budget_seconds: float, clock: Clock = time.monotonic
) -> dict[str, object]:
    """Do everything that is due, one item at a time, until the time budget is used.

    Order: housekeeping (expire stuck uploads, end exhausted jobs), then file
    cleanup, then due jobs. Whatever is left waits for the next sweep.
    """
    deadline = clock() + budget_seconds
    summary: dict[str, object] = {"files_removed": 0, "jobs_processed": 0, "out_of_time": False}

    try:
        summary["housekeeping"] = client.rpc("ingest_housekeeping")
    except SupabaseError as error:
        log.error("Housekeeping failed", extra={"error": str(error)})

    files_removed = 0
    try:
        while clock() < deadline:
            batch = client.rpc("ingest_take_cleanup_batch", {"p_limit": MAX_REMOVE_BATCH})
            if not batch:
                break
            paths = [str(row["object_path"]) for row in batch if row["bucket_id"] == BUCKET]
            client.remove(paths)
            client.rpc("ingest_finish_cleanup", {"p_ids": [row["id"] for row in batch]})
            files_removed += len(paths)
    except SupabaseError as error:
        log.error("File cleanup failed", extra={"error": str(error)})
    summary["files_removed"] = files_removed

    jobs_processed = 0
    try:
        while clock() < deadline:
            claim = claim_next_due_job(client)
            if claim is None:
                break
            process_claim(client, claim, log, clock)
            jobs_processed += 1
    except SupabaseError as error:
        log.error("Claiming due jobs failed", extra={"error": str(error)})
    summary["jobs_processed"] = jobs_processed
    summary["out_of_time"] = clock() >= deadline

    log.info("Sweep finished", extra={"files_removed": files_removed, "jobs_processed": jobs_processed})
    return summary
