"""The retrieval eval's own pieces: PDF sources, question files and scoring."""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

import pytest

from evals.corpus import BLIND_FILE, HOLDOUT_FILE, Question, contains, load_questions, pdf_from_source
from evals.metrics import HIT_AT, Score, percentile, rank_of, score, summarize
from evals.rerank import reorder
from evals.run import HIT_METRIC, allowed_drop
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
    with pytest.raises(ValueError, match="no expected phrases"):
        load_questions(write_questions(tmp_path, [{**good, "type": "near_miss"}]))
    with pytest.raises(ValueError, match="standalone"):
        load_questions(write_questions(tmp_path, [{**good, "type": "follow_up"}]))
    with pytest.raises(ValueError, match="standalone"):
        load_questions(write_questions(tmp_path, [{**good, "standalone": "q in full"}]))
    with pytest.raises(ValueError, match="unique"):
        load_questions(write_questions(tmp_path, [good, good]))


def test_a_follow_up_is_searched_in_its_standalone_version(tmp_path: Path) -> None:
    item: dict[str, object] = {
        "id": "f1",
        "type": "follow_up",
        "question": "What about tents?",
        "expect": ["a phrase"],
        "standalone": "How long is the warranty on tents?",
    }
    follow_up = load_questions(write_questions(tmp_path, [item]))[0]
    assert follow_up.search_text == "How long is the warranty on tents?"
    assert Question("p1", "paraphrase", "How much is it?", ("a",)).search_text == "How much is it?"


def test_the_repository_question_files_load() -> None:
    assert Counter(q.type for q in load_questions() + load_questions(HOLDOUT_FILE)) == {
        "paraphrase": 25,
        "exact": 25,
        "typo": 10,
        "multi": 10,
        "out_of_scope": 10,
    }
    assert Counter(q.type for q in load_questions(BLIND_FILE)) == {
        "paraphrase": 20,
        "follow_up": 10,
        "near_miss": 15,
        "trick": 5,
    }


def test_the_eval_scores_as_many_sections_as_the_app_reads() -> None:
    source = Path(__file__).resolve().parents[3] / "apps/web/src/lib/search/results.ts"
    assert f"export const SECTIONS_READ = {HIT_AT};" in source.read_text(encoding="utf-8")


def test_the_reranker_puts_the_best_section_first() -> None:
    results = ["first", "second", "third"]
    answer = {"response": [{"id": 0, "score": 0.1}, {"id": 1, "score": 0.9}, {"id": 2, "score": 0.5}]}
    assert reorder(results, answer) == ["second", "third", "first"]
    with pytest.raises(ValueError, match="every section"):
        reorder(results, {"response": answer["response"][:2]})
    with pytest.raises(ValueError, match="unexpected"):
        reorder(results, {"errors": []})


RESULTS = ["Shipping\nOrders ship in 2 days.", "Returns\nRefunds take 5 days.", "Repairs\nWe fix tears."]


def test_rank_is_the_first_result_with_the_phrase() -> None:
    assert rank_of("refunds take", RESULTS) == 2
    assert rank_of("gift cards", RESULTS) is None


def test_a_question_scores_by_the_rank_of_its_answer() -> None:
    single = Question("q1", "paraphrase", "?", ("refunds take",))
    assert score(single, RESULTS) == Score(hit=True, reciprocal_rank=0.5)
    # The bot reads 8 sections, so the 7th still counts and the 9th doesn't.
    assert score(single, ["x"] * 5 + RESULTS) == Score(hit=True, reciprocal_rank=1 / 7)
    assert score(single, ["x"] * 7 + RESULTS) == Score(hit=False, reciprocal_rank=1 / 9)
    assert score(single, ["x"] * 5 + RESULTS, hit_at=5) == Score(hit=False, reciprocal_rank=1 / 7)
    assert score(single, ["x"]) == Score(hit=False, reciprocal_rank=0.0)


def test_a_question_with_two_answering_passages_counts_the_first_found() -> None:
    either = Question("e1", "exact", "?", ("gift cards", "we fix tears"))
    assert score(either, RESULTS) == Score(hit=True, reciprocal_rank=1 / 3)


def test_a_multi_section_question_needs_every_answer() -> None:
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

    assert (summary["paraphrase"].hit_rate, summary["paraphrase"].mrr, summary["paraphrase"].count) == (0.5, 0.5, 2)
    assert summary["exact"].mrr == 0.5
    assert summary["typo"].count == 0
    assert summary["all"].count == 3
    assert summary["all"].hit_rate == pytest.approx(2 / 3)


def test_percentiles_pick_a_measured_value() -> None:
    values = [float(v) for v in range(1, 101)]
    assert percentile(values, 0.5) == 50
    assert percentile(values, 0.95) == 95
    assert percentile([7.0], 0.95) == 7
    assert percentile([], 0.5) == 0


@pytest.mark.parametrize(
    ("metric", "questions", "baseline", "now", "passes"),
    [
        (HIT_METRIC, 30, 28 / 30, 27 / 30, True),  # one question on the edge, on another processor
        (HIT_METRIC, 30, 28 / 30, 26 / 30, False),
        (HIT_METRIC, 70, 65 / 70, 64 / 70, True),
        (HIT_METRIC, 70, 65 / 70, 63 / 70, False),
        ("mrr", 30, 0.631, 0.612, True),
        ("mrr", 30, 0.631, 0.605, False),
    ],
)
def test_the_check_allows_one_question_on_the_edge(
    metric: str, questions: int, baseline: float, now: float, passes: bool
) -> None:
    assert (now >= baseline - allowed_drop(metric, questions)) is passes
