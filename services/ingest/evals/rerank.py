"""Tries a reranking model on the tuning questions: does reading fewer, better
ordered sections beat reading more of them?

    uv run python -m evals.rerank

A reranker reads the question and one section together and scores how well
they fit, which is slower but more careful than comparing two embeddings. The
app's search finds 20 sections, Cloudflare's hosted reranker puts them in a
new order, and this prints how often the right one ends up near the top.

It needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env.local, so it
is run by hand and never in CI. One run uses about 60 of the 10,000 free neurons a day. It
never touches the blind questions.
"""

from __future__ import annotations

import os
import re
import sys
from collections.abc import Sequence
from pathlib import Path

import httpx

from evals.corpus import IN_SCOPE_TYPES, Question
from evals.metrics import Score, Summary, score, summarize
from evals.run import APP, DEFAULT_DATABASE_URL, SECTIONS_COMPARED, TYPE_LABELS, Database, build, cell
from ingest.model_files import find_model_dir

RERANKER = "@cf/baai/bge-reranker-base"
NEURONS_PER_MILLION_TOKENS = 283
POOL = 20
ENV_FILE = Path(__file__).resolve().parents[3] / ".env.local"


def setting(name: str) -> str | None:
    """From the environment, or from .env.local. Only the web app's tools read
    that file as a whole: `uv run --env-file` stops at values with spaces."""
    if value := os.environ.get(name):
        return value
    text = ENV_FILE.read_text(encoding="utf-8") if ENV_FILE.exists() else ""
    found = re.search(rf"^{name}=(\S+)$", text, re.MULTILINE)
    return found[1] if found else None


def reorder(results: Sequence[str], response: object) -> list[str]:
    """Puts the results in the reranker's order. It answers with the position
    of each section in the request and a score: {"response": [{"id", "score"}]}."""
    if not isinstance(response, dict) or not isinstance(response.get("response"), list):
        raise ValueError("The reranker sent an unexpected answer")
    scores = {int(item["id"]): float(item["score"]) for item in response["response"]}
    if sorted(scores) != list(range(len(results))):
        raise ValueError("The reranker didn't score every section once")
    return [results[i] for i in sorted(scores, key=lambda i: -scores[i])]


def rerank(client: httpx.Client, question: str, results: Sequence[str]) -> list[str]:
    answer = client.post(
        f"/ai/run/{RERANKER}",
        json={"query": question, "contexts": [{"text": text} for text in results], "top_k": len(results)},
    )
    answer.raise_for_status()
    return reorder(results, answer.json()["result"])


def row(label: str, summaries: dict[str, Summary]) -> str:
    kinds = [kind for kind in IN_SCOPE_TYPES if summaries[kind].count]
    return " | ".join(
        [f"{label:<34}", *(f"{TYPE_LABELS[k]} {cell(summaries[k])}" for k in (*kinds,)), cell(summaries["all"])]
    )


def main() -> int:
    account, token = setting("CLOUDFLARE_ACCOUNT_ID"), setting("CLOUDFLARE_API_TOKEN")
    if not account or not token:
        print("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env.local first.", file=sys.stderr)
        return 1

    database = Database(DEFAULT_DATABASE_URL)
    try:
        run = build(database, find_model_dir(), tuning_only=True)
        size = {f"{s.heading}\n{s.content}": s.token_count for item in run.prepared for s in item.sections}
        found: list[tuple[Question, list[str]]] = []
        for index, question in run.chosen(blind=False):
            if question.expect:
                hits, _ = database.search(
                    run.workspaces["int8"],
                    run.models["int8"],
                    run.queries[("int8", True)][index],
                    question.search_text,
                    keywords=APP.keyword_mode,
                    keyword_weight=APP.keyword_weight,
                    rrf_k=APP.rrf_k,
                    limit=POOL,
                )
                found.append((question, [hit.text for hit in hits]))
    finally:
        database.close()

    base = f"https://api.cloudflare.com/client/v4/accounts/{account}"
    with httpx.Client(base_url=base, headers={"Authorization": f"Bearer {token}"}, timeout=30) as client:
        reranked = [(question, rerank(client, question.search_text, results)) for question, results in found]

    def summary(rows: Sequence[tuple[Question, list[str]]], sections: int) -> dict[str, Summary]:
        scores: list[Score] = [score(question, results, sections) for question, results in rows]
        return summarize([question for question, _ in rows], scores)

    print(f"Each cell is hit@k / MRR (top {POOL}), on {len(found)} tuning questions that have an answer.")
    for sections in SECTIONS_COMPARED:
        for name, rows in (("search order", found), ("reranked", reranked)):
            tokens = sum(sum(size[text] for text in results[:sections]) for _, results in rows) / len(rows)
            print(row(f"{sections:>2} sections, {name}, {tokens:,.0f} tokens", summary(rows, sections)))
    read = sum(sum(size[text] for text in results) for _, results in found) / len(found)
    print(f"Reranking {POOL} sections costs about {read * NEURONS_PER_MILLION_TOKENS / 1e6:.2f} neurons a question.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
