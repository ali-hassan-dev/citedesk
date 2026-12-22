"""Processes ingestion jobs: download, check, read, split into sections, embed.

Indexing runs in two phases, so a long document never needs a long request:

  Phase 1  Download and check the file or web page, read its text, split it
           into sections, and save them with empty embeddings under a new run.
  Phase 2  Embed waiting sections in batches, saving each batch, until about
           JOB_BUDGET_SECONDS have passed. If sections are still waiting, the
           job goes back in the queue and the database rings the doorbell for
           the next request at once. When none are left, the document switches
           to the new run in one step.

Every write goes through an ingest_* SQL function that takes the job's
lease_id, so an attempt can only change the job it claimed. If a request is
cut off halfway, the lease runs out after 5 minutes and the sweep picks the
job up again, carrying on from the last saved batch.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from ingest.chunking import Section, section_text, split_sections
from ingest.embeddings import Embedder, get_embedder
from ingest.extract import Paragraph, extract
from ingest.fetch import fetch_page
from ingest.files import FileProblem, check_file
from ingest.supabase import BUCKET, MAX_REMOVE_BATCH, ObjectMissing, ObjectTooLarge, SupabaseClient, SupabaseError
from ingest.webpage import read_page

MAX_FILE_BYTES = 10 * 1024 * 1024
# Embedding stops starting new batches after this long. Vercel stops a
# request at 60 s; one batch plus the final writes fit in what's left.
JOB_BUDGET_SECONDS = 40.0
SECTIONS_PER_SAVE = 100
SECTIONS_PER_BATCH = 16
# The sweep only starts a job with this much of its budget left, so phase 1
# (reading a long PDF takes a while) and a first batch fit in the request.
MIN_SECONDS_TO_START_JOB = 20.0

Clock = Callable[[], float]
EmbedderFactory = Callable[[], Embedder]
PageFetcher = Callable[[str], str]


class _Stale(Exception):
    """The lease ran out or the document was deleted: another attempt owns the job."""


class _NotStarted(Exception):
    """Phase 1 ended without a run: a duplicate, a section limit, or stale."""

    def __init__(self, outcome: str) -> None:
        super().__init__(outcome)
        self.outcome = outcome


class _EmbedderUnavailable(Exception):
    """The model couldn't be loaded. A service problem, so worth another try."""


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

    def lease(self) -> dict[str, str]:
        return {"p_job_id": self.job_id, "p_lease_id": self.lease_id}


@dataclass(frozen=True, slots=True)
class _Source:
    """What phase 1 read, from a file or a web page."""

    paragraphs: list[Paragraph]
    sha256: str
    # Empty for a web page: nothing is stored, so it uses no storage.
    size_bytes: int | None = None
    page_count: int | None = None
    # A web page's title. A file keeps the name it was uploaded with.
    name: str | None = None


@dataclass(slots=True)
class _Progress:
    """What one request did, for the log line."""

    phase_1: bool = False
    sections: int | None = None
    embedded_now: int = 0


def claim_job(client: SupabaseClient, job_id: str) -> Claim | None:
    rows = client.rpc("ingest_claim_job", {"p_job_id": job_id})
    return Claim.from_row(rows[0]) if rows else None


def claim_next_due_job(client: SupabaseClient) -> Claim | None:
    rows = client.rpc("ingest_claim_due_jobs", {"p_max_jobs": 1})
    return Claim.from_row(rows[0]) if rows else None


