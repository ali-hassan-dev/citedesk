from __future__ import annotations

import hashlib

import pytest

from ingest.embeddings import Embedder
from ingest.files import FileProblem
from ingest.log import get_logger
from ingest.supabase import SupabaseClient
from ingest.webpage import read_page
from ingest.worker import (
    JOB_BUDGET_SECONDS,
    MAX_FILE_BYTES,
    SECTIONS_PER_BATCH,
    Claim,
    claim_job,
    process_claim,
    run_sweep,
)
from tests.pdfs import make_pdf, page_stream
from tests.support import FAKE_MODEL, RUN_ID, FakeEmbedder, FakeSupabase, claim_row, storage_path
from tests.test_files import PNG, SMALL_PDF

LOG = get_logger()
GUIDE = (
    b"# Returns\n\nYou can return unused items within 30 days of delivery.\n\n"
    b"# Shipping\n\nStandard shipping takes 3 to 5 working days. Express arrives the next day.\n"
)


def claim_for(fake: FakeSupabase, data: bytes | None, extension: str = "md", *, attempt: int = 1) -> Claim:
    path = storage_path(extension)
    if data is not None:
        fake.objects[path] = data
    return Claim.from_row(claim_row(path, attempt=attempt))


def run(client: SupabaseClient, claim: Claim, embedder: Embedder | None = None, **options: object) -> str:
    model = embedder or FakeEmbedder()
    return process_claim(client, claim, LOG, embedder=lambda: model, **options)  # type: ignore[arg-type]


def long_text(sections: int) -> bytes:
    """Markdown with one heading and one 50-word paragraph per section."""
    words = " ".join(["gear"] * 50)
    return "\n\n".join(f"# Part {n}\n\n{words}." for n in range(sections)).encode()


PAGE_URL = "https://example.com/help/returns"
PAGE = """<html><head><title>Returns - Acme Help</title></head><body><nav>Home</nav>
<h1>Returns</h1><p>Unworn items can be returned within 30 days.</p></body></html>"""

# ---------------------------------------------------------------------------
# A whole document in one request
# ---------------------------------------------------------------------------


def test_a_good_file_is_split_embedded_and_made_ready(fake: FakeSupabase, client: SupabaseClient) -> None:
    claim = claim_for(fake, GUIDE)
    embedder = FakeEmbedder()

    assert run(client, claim, embedder) == "ready"

    [begun] = fake.rpc_calls("ingest_begin_indexing")
    assert begun == {
        "p_job_id": claim.job_id,
        "p_lease_id": claim.lease_id,
        "p_content_sha256": hashlib.sha256(GUIDE).hexdigest(),
        "p_size_bytes": len(GUIDE),
        "p_embedding_model": FAKE_MODEL,
        "p_section_count": 1,
        "p_page_count": None,
    }
    # Two tiny headings are merged into one section; the smaller one keeps its title.
    [section] = fake.sections.values()
    assert section["heading"] == "Shipping"
    assert section["content"].startswith("Returns: You can return unused items")
    # The model reads the heading too.
    assert embedder.passages == ["Shipping\n\n" + section["content"]]
    assert fake.rpc_calls("ingest_finish_indexing") == [
        {"p_job_id": claim.job_id, "p_lease_id": claim.lease_id, "p_run_id": RUN_ID}
    ]


def test_embeddings_are_sent_in_pgvector_text_format(fake: FakeSupabase, client: SupabaseClient) -> None:
    run(client, claim_for(fake, GUIDE))
    [saved] = fake.rpc_calls("ingest_save_embeddings")
    vector = saved["p_embeddings"][0]["embedding"]
    assert vector.startswith("[1,0,0,")
    assert vector.endswith("]")
    assert vector.count(",") == 383


def test_a_pdf_reports_its_page_count_and_pages(fake: FakeSupabase, client: SupabaseClient) -> None:
    pdf = make_pdf([["Tents", "Our tents keep you dry."], ["Stoves", "Our stoves boil water fast."]])
    assert run(client, claim_for(fake, pdf, "pdf")) == "ready"
    assert fake.rpc_calls("ingest_begin_indexing")[0]["p_page_count"] == 2
    [section] = fake.sections.values()
    assert (section["page_start"], section["page_end"]) == (1, 2)


