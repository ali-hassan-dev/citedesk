"""The retrieval eval's own pieces: PDF sources, question files and scoring."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from evals.corpus import Question, contains, load_questions, pdf_from_source
from evals.metrics import Score, percentile, rank_of, score, summarize
from ingest.extract import extract

SOURCE = """title: Tent care manual
# Pitching

Stake out the corners first, then raise the poles and clip the inner tent to them. Keep the fly taut so rain runs
off instead of pooling, and check the guy lines again after the first hour.

=== page ===
# Cleaning

Wash the tent by hand in cool water with a mild soap, never in a machine, because the drum tears seams and strips the
waterproof coating from the floor.

=== page ===
# Storage

Store the tent loosely in a cool, dry cupboard rather than in its stuff sack, so the fabric and the coating last
longer between trips.
"""


def test_a_pdf_source_becomes_a_pdf_with_its_headings_and_pages() -> None:
    extracted = extract(pdf_from_source(SOURCE), "pdf")

    assert extracted.page_count == 3
    by_heading = {p.headings[-1]: p for p in extracted.paragraphs if p.headings}
    assert by_heading["Pitching"].text.startswith("Stake out the corners first")
    assert (by_heading["Cleaning"].page, by_heading["Storage"].page) == (2, 3)
    text = " ".join(p.text for p in extracted.paragraphs)
    # The running header and the page numbers repeat on every page, so the reader drops them.
    assert "Larchwood Outdoor |" not in text
    assert "of 3" not in text


def test_a_pdf_source_needs_a_title() -> None:
    with pytest.raises(ValueError, match="title"):
        pdf_from_source("# Heading\n\nText")


def test_phrases_match_regardless_of_case_and_spacing() -> None:
    assert contains("Refunds are issued\nwithin  5 business days.", "issued within 5 business days")
    assert contains("REFUNDS", "refunds")
    assert not contains("Refunds are issued", "within 5 days")


def write_questions(tmp_path: Path, items: list[dict[str, object]]) -> Path:
    path = tmp_path / "questions.json"
    path.write_text(json.dumps(items), encoding="utf-8")
    return path


def test_question_files_are_checked(tmp_path: Path) -> None:
    good: dict[str, object] = {"id": "para-01", "type": "paraphrase", "question": "q", "expect": ["a phrase"]}
    assert load_questions(write_questions(tmp_path, [good]))[0].expect == ("a phrase",)

    with pytest.raises(ValueError, match="unknown type"):
        load_questions(write_questions(tmp_path, [{**good, "type": "vague"}]))
    with pytest.raises(ValueError, match="no expected phrases"):
        load_questions(write_questions(tmp_path, [{**good, "expect": []}]))
    with pytest.raises(ValueError, match="no expected phrases"):
        load_questions(write_questions(tmp_path, [{**good, "type": "out_of_scope"}]))
    with pytest.raises(ValueError, match="unique"):
        load_questions(write_questions(tmp_path, [good, good]))


def test_the_repository_question_file_loads() -> None:
    questions = load_questions()
    assert len(questions) == 60
    assert {q.type for q in questions} == {"paraphrase", "exact", "typo", "multi", "out_of_scope"}


RESULTS = ["Shipping\nOrders ship in 2 days.", "Returns\nRefunds take 5 days.", "Repairs\nWe fix tears."]


def test_rank_is_the_first_result_with_the_phrase() -> None:
    assert rank_of("refunds take", RESULTS) == 2
    assert rank_of("gift cards", RESULTS) is None


def test_a_question_scores_by_the_rank_of_its_answer() -> None:
    single = Question("q1", "paraphrase", "?", ("refunds take",))
    assert score(single, RESULTS) == Score(hit=True, reciprocal_rank=0.5)
    assert score(single, ["x"] * 5 + RESULTS) == Score(hit=False, reciprocal_rank=1 / 7)
    assert score(single, ["x"]) == Score(hit=False, reciprocal_rank=0.0)


def test_a_question_with_two_answering_passages_counts_the_first_found() -> None:
    either = Question("e1", "exact", "?", ("gift cards", "we fix tears"))
    assert score(either, RESULTS) == Score(hit=True, reciprocal_rank=1 / 3)


def test_a_multi_section_question_needs_every_answer_in_the_top_5() -> None:
    both = Question("m1", "multi", "?", ("ship in 2 days", "we fix tears"))
    assert score(both, RESULTS) == Score(hit=True, reciprocal_rank=(1 + 1 / 3) / 2)
    one_missing = Question("m2", "multi", "?", ("ship in 2 days", "gift cards"))
    assert score(one_missing, RESULTS) == Score(hit=False, reciprocal_rank=0.5)


def test_summaries_group_by_type_and_leave_out_unanswerable_questions() -> None:
    questions = [
        Question("p1", "paraphrase", "?", ("a",)),
        Question("p2", "paraphrase", "?", ("a",)),
        Question("e1", "exact", "?", ("a",)),
        Question("o1", "out_of_scope", "?", ()),
    ]
    scores = [Score(True, 1.0), Score(False, 0.0), Score(True, 0.5), Score(False, 0.0)]
    summary = summarize(questions, scores)

    assert (summary["paraphrase"].hit_at_5, summary["paraphrase"].mrr, summary["paraphrase"].count) == (0.5, 0.5, 2)
    assert summary["exact"].mrr == 0.5
    assert summary["typo"].count == 0
    assert summary["all"].count == 3
    assert summary["all"].hit_at_5 == pytest.approx(2 / 3)


def test_percentiles_pick_a_measured_value() -> None:
    values = [float(v) for v in range(1, 101)]
    assert percentile(values, 0.5) == 50
    assert percentile(values, 0.95) == 95
    assert percentile([7.0], 0.95) == 7
    assert percentile([], 0.5) == 0