def process_claim(
    client: SupabaseClient,
    claim: Claim,
    log: logging.Logger,
    *,
    embedder: EmbedderFactory = get_embedder,
    pages: PageFetcher = fetch_page,
    budget_seconds: float = JOB_BUDGET_SECONDS,
    clock: Clock = time.monotonic,
    cpu_clock: Clock = time.process_time,
) -> str:
    """Run one request's worth of work on a claimed job and return the outcome.

    Outcomes: "ready", "duplicate", "continuing" (more sections wait for the
    next request), "failed", "retry_scheduled", "stale" (the document was
    deleted or a newer attempt owns the job) or "lease_left_to_expire"
    (Supabase couldn't be reached to record the result).
    """
    started = clock()
    cpu_started = cpu_clock()
    progress = _Progress()
    error_code: str | None = None
    try:
        outcome = _index(client, claim, embedder, pages, started + budget_seconds, clock, progress)
    except _Stale:
        outcome = "stale"
    except _NotStarted as ended:
        outcome = ended.outcome
    except ObjectMissing:
        error_code = "file_missing"
        outcome = _fail(client, claim, error_code, permanent=True, log=log)
    except ObjectTooLarge:
        error_code = "too_large"
        outcome = _fail(client, claim, error_code, permanent=True, log=log)
    except FileProblem as problem:
        error_code = problem.code
        outcome = _fail(client, claim, error_code, permanent=True, log=log)
    except _EmbedderUnavailable as error:
        error_code = "embedder_unavailable"
        log.error("Could not load the embedding model", extra={**claim.log_fields(), "error": str(error.__cause__)})
        outcome = _fail(client, claim, error_code, permanent=False, log=log)
    except SupabaseError as error:
        error_code = "storage_unavailable"
        log.warning("Attempt hit a temporary error", extra={**claim.log_fields(), "error": str(error)})
        outcome = _fail(client, claim, error_code, permanent=False, log=log)

    cpu_ms = round((cpu_clock() - cpu_started) * 1000)
    _record_cpu(client, claim, cpu_ms, log)
    log.info(
        "Job attempt finished",
        extra={
            **claim.log_fields(),
            "outcome": outcome,
            "error_code": error_code,
            "duration_ms": round((clock() - started) * 1000),
            "cpu_ms": cpu_ms,
            "phase_1": progress.phase_1,
            "sections": progress.sections,
            "embedded_now": progress.embedded_now,
        },
    )
    return outcome


def _index(
    client: SupabaseClient,
    claim: Claim,
    embedder_factory: EmbedderFactory,
    pages: PageFetcher,
    deadline: float,
    clock: Clock,
    progress: _Progress,
) -> str:
    embedder = _load(embedder_factory)
    state = client.rpc("ingest_indexing_state", claim.lease())
    run = state[0] if state else None

    if run is None or run["sections_saved"] < run["section_count"]:
        # No run yet, or phase 1 was cut off: phase 1 is cheap, so start it over.
        progress.phase_1 = True
        run_id, progress.sections = _phase_1(client, claim, embedder, pages)
    else:
        run_id = str(run["run_id"])
        progress.sections = int(run["section_count"])

    while clock() < deadline:
        pending = client.rpc(
            "ingest_pending_sections", {**claim.lease(), "p_run_id": run_id, "p_limit": SECTIONS_PER_BATCH}
        )
        if not pending:
            return str(client.rpc("ingest_finish_indexing", {**claim.lease(), "p_run_id": run_id}))
        vectors = embedder.embed_passages([section_text(row["heading"], row["content"]) for row in pending])
        saved = client.rpc(
            "ingest_save_embeddings",
            {
                **claim.lease(),
                "p_run_id": run_id,
                "p_embeddings": [
                    {"ordinal": row["ordinal"], "embedding": _halfvec_text(vector)}
                    for row, vector in zip(pending, vectors, strict=True)
                ],
            },
        )
        if saved is None:
            raise _Stale
        progress.embedded_now += len(pending)

    return str(client.rpc("ingest_continue_later", claim.lease()))


