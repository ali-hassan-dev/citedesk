"""Scoring: hit@k and mean reciprocal rank, per question type."""

from __future__ import annotations

import math
import statistics
from collections.abc import Sequence
from dataclasses import dataclass

from evals.corpus import IN_SCOPE_TYPES, UNANSWERABLE_TYPES, Question, contains

# How many sections the bot reads, so how deep the right one may be.
HIT_AT = 8


@dataclass(frozen=True)
class Score:
    hit: bool
    reciprocal_rank: float


def rank_of(phrase: str, results: Sequence[str]) -> int | None:
    """1-based position of the first result containing the phrase."""
    for position, text in enumerate(results, start=1):
        if contains(text, phrase):
            return position
    return None


def score(question: Question, results: Sequence[str], hit_at: int = HIT_AT) -> Score:
    """A multi-section question needs every phrase in the top `hit_at`, and its
    reciprocal rank is the average over its phrases. Any other question with
    several phrases has several passages that answer it: the first one found
    counts."""
    ranks = [rank_of(phrase, results) for phrase in question.expect]
    if question.type != "multi":
        found = [rank for rank in ranks if rank is not None]
        best = min(found, default=None)
        return Score(hit=best is not None and best <= hit_at, reciprocal_rank=1 / best if best else 0.0)
    hit = all(rank is not None and rank <= hit_at for rank in ranks)
    reciprocal = sum(1 / rank for rank in ranks if rank is not None) / len(ranks)
    return Score(hit=hit, reciprocal_rank=reciprocal)


@dataclass(frozen=True)
class Summary:
    hit_rate: float
    mrr: float
    count: int


def summarize(questions: Sequence[Question], scores: Sequence[Score]) -> dict[str, Summary]:
    """One summary per in-scope question type, plus "all"."""
    groups: dict[str, list[Score]] = {kind: [] for kind in (*IN_SCOPE_TYPES, "all")}
    for question, result in zip(questions, scores, strict=True):
        if question.type in UNANSWERABLE_TYPES:
            continue
        groups[question.type].append(result)
        groups["all"].append(result)
    return {
        kind: Summary(
            hit_rate=statistics.fmean(s.hit for s in items) if items else 0.0,
            mrr=statistics.fmean(s.reciprocal_rank for s in items) if items else 0.0,
            count=len(items),
        )
        for kind, items in groups.items()
    }


def percentile(values: Sequence[float], fraction: float) -> float:
    """Nearest-rank percentile, so the value is one that was measured."""
    ordered = sorted(values)
    if not ordered:
        return 0.0
    index = min(len(ordered), max(1, math.ceil(fraction * len(ordered)))) - 1
    return ordered[index]