def test_the_cpu_time_of_every_attempt_is_recorded(fake: FakeSupabase, client: SupabaseClient) -> None:
    ticks = iter([1.0, 1.25])
    claim = claim_for(fake, GUIDE)
    run(client, claim, cpu_clock=lambda: next(ticks))
    assert fake.rpc_calls("ingest_record_cpu") == [{"p_job_id": claim.job_id, "p_cpu_ms": 250}]


def test_failing_to_record_cpu_time_does_not_change_the_outcome(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.rpc_status["ingest_record_cpu"] = 500
    assert run(client, claim_for(fake, GUIDE)) == "ready"


# ---------------------------------------------------------------------------
# Long documents: batches, the time budget, carrying on
# ---------------------------------------------------------------------------


def test_a_long_document_stops_at_the_budget_and_continues_later(fake: FakeSupabase, client: SupabaseClient) -> None:
    def take_time(sections: int) -> None:
        fake.time += sections * 1.0

    claim = claim_for(fake, long_text(100))
    outcome = run(client, claim, FakeEmbedder(on_embed=take_time), clock=fake.clock)

    assert outcome == "continuing"
    assert fake.rpc_calls("ingest_continue_later") == [{"p_job_id": claim.job_id, "p_lease_id": claim.lease_id}]
    assert fake.rpc_calls("ingest_finish_indexing") == []
    # Batches start until the budget is used: 40 s at 16 s a batch is 3 batches.
    assert len(fake.embeddings) == 3 * SECTIONS_PER_BATCH
    assert len(fake.sections) == 100


def test_the_next_request_carries_on_without_reading_the_file_again(fake: FakeSupabase, client: SupabaseClient) -> None:
    claim = claim_for(fake, long_text(40))
    fake.answer("ingest_indexing_state", [])
    run(client, claim, FakeEmbedder(on_embed=lambda n: setattr(fake, "time", fake.time + 30)), clock=fake.clock)
    assert len(fake.embeddings) == 2 * SECTIONS_PER_BATCH

    del fake.objects[claim.storage_path]  # proves the file isn't downloaded again
    fake.answer(
        "ingest_indexing_state",
        [{"run_id": RUN_ID, "section_count": 40, "sections_saved": 40, "sections_embedded": 32}],
    )
    assert run(client, claim) == "ready"
    assert len(fake.embeddings) == 40
    assert len(fake.rpc_calls("ingest_begin_indexing")) == 1


def test_a_cut_off_phase_1_starts_over(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.answer(
        "ingest_indexing_state",
        [{"run_id": RUN_ID, "section_count": 5, "sections_saved": 2, "sections_embedded": 0}],
    )
    assert run(client, claim_for(fake, GUIDE)) == "ready"
    assert len(fake.rpc_calls("ingest_begin_indexing")) == 1


def test_sections_are_saved_in_batches(fake: FakeSupabase, client: SupabaseClient) -> None:
    run(client, claim_for(fake, long_text(250)), budget_seconds=0)
    assert [len(call["p_sections"]) for call in fake.rpc_calls("ingest_add_sections")] == [100, 100, 50]


# ---------------------------------------------------------------------------
# Outcomes decided by the database
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("outcome", ["duplicate", "failed", "stale"])
def test_a_run_that_does_not_start_saves_no_sections(fake: FakeSupabase, client: SupabaseClient, outcome: str) -> None:
    fake.answer("ingest_begin_indexing", {"outcome": outcome, "error_code": "section_limit"})
    assert run(client, claim_for(fake, GUIDE)) == outcome
    assert fake.rpc_calls("ingest_add_sections") == []


def test_finishing_can_find_a_duplicate(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.answer("ingest_finish_indexing", "duplicate")
    assert run(client, claim_for(fake, GUIDE)) == "duplicate"


@pytest.mark.parametrize("step", ["ingest_add_sections", "ingest_save_embeddings"])
def test_a_lost_lease_while_saving_stops_the_attempt(fake: FakeSupabase, client: SupabaseClient, step: str) -> None:
    fake.answer(step, None)
    assert run(client, claim_for(fake, GUIDE)) == "stale"
    assert fake.rpc_calls("ingest_finish_indexing") == []
    assert fake.rpc_calls("ingest_fail_job") == []


# ---------------------------------------------------------------------------
# File problems fail at once; service problems are retried
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("data", "extension", "code"),
    [
        (PNG, "pdf", "wrong_type"),
        (SMALL_PDF[:20], "pdf", "damaged_file"),
        (SMALL_PDF, "pdf", "unreadable_pdf"),
        (make_pdf([[]]), "pdf", "no_text"),
        (make_pdf([["Secret plans"]], user_password="open sesame"), "pdf", "encrypted_pdf"),
        (b"", "txt", "empty_file"),
        (b"\xff\xfe broken", "md", "not_utf8"),
    ],
)
def test_file_problems_fail_permanently_without_retry(
    fake: FakeSupabase, client: SupabaseClient, data: bytes, extension: str, code: str
) -> None:
    claim = claim_for(fake, data, extension)
    assert run(client, claim) == "failed"
    assert fake.rpc_calls("ingest_fail_job") == [
        {"p_job_id": claim.job_id, "p_lease_id": claim.lease_id, "p_error_code": code, "p_permanent": True}
    ]
    assert fake.rpc_calls("ingest_begin_indexing") == []


def test_a_pdf_with_only_an_owner_password_is_read(fake: FakeSupabase, client: SupabaseClient) -> None:
    pdf = make_pdf([["Printing is restricted, reading is not."]], owner_password="owner only")
    assert run(client, claim_for(fake, pdf, "pdf")) == "ready"


def test_a_missing_file_fails_permanently(fake: FakeSupabase, client: SupabaseClient) -> None:
    assert run(client, claim_for(fake, None)) == "failed"
    assert fake.rpc_calls("ingest_fail_job")[0]["p_error_code"] == "file_missing"


def test_storage_400_not_found_counts_as_missing(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.missing_status = 400
    assert run(client, claim_for(fake, None)) == "failed"
    assert fake.rpc_calls("ingest_fail_job")[0]["p_error_code"] == "file_missing"


def test_files_over_the_size_cap_fail_permanently(fake: FakeSupabase, client: SupabaseClient) -> None:
    claim = claim_for(fake, b"%PDF-" + b"0" * MAX_FILE_BYTES, "pdf")
    assert run(client, claim) == "failed"
    [params] = fake.rpc_calls("ingest_fail_job")
    assert (params["p_error_code"], params["p_permanent"]) == ("too_large", True)


def test_a_file_exactly_at_the_cap_is_downloaded(fake: FakeSupabase, client: SupabaseClient) -> None:
    data = b"%PDF-" + b"0" * (MAX_FILE_BYTES - 12) + b"\n%%EOF\n"
    assert len(data) == MAX_FILE_BYTES
    run(client, claim_for(fake, data, "pdf"))
    # It gets as far as reading: not a PDF inside, but not refused for its size.
    assert fake.rpc_calls("ingest_fail_job")[0]["p_error_code"] == "unreadable_pdf"


def test_storage_errors_are_temporary_and_retried(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.storage_status = 503
    assert run(client, claim_for(fake, GUIDE)) == "retry_scheduled"
    [params] = fake.rpc_calls("ingest_fail_job")
    assert (params["p_error_code"], params["p_permanent"]) == ("storage_unavailable", False)


def test_an_error_while_saving_is_temporary(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.rpc_status["ingest_save_embeddings"] = 500
    assert run(client, claim_for(fake, GUIDE)) == "retry_scheduled"


def test_a_model_that_will_not_load_is_retried(fake: FakeSupabase, client: SupabaseClient) -> None:
    def broken() -> Embedder:
        raise FileNotFoundError("model-int8.onnx")

    claim = claim_for(fake, GUIDE)
    assert process_claim(client, claim, LOG, embedder=broken) == "retry_scheduled"
    [params] = fake.rpc_calls("ingest_fail_job")
    assert (params["p_error_code"], params["p_permanent"]) == ("embedder_unavailable", False)


def test_when_supabase_is_unreachable_the_lease_is_left_to_expire(fake: FakeSupabase, client: SupabaseClient) -> None:
    claim = claim_for(fake, GUIDE)
    fake.down = True
    assert run(client, claim) == "lease_left_to_expire"


def test_a_deleted_document_is_treated_as_finished(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.answer("ingest_fail_job", "stale")
    assert run(client, claim_for(fake, None)) == "stale"


def test_claim_job_returns_none_when_nothing_is_waiting(fake: FakeSupabase, client: SupabaseClient) -> None:
    assert claim_job(client, "3f1c1a52-6a0e-4c56-9c62-2c9d0d6b1a01") is None


def test_huge_page_drawings_are_skipped(fake: FakeSupabase, client: SupabaseClient) -> None:
    huge = page_stream(["Ignored"]) + b"\n" + b"0 0 m\n" * 400_000
    pdf = make_pdf([["Kept page text."], ["Ignored"]], raw_streams={1: huge})
    assert run(client, claim_for(fake, pdf, "pdf")) == "ready"
    [section] = fake.sections.values()
    assert section["content"] == "Kept page text."


# ---------------------------------------------------------------------------
# Web pages
# ---------------------------------------------------------------------------


def page_claim(fake: FakeSupabase, url: str | None = PAGE_URL) -> Claim:
    fake.source_url = url
    return claim_for(fake, None, "html")


def test_a_web_page_is_fetched_read_and_made_ready(fake: FakeSupabase, client: SupabaseClient) -> None:
    claim = page_claim(fake)
    fetched: list[str] = []

    def pages(url: str) -> str:
        fetched.append(url)
        return PAGE

    assert run(client, claim, pages=pages) == "ready"
    assert fetched == [PAGE_URL]
    assert fake.rpc_calls("ingest_source_url") == [claim.lease()]
    [begun] = fake.rpc_calls("ingest_begin_indexing")
    assert begun == {
        **claim.lease(),
        "p_content_sha256": read_page(PAGE, PAGE_URL).sha256,
        "p_size_bytes": None,
        "p_embedding_model": FAKE_MODEL,
        "p_section_count": 1,
        "p_page_count": None,
        "p_document_name": "Returns",
    }
    [section] = fake.sections.values()
    assert section["heading"] == "Returns"
    assert section["content"] == "Unworn items can be returned within 30 days."


def test_a_continued_web_page_is_not_fetched_again(fake: FakeSupabase, client: SupabaseClient) -> None:
    claim = page_claim(fake)
    fake.sections = {0: {"ordinal": 0, "heading": "", "content": "Text."}}
    fake.answer(
        "ingest_indexing_state",
        [{"run_id": RUN_ID, "section_count": 1, "sections_saved": 1, "sections_embedded": 0}],
    )

    def pages(_url: str) -> str:
        raise AssertionError("The page was already read.")

    assert run(client, claim, pages=pages) == "ready"


def test_a_page_that_cannot_be_fetched_fails_at_once_with_the_reason(
    fake: FakeSupabase, client: SupabaseClient
) -> None:
    def pages(_url: str) -> str:
        raise FileProblem("page_not_found")

    assert run(client, page_claim(fake), pages=pages) == "failed"
    [failed] = fake.rpc_calls("ingest_fail_job")
    assert (failed["p_error_code"], failed["p_permanent"]) == ("page_not_found", True)
    assert fake.rpc_calls("ingest_begin_indexing") == []


def test_a_page_without_text_fails_with_its_own_reason(fake: FakeSupabase, client: SupabaseClient) -> None:
    assert run(client, page_claim(fake), pages=lambda _url: "<script>app()</script>") == "failed"
    assert fake.rpc_calls("ingest_fail_job")[0]["p_error_code"] == "page_no_text"


def test_a_page_deleted_before_the_fetch_is_left_alone(fake: FakeSupabase, client: SupabaseClient) -> None:
    assert run(client, page_claim(fake, None), pages=lambda _url: PAGE) == "stale"
    assert fake.rpc_calls("ingest_fail_job") == []


def test_private_addresses_are_refused_without_any_setting(fake: FakeSupabase, client: SupabaseClient) -> None:
    # No fetcher given, so this is the real one with its real rules.
    assert run(client, page_claim(fake, "http://169.254.169.254/latest/meta-data/")) == "failed"
    assert fake.rpc_calls("ingest_fail_job")[0]["p_error_code"] == "page_address"


def test_the_address_of_a_page_is_never_logged(
    fake: FakeSupabase, client: SupabaseClient, capsys: pytest.CaptureFixture[str]
) -> None:
    run(client, page_claim(fake, "http://10.0.0.1/?token=private-link"))
    captured = capsys.readouterr()
    assert "private-link" not in captured.out + captured.err


# ---------------------------------------------------------------------------
# The sweep
# ---------------------------------------------------------------------------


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
    fake.objects[good] = b"Hello there, this is a help article."
    fake.answer("ingest_claim_due_jobs", [claim_row(good)], [])

    summary = run_sweep(client, LOG, budget_seconds=50, clock=fake.clock, embedder=FakeEmbedder)

    assert [name for name, _ in fake.calls][:1] == ["ingest_housekeeping"]
    assert fake.removed == old_files
    assert not any(path in fake.objects for path in old_files)
    assert fake.rpc_calls("ingest_finish_cleanup") == [{"p_ids": [1, 2]}]
    assert fake.rpc_calls("ingest_finish_indexing") != []
    assert summary["files_removed"] == 2
    assert summary["jobs_processed"] == 1
    assert summary["out_of_time"] is False


def test_sweep_keeps_cleanup_rows_when_storage_fails(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.answer("ingest_take_cleanup_batch", [{"id": 7, "bucket_id": "documents", "object_path": storage_path()}])
    fake.storage_status = 503
    summary = run_sweep(client, LOG, budget_seconds=50, clock=fake.clock, embedder=FakeEmbedder)
    assert fake.rpc_calls("ingest_finish_cleanup") == []
    assert summary["files_removed"] == 0


def test_sweep_starts_jobs_only_while_enough_time_is_left(fake: FakeSupabase, client: SupabaseClient) -> None:
    rows = []
    for _ in range(8):
        path = storage_path("txt")
        fake.objects[path] = b"Hello there, this is a help article."
        rows.append([claim_row(path)])
    fake.answer("ingest_claim_due_jobs", *rows)
    fake.seconds_per_download = 10

    summary = run_sweep(client, LOG, budget_seconds=50, clock=fake.clock, embedder=FakeEmbedder)

    # Jobs start at 0, 10, 20 and 30 s. At 40 s only 10 s are left, under the 20 s minimum.
    assert summary["jobs_processed"] == 4
    assert summary["out_of_time"] is True
    assert len(fake.rpc_calls("ingest_claim_due_jobs")) == 4


def test_a_job_in_the_sweep_gets_only_the_time_that_is_left(fake: FakeSupabase, client: SupabaseClient) -> None:
    path = storage_path("md")
    fake.objects[path] = long_text(100)
    fake.answer("ingest_claim_due_jobs", [claim_row(path)], [])
    fake.time = 0
    fake.seconds_per_download = 25

    def take_time(sections: int) -> None:
        fake.time += sections * 0.5

    run_sweep(client, LOG, budget_seconds=50, clock=fake.clock, embedder=lambda: FakeEmbedder(on_embed=take_time))

    # Claimed at 0 s with 50 s left, so its budget is 40 s; the download took 25.
    assert fake.time <= JOB_BUDGET_SECONDS + SECTIONS_PER_BATCH * 0.5
    assert fake.rpc_calls("ingest_continue_later") != []


def test_sweep_survives_supabase_being_down(fake: FakeSupabase, client: SupabaseClient) -> None:
    fake.down = True
    summary = run_sweep(client, LOG, budget_seconds=50, clock=fake.clock, embedder=FakeEmbedder)
    assert summary == {"files_removed": 0, "jobs_processed": 0, "out_of_time": False}