def _phase_1(client: SupabaseClient, claim: Claim, embedder: Embedder, pages: PageFetcher) -> tuple[str, int]:
    """Read and split the document, open a run and save its sections.

    Returns the run id and section count. Raises _NotStarted with the outcome
    when the run didn't start ("duplicate", "failed", "stale").
    """
    source = _read_web_page(client, claim, pages) if claim.extension == "html" else _read_file(client, claim)
    sections = split_sections(source.paragraphs, embedder.count_tokens)
    if not sections:
        raise FileProblem({"pdf": "no_text", "html": "page_no_text"}.get(claim.extension, "empty_file"))

    request: dict[str, object] = {
        **claim.lease(),
        "p_content_sha256": source.sha256,
        "p_size_bytes": source.size_bytes,
        "p_embedding_model": embedder.model_id,
        "p_section_count": len(sections),
        "p_page_count": source.page_count,
    }
    if source.name is not None:
        request["p_document_name"] = source.name
    begun = client.rpc("ingest_begin_indexing", request)
    if begun["outcome"] != "started":
        raise _NotStarted(str(begun["outcome"]))

    run_id = str(begun["run_id"])
    for batch in _batches(sections, SECTIONS_PER_SAVE):
        saved = client.rpc(
            "ingest_add_sections", {**claim.lease(), "p_run_id": run_id, "p_sections": [s.as_row() for s in batch]}
        )
        if saved is None:
            raise _Stale
    return run_id, len(sections)


def _read_file(client: SupabaseClient, claim: Claim) -> _Source:
    download = client.download(claim.storage_path, MAX_FILE_BYTES)
    check_file(download.data, claim.extension)
    extracted = extract(download.data, claim.extension)
    return _Source(extracted.paragraphs, download.sha256, len(download.data), extracted.page_count)


def _read_web_page(client: SupabaseClient, claim: Claim, pages: PageFetcher) -> _Source:
    # The address comes from the database, through the lease. The request that
    # started this job only ever carries a job id.
    url = client.rpc("ingest_source_url", claim.lease())
    if url is None:
        raise _Stale
    page = read_page(pages(str(url)), str(url))
    return _Source(page.paragraphs, page.sha256, name=page.title)


def _load(factory: EmbedderFactory) -> Embedder:
    try:
        return factory()
    except Exception as error:  # a missing or damaged model file, or no ONNX Runtime
        raise _EmbedderUnavailable from error


def _batches(sections: Sequence[Section], size: int) -> list[Sequence[Section]]:
    return [sections[i : i + size] for i in range(0, len(sections), size)]


def _halfvec_text(vector: Sequence[float]) -> str:
    """pgvector's text format. Six significant digits is more than halfvec keeps."""
    return "[" + ",".join(f"{x:.6g}" for x in vector) + "]"


def _record_cpu(client: SupabaseClient, claim: Claim, cpu_ms: int, log: logging.Logger) -> None:
    try:
        client.rpc("ingest_record_cpu", {"p_job_id": claim.job_id, "p_cpu_ms": cpu_ms})
    except SupabaseError as error:
        log.warning("Could not record CPU time", extra={**claim.log_fields(), "error": str(error)})


def _fail(client: SupabaseClient, claim: Claim, code: str, *, permanent: bool, log: logging.Logger) -> str:
    try:
        return str(
            client.rpc(
                "ingest_fail_job",
                {**claim.lease(), "p_error_code": code, "p_permanent": permanent},
            )
        )
    except SupabaseError as error:
        # The lease runs out in 5 minutes and the sweep tries again.
        log.error("Could not record a failed attempt", extra={**claim.log_fields(), "error": str(error)})
        return "lease_left_to_expire"


def run_sweep(
    client: SupabaseClient,
    log: logging.Logger,
    budget_seconds: float,
    clock: Clock = time.monotonic,
    *,
    embedder: EmbedderFactory = get_embedder,
    pages: PageFetcher = fetch_page,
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
    out_of_time = clock() >= deadline
    try:
        while not out_of_time:
            if deadline - clock() < MIN_SECONDS_TO_START_JOB:
                out_of_time = True
                break
            claim = claim_next_due_job(client)
            if claim is None:
                break
            process_claim(
                client,
                claim,
                log,
                embedder=embedder,
                pages=pages,
                budget_seconds=min(JOB_BUDGET_SECONDS, deadline - clock()),
                clock=clock,
            )
            jobs_processed += 1
    except SupabaseError as error:
        log.error("Claiming due jobs failed", extra={"error": str(error)})
    summary["jobs_processed"] = jobs_processed
    summary["out_of_time"] = out_of_time

    log.info("Sweep finished", extra={"files_removed": files_removed, "jobs_processed": jobs_processed})
    return summary
