"""Runs the retrieval eval against a local Postgres that has the CiteDesk schema.

    uv run python -m evals.run                  # print the results
    uv run python -m evals.run --check          # also fail if quality dropped
    uv run python -m evals.run --tuning-only    # leave the blind questions alone
    uv run python -m evals.run --results evals/results/stage-4-retrieval.md

The help centre is indexed with the service's own code (extract, split,
embed), stored in a throwaway workspace, and searched with the same database
function the app uses. Everything happens in one transaction that is rolled
back at the end, so the database is left exactly as it was.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import statistics
import sys
import time
import uuid
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

import numpy as np
from pg8000.native import Connection

from evals.corpus import (
    BLIND_FILE,
    HOLDOUT_FILE,
    IN_SCOPE_TYPES,
    UNANSWERABLE_TYPES,
    Document,
    Question,
    contains,
    load_documents,
    load_questions,
)
from evals.metrics import HIT_AT, Score, Summary, percentile, score, summarize
from ingest.chunking import Section, section_text, split_sections
from ingest.embeddings import OnnxEmbedder
from ingest.extract import extract
from ingest.model_files import find_model_dir

# Windows sometimes reserves the local database's port. EVAL_DATABASE_URL names another way in.
DEFAULT_DATABASE_URL = os.environ.get("EVAL_DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:54322/postgres")
BASELINE_FILE = Path(__file__).resolve().parent / "baseline.json"
# Quality may drop at most this much (2 points out of 100) below the baseline.
ALLOWED_DROP = 0.02
HIT_METRIC = f"hit_at_{HIT_AT}"
RESULTS = 10
SEARCH_ROUNDS = 3

# The settings the app uses. Every comparison changes one of them.
CANDIDATES = 40
RRF_K = 60

# How many sections the bot could read. HIT_AT is what it does read.
SECTIONS_COMPARED = (5, 8, 10)

TYPE_LABELS = {
    "paraphrase": "Paraphrase",
    "exact": "Exact term",
    "typo": "Typo",
    "multi": "Multi-section",
    "follow_up": "Follow-up",
}


@dataclass(frozen=True)
class Setting:
    """How meaning and keyword results are merged. keyword_mode "none" means meaning only."""

    label: str
    keyword_mode: str
    keyword_weight: float = 1.0
    rrf_k: int = RRF_K


# A, B and C were compared in Stage 3 on 20 questions held out for that. C won,
# see results/stage-3.md. Those questions are tuning questions now.
PLANNED = Setting("Planned: all words, equal weight, k = 60", "words")
CANDIDATE_A = Setting("A: all words at weight 0.3, k = 10", "words", keyword_weight=0.3, rrf_k=10)
CANDIDATE_B = Setting("B: meaning only", "none")
CANDIDATE_C = Setting("C: exact terms at weight 0.5, k = 60", "exact", keyword_weight=0.5)
APP = CANDIDATE_C


def allowed_drop(metric: str, questions: int) -> float:
    """For hits, at least one question. The int8 model rounds a little
    differently on another processor, so a section on the edge can be 8th on
    one machine and 9th on the next. On a small set one question is more than
    2 points, and the check would fail for nothing."""
    return max(ALLOWED_DROP, 1.01 / questions) if metric == HIT_METRIC else ALLOWED_DROP


# ---------------------------------------------------------------------------
# Indexing
# ---------------------------------------------------------------------------


@dataclass
class IndexedDocument:
    document: Document
    sections: list[Section]
    page_count: int | None
    # One entry per precision: an embedding per section.
    embeddings: dict[str, list[list[float]]] = field(default_factory=dict)


@dataclass
class IndexingCost:
    # CPU time to embed each section, by precision.
    embed_cpu_ms: dict[str, list[float]] = field(default_factory=dict)
    # CPU time to read and split every document.
    prepare_cpu_ms: float = 0.0


def prepare(documents: Sequence[Document], embedder: OnnxEmbedder, cost: IndexingCost) -> list[IndexedDocument]:
    started = time.process_time()
    prepared = []
    for document in documents:
        extracted = extract(document.data, document.extension)
        sections = split_sections(extracted.paragraphs, embedder.count_tokens)
        prepared.append(IndexedDocument(document, sections, extracted.page_count))
    cost.prepare_cpu_ms = (time.process_time() - started) * 1000
    return prepared


def embed_sections(prepared: Sequence[IndexedDocument], embedder: OnnxEmbedder, cost: IndexingCost) -> None:
    """Embeds one section at a time, as the service does, timing each one."""
    precision = embedder.model_id.rsplit(":", 1)[-1]
    timings = cost.embed_cpu_ms.setdefault(precision, [])
    for item in prepared:
        vectors = []
        for section in item.sections:
            started = time.process_time()
            vectors.extend(embedder.embed_passages([section_text(section.heading, section.content)]))
            timings.append((time.process_time() - started) * 1000)
        item.embeddings[embedder.model_id] = vectors


# ---------------------------------------------------------------------------
# The database
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Hit:
    heading: str
    content: str
    similarity: float | None

    @property
    def text(self) -> str:
        return f"{self.heading}\n{self.content}"


def vector_text(vector: Sequence[float]) -> str:
    return "[" + ",".join(f"{x:.6g}" for x in vector) + "]"


class Database:
    def __init__(self, url: str) -> None:
        parts = urlparse(url)
        self.connection = Connection(
            user=unquote(parts.username or "postgres"),
            password=unquote(parts.password or ""),
            host=parts.hostname or "127.0.0.1",
            port=parts.port or 5432,
            database=(parts.path or "/postgres").lstrip("/"),
        )
        self.connection.run("begin")

    def close(self) -> None:
        self.connection.run("rollback")
        self.connection.close()

    def run(self, sql: str, **params: Any) -> list[list[Any]]:
        rows: list[list[Any]] = self.connection.run(sql, **params)
        return rows

    def bytes_per_section(self, workspace_ids: Sequence[str]) -> float:
        """Database space per section, indexes included. The sections are
        copied into a fresh table with the same columns and indexes, because
        the real table keeps space from earlier, rolled-back runs. The empty
        table's size is taken off, so each index's fixed pages don't count."""
        columns = self.run(
            """
            select string_agg(quote_ident(attname), ', ' order by attnum) from pg_attribute
            where attrelid = 'public.document_chunks'::regclass and attnum > 0 and not attisdropped
              and attgenerated = ''
            """
        )[0][0]
        self.run("create temporary table eval_chunks (like public.document_chunks including all) on commit drop")
        empty = int(self.run("select pg_total_relation_size('eval_chunks')")[0][0])
        # The column names come from pg_attribute, quoted by quote_ident.
        self.run(
            f"insert into eval_chunks ({columns}) overriding system value "  # noqa: S608
            f"select {columns} from public.document_chunks where workspace_id = any(cast(:ids as uuid[]))",
            ids=list(workspace_ids),
        )
        size, count = self.run("select pg_total_relation_size('eval_chunks'), count(*) from eval_chunks")[0]
        return (int(size) - empty) / int(count)

    def store(self, prepared: Sequence[IndexedDocument], model: str) -> str:
        """Stores every document as Ready in a new workspace, and returns its id."""
        workspace_id = str(uuid.uuid4())
        precision = model.rsplit(":", 1)[-1]
        self.run(
            "insert into public.workspaces (id, name, slug) values (cast(:id as uuid), :name, :slug)",
            id=workspace_id,
            name=f"Larchwood Outdoor eval ({precision})",
            slug=f"eval-{precision}-{workspace_id[:8]}",
        )
        for item in prepared:
            document_id, run_id = str(uuid.uuid4()), str(uuid.uuid4())
            self.run(
                """
                insert into public.documents
                  (id, workspace_id, name, extension, content_type, size_bytes, status, content_sha256)
                values (cast(:id as uuid), cast(:ws as uuid), :name, :ext, :type, :size, 'processing', :sha256)
                """,
                id=document_id,
                ws=workspace_id,
                name=item.document.name,
                ext=item.document.extension,
                type="application/pdf" if item.document.extension == "pdf" else "text/markdown",
                size=len(item.document.data),
                sha256=hashlib.sha256(item.document.data).hexdigest(),
            )
            self.run(
                """
                insert into public.indexing_runs
                  (id, workspace_id, document_id, embedding_model, status, section_count, sections_embedded,
                   page_count, finished_at)
                values (cast(:id as uuid), cast(:ws as uuid), cast(:doc as uuid), :model, 'active', :count, :count,
                        :pages, now())
                """,
                id=run_id,
                ws=workspace_id,
                doc=document_id,
                model=model,
                count=len(item.sections),
                pages=item.page_count,
            )
            for section, embedding in zip(item.sections, item.embeddings[model], strict=True):
                self.run(
                    """
                    insert into public.document_chunks
                      (workspace_id, document_id, run_id, ordinal, heading, content, page_start, page_end,
                       token_count, embedding)
                    values (cast(:ws as uuid), cast(:doc as uuid), cast(:run as uuid), :ordinal, :heading, :content,
                            :page_start, :page_end, :tokens, cast(:embedding as extensions.halfvec(384)))
                    """,
                    ws=workspace_id,
                    doc=document_id,
                    run=run_id,
                    ordinal=section.ordinal,
                    heading=section.heading,
                    content=section.content,
                    page_start=section.page_start,
                    page_end=section.page_end,
                    tokens=section.token_count,
                    embedding=vector_text(embedding),
                )
            self.run(
                """
                update public.documents
                set status = 'ready', active_run_id = cast(:run as uuid), indexed_model = :model,
                    section_count = :count, indexed_at = now()
                where id = cast(:id as uuid)
                """,
                run=run_id,
                model=model,
                count=len(item.sections),
                id=document_id,
            )
        self.run("analyze public.document_chunks")
        return workspace_id

    def search(
        self,
        workspace_id: str,
        model: str,
        embedding: Sequence[float] | None,
        text: str | None,
        *,
        keywords: str = "words",
        keyword_weight: float = 1.0,
        rrf_k: int = RRF_K,
        candidates: int = CANDIDATES,
        limit: int = RESULTS,
    ) -> tuple[list[Hit], float]:
        """The app's search function with every setting exposed. Returns the hits and the time taken in ms."""
        started = time.perf_counter()
        rows = self.run(
            """
            select s.heading, s.content, s.similarity
            from private.search_chunks_core(
              cast(:ws as uuid), cast(:embedding as extensions.halfvec(384)), :text, :k, :model,
              :keywords, :keyword_weight, :rrf_k, :candidates
            ) as s
            """,
            ws=workspace_id,
            embedding=None if embedding is None else vector_text(embedding),
            text=text,
            k=limit,
            model=model,
            keywords=keywords,
            keyword_weight=keyword_weight,
            rrf_k=rrf_k,
            candidates=candidates,
        )
        elapsed = (time.perf_counter() - started) * 1000
        return [Hit(heading=r[0], content=r[1], similarity=r[2]) for r in rows], elapsed


# ---------------------------------------------------------------------------
# The eval
# ---------------------------------------------------------------------------

Searcher = Callable[[int, Question], list[str]]


@dataclass
class Comparison:
    title: str
    note: str
    rows: list[tuple[str, dict[str, Summary]]] = field(default_factory=list)


@dataclass
class Eval:
    questions: list[Question]
    prepared: list[IndexedDocument]
    cost: IndexingCost
    models: dict[str, str]
    workspaces: dict[str, str]
    # Question embeddings by (precision, instruction on).
    queries: dict[tuple[str, bool], list[list[float]]]
    query_cpu_ms: list[float]
    database: Database
    # Ids of the blind questions; the rest are the tuning questions.
    blind: frozenset[str]
    # Database space each stored section took, indexes included.
    bytes_per_section: float

    def chosen(self, *, blind: bool) -> list[tuple[int, Question]]:
        return [(i, q) for i, q in enumerate(self.questions) if (q.id in self.blind) == blind]

    def summary(self, searcher: Searcher, *, blind: bool = False, hit_at: int = HIT_AT) -> dict[str, Summary]:
        chosen = self.chosen(blind=blind)
        scores = [
            score(q, searcher(i, q), hit_at) if q.expect else Score(hit=False, reciprocal_rank=0.0) for i, q in chosen
        ]
        return summarize([q for _, q in chosen], scores)

    def tokens_read(self, sections: int) -> float:
        """Tokens in the first `sections` results, on average over the tuning questions."""
        size = {f"{s.heading}\n{s.content}": s.token_count for item in self.prepared for s in item.sections}
        search = self.use(APP)
        return statistics.fmean(
            sum(size[text] for text in search(i, q)[:sections]) for i, q in self.chosen(blind=False)
        )

    def use(self, setting: Setting, *, precision: str = "int8", instruction: bool = True) -> Searcher:
        return self.searcher(
            precision=precision,
            instruction=instruction,
            keywords=setting.keyword_mode != "none",
            keyword_mode=setting.keyword_mode,
            keyword_weight=setting.keyword_weight,
            rrf_k=setting.rrf_k,
        )

    def searcher(
        self,
        *,
        precision: str = "int8",
        meaning: bool = True,
        keywords: bool = True,
        instruction: bool = True,
        keyword_mode: str = "words",
        keyword_weight: float = 1.0,
        rrf_k: int = RRF_K,
    ) -> Searcher:
        def run(index: int, question: Question) -> list[str]:
            hits, _ = self.database.search(
                self.workspaces[precision],
                self.models[precision],
                self.queries[(precision, instruction)][index] if meaning else None,
                question.search_text if keywords else None,
                keywords=keyword_mode,
                keyword_weight=keyword_weight,
                rrf_k=rrf_k,
            )
            return [hit.text for hit in hits]

        return run

    def exact_searcher(self, precision: str = "int8") -> Searcher:
        """Meaning search done exactly in float32 with numpy, to check that
        halfvec storage and the HNSW index change nothing that matters."""
        texts = [f"{s.heading}\n{s.content}" for item in self.prepared for s in item.sections]
        matrix = np.array(
            [vector for item in self.prepared for vector in item.embeddings[self.models[precision]]], dtype=np.float32
        )

        def run(index: int, question: Question) -> list[str]:
            query = np.array(self.queries[(precision, True)][index], dtype=np.float32)
            order = np.argsort(-(matrix @ query), kind="stable")[:RESULTS]
            return [texts[i] for i in order]

        return run


def check_phrases(questions: Sequence[Question], prepared: Sequence[IndexedDocument]) -> None:
    """Every expected phrase must be in at least one section, or the question can't be scored."""
    texts = [f"{s.heading}\n{s.content}" for item in prepared for s in item.sections]
    missing = [
        f"{q.id}: {phrase!r}"
        for q in questions
        for phrase in q.expect
        if not any(contains(text, phrase) for text in texts)
    ]
    if missing:
        raise SystemExit("These expected phrases are in no section:\n  " + "\n  ".join(missing))


def comparisons(run: Eval) -> list[Comparison]:
    """Every comparison on the tuning questions. The settings were chosen here."""
    app = f"{APP.label} (the app)"
    sections = Comparison(
        "How many sections the bot reads",
        "The same search, cut off at a different place. More sections find more answers, but every one is sent to "
        "the chat model, which costs tokens. Tokens are the average for one question.",
        [(sections_label(run, k), run.summary(run.use(APP), hit_at=k)) for k in SECTIONS_COMPARED],
    )
    mode = Comparison(
        "Search mode",
        "Meaning search ranks sections by embedding similarity. Keyword search uses Postgres full-text search. "
        "The hybrids merge both lists with reciprocal rank fusion (RRF): each list adds weight / (k + rank).",
        [
            ("Keywords only, all words", run.summary(run.searcher(meaning=False))),
            ("Keywords only, exact terms", run.summary(run.searcher(meaning=False, keyword_mode="exact"))),
            *(
                (f"{s.label} (the app)" if s == APP else s.label, run.summary(run.use(s)))
                for s in (PLANNED, CANDIDATE_A, CANDIDATE_B, CANDIDATE_C)
            ),
        ],
    )
    precision = Comparison(
        "Model precision",
        "int8 is the model with 8-bit weights, made at build time from the official fp32 file.",
        [
            ("Meaning only, fp32", run.summary(run.use(CANDIDATE_B, precision="fp32"))),
            ("Meaning only, int8", run.summary(run.use(CANDIDATE_B))),
            (f"{APP.label}, fp32", run.summary(run.use(APP, precision="fp32"))),
            (f"{app}, int8", run.summary(run.use(APP))),
        ],
    )
    instruction = Comparison(
        "Query instruction",
        'The model card asks for "Represent this sentence for searching relevant passages: " before each question.',
        [
            ("Meaning only, without", run.summary(run.use(CANDIDATE_B, instruction=False))),
            ("Meaning only, with", run.summary(run.use(CANDIDATE_B))),
            (f"{APP.label}, without", run.summary(run.use(APP, instruction=False))),
            (f"{app}, with", run.summary(run.use(APP))),
        ],
    )
    words = Comparison(
        "Keyword matching",
        "All words (AND) needs every word of the question in a section. Any word (OR) needs one, and ranks "
        "sections with more higher. Exact terms only searches codes, part and order numbers and quoted phrases.",
        [
            ("Keywords only, AND", run.summary(run.searcher(meaning=False, keyword_mode="all_words"))),
            ("Keywords only, OR", run.summary(run.searcher(meaning=False))),
            ("Keywords only, exact terms", run.summary(run.searcher(meaning=False, keyword_mode="exact"))),
        ],
    )
    storage = Comparison(
        "Storage and index",
        "Postgres stores 16-bit floats (halfvec) and searches an HNSW index. The check is exact float32 math.",
        [
            ("Meaning only, exact float32", run.summary(run.exact_searcher())),
            ("Meaning only, halfvec + HNSW (the app)", run.summary(run.use(CANDIDATE_B))),
        ],
    )
    tables = [sections, mode, precision, instruction, words]
    if APP.keyword_mode != "none":
        tables.append(
            Comparison(
                "RRF constant",
                "A smaller k favours the top few of each list.",
                [
                    (f"{APP.label.split(',')[0]}, k = 50", run.summary(run.use(replace(APP, rrf_k=50)))),
                    (app, run.summary(run.use(APP))),
                ],
            )
        )
    return [*tables, storage]


def sections_label(run: Eval, sections: int) -> str:
    label = f"{sections} sections, about {run.tokens_read(sections):,.0f} tokens"
    return f"{label} (the app)" if sections == HIT_AT else label


def blind_comparison(run: Eval) -> Comparison:
    """The app's setting on the blind questions, which were never used to choose it."""
    return Comparison(
        "The app's search, run once",
        "Follow-up questions are searched with a version rewritten by the person who wrote them, so this table "
        "tests search alone. The bot rewrites them with its chat model, which the answer test covers.",
        [
            (
                f"{sections} sections" + (" (the app)" if sections == HIT_AT else ""),
                run.summary(run.use(APP), blind=True, hit_at=sections),
            )
            for sections in SECTIONS_COMPARED
        ],
    )


def similarity_report(run: Eval) -> tuple[list[tuple[Question, float]], list[float]]:
    """The best meaning match for each tuning question, out of scope and in
    scope. The bot's "I'm not sure" line is set from these."""
    out_of_scope: list[tuple[Question, float]] = []
    in_scope: list[float] = []
    for index, question in run.chosen(blind=False):
        hits, _ = run.database.search(
            run.workspaces["int8"], run.models["int8"], run.queries[("int8", True)][index], None
        )
        best = hits[0].similarity if hits and hits[0].similarity is not None else 0.0
        if question.type in UNANSWERABLE_TYPES:
            out_of_scope.append((question, best))
        else:
            in_scope.append(best)
    return out_of_scope, in_scope


def search_times(run: Eval) -> list[float]:
    times = []
    for _ in range(SEARCH_ROUNDS):
        for index, question in enumerate(run.questions):
            _, elapsed = run.database.search(
                run.workspaces["int8"],
                run.models["int8"],
                run.queries[("int8", True)][index],
                None if APP.keyword_mode == "none" else question.search_text,
                keywords="words" if APP.keyword_mode == "none" else APP.keyword_mode,
                keyword_weight=APP.keyword_weight,
                rrf_k=APP.rrf_k,
            )
            times.append(elapsed)
    return times


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------


def cell(summary: Summary) -> str:
    if summary.count == 0:
        return "n/a"
    return f"{summary.hit_rate:.0%} / {summary.mrr:.2f}"


def table(comparison: Comparison) -> list[str]:
    # Only the question types this set has.
    types = [t for t in IN_SCOPE_TYPES if any(summaries[t].count for _, summaries in comparison.rows)]
    header = ["Setting", *(TYPE_LABELS[t] for t in types), "All"]
    lines = [f"### {comparison.title}", "", comparison.note, ""]
    lines.append("| " + " | ".join(header) + " |")
    lines.append("|" + "|".join(["---"] + ["---:"] * (len(header) - 1)) + "|")
    for label, summaries in comparison.rows:
        cells = [cell(summaries[t]) for t in (*types, "all")]
        lines.append("| " + " | ".join([label, *cells]) + " |")
    return [*lines, ""]


def machine() -> str:
    if sys.platform == "win32":
        import winreg

        key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        name = str(winreg.QueryValueEx(key, "ProcessorNameString")[0])
    else:
        cpuinfo = Path("/proc/cpuinfo")
        lines = cpuinfo.read_text().splitlines() if cpuinfo.exists() else []
        name = next((line.split(":", 1)[1] for line in lines if line.startswith("model name")), platform.processor())
    return f"{' '.join(name.split())}, {platform.system()}, Python {platform.python_version()}"


def report(
    run: Eval,
    tables: Sequence[Comparison],
    blind: Comparison | None,
    out_of_scope: Sequence[tuple[Question, float]],
    in_scope: Sequence[float],
    times: Sequence[float],
) -> str:
    sections = [s for item in run.prepared for s in item.sections]
    tokens = [s.token_count for s in sections]

    def counts(*, blind: bool) -> str:
        found = Counter(q.type for _, q in run.chosen(blind=blind))
        parts = [f"{found[kind]} {TYPE_LABELS[kind].lower()}" for kind in IN_SCOPE_TYPES if found[kind]]
        unanswerable = sum(found[kind] for kind in UNANSWERABLE_TYPES)
        if unanswerable:
            parts.append(f"{unanswerable} without an answer, which search isn't scored on")
        return f"{found.total()} ({', '.join(parts)})"

    lines = [
        "# Retrieval eval: Stage 4",
        "",
        "Written by `just eval` (`services/ingest/evals/run.py`). Do not edit by hand.",
        "",
        f"- Date: {datetime.now(UTC):%Y-%m-%d}",
        f"- Model: `{run.models['int8']}` (and `{run.models['fp32']}` for the comparison)",
        f"- Help centre: {len(run.prepared)} documents "
        f"({sum(1 for i in run.prepared if i.document.extension == 'pdf')} of them PDFs), "
        f"{len(sections)} sections, {statistics.fmean(tokens):.0f} tokens per section on average, "
        f"{max(tokens)} at most",
        f"- Tuning questions: {counts(blind=False)}. **Every setting below was chosen on these.** They include "
        "the 20 questions held out in Stage 3, which have been used.",
        *(
            [
                f"- Blind questions: {counts(blind=True)}, written by a separate agent that never saw a score. "
                "The settings were fixed before these were first searched."
            ]
            if blind
            else []
        ),
        f"- The app's setting: {APP.label}, {HIT_AT} sections",
        f"- Machine: {machine()}",
        "",
        f"Each cell is **hit@{HIT_AT} / MRR**. Hit@{HIT_AT}: how often the section that answers the question is among "
        f"the {HIT_AT} the bot reads. MRR (mean reciprocal rank, top {RESULTS}): 1 when that section comes first, 0.5 "
        "when second, and so on. A multi-section question counts as a hit only when the bot reads every section it "
        "needs. The tables that compare numbers of sections use that number instead.",
        "",
        *(["## Quality on the blind questions", "", *table(blind)] if blind else []),
        "## Quality on the tuning questions",
        "",
        "These are the numbers the settings were tuned on, so they flatter the chosen settings.",
        "",
    ]
    for comparison in tables:
        lines += table(comparison)

    embed = run.cost.embed_cpu_ms
    lines += [
        "## Speed",
        "",
        "Measured with one CPU thread, one section at a time, as the service runs.",
        "",
        "| Measure | Result |",
        "|---|---:|",
        f"| CPU per section, int8 (mean / p95) | {statistics.fmean(embed['int8']):.0f} ms / "
        f"{percentile(embed['int8'], 0.95):.0f} ms |",
        f"| CPU per section, fp32 (mean / p95) | {statistics.fmean(embed['fp32']):.0f} ms / "
        f"{percentile(embed['fp32'], 0.95):.0f} ms |",
        f"| CPU to read and split all {len(run.prepared)} documents | {run.cost.prepare_cpu_ms:.0f} ms |",
        f"| Database space per section, indexes included | about {run.bytes_per_section / 1024:.1f} KB |",
        f"| Embedding a question, int8 (p50 / p95) | {percentile(run.query_cpu_ms, 0.5):.0f} ms / "
        f"{percentile(run.query_cpu_ms, 0.95):.0f} ms |",
        f"| Search in Postgres, the app's setting (p50 / p95, {len(times)} searches) | "
        f"{percentile(times, 0.5):.1f} ms / {percentile(times, 0.95):.1f} ms |",
        "",
        "## Questions the help centre can't answer",
        "",
        "The best meaning match for each tuning question of this kind. These numbers set the line below which the "
        "bot says it isn't sure without asking the chat model.",
        "",
        f"For comparison, the best match for the {len(in_scope)} answerable questions was "
        f"{min(in_scope):.2f} at the lowest, {statistics.median(in_scope):.2f} in the middle and "
        f"{max(in_scope):.2f} at the highest.",
        "",
        "| Question | Best meaning match |",
        "|---|---:|",
        *(f"| {q.question} | {best:.2f} |" for q, best in out_of_scope),
        "",
    ]
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def build(database: Database, model_dir: Path, *, tuning_only: bool) -> Eval:
    tuning = load_questions() + load_questions(HOLDOUT_FILE)
    blind = [] if tuning_only else load_questions(BLIND_FILE)
    questions = tuning + blind
    if len({q.id for q in questions}) != len(questions):
        raise SystemExit("Two questions have the same id")
    documents = load_documents()
    embedders = {p: OnnxEmbedder(model_dir, precision=p) for p in ("int8", "fp32")}
    cost = IndexingCost()

    prepared = prepare(documents, embedders["int8"], cost)
    check_phrases(questions, prepared)
    for embedder in embedders.values():
        embed_sections(prepared, embedder, cost)

    queries: dict[tuple[str, bool], list[list[float]]] = {}
    query_cpu_ms: list[float] = []
    for precision, embedder in embedders.items():
        for instruction in (True, False):
            vectors = []
            for question in questions:
                started = time.process_time()
                vectors.append(embedder.embed_query(question.search_text, instruction=instruction))
                if (precision, instruction) == ("int8", True):
                    query_cpu_ms.append((time.process_time() - started) * 1000)
            queries[(precision, instruction)] = vectors

    models = {p: e.model_id for p, e in embedders.items()}
    workspaces = {p: database.store(prepared, models[p]) for p in embedders}
    bytes_per_section = database.bytes_per_section(list(workspaces.values()))
    blind_ids = frozenset(q.id for q in blind)
    return Eval(
        questions, prepared, cost, models, workspaces, queries, query_cpu_ms, database, blind_ids, bytes_per_section
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Measure how well search finds the section that answers a question.")
    parser.add_argument("--database-url", default=DEFAULT_DATABASE_URL)
    parser.add_argument("--model-dir", type=Path, default=None)
    parser.add_argument("--results", type=Path, help="write the Markdown report here")
    parser.add_argument("--check", action="store_true", help=f"fail if hit@{HIT_AT} or MRR dropped below the baseline")
    parser.add_argument(
        "--tuning-only", action="store_true", help="skip the blind questions. Use this while changing a setting"
    )
    parser.add_argument("--update-baseline", action="store_true", help="save this run's numbers as the baseline")
    args = parser.parse_args(argv)
    sets = ("tuning",) if args.tuning_only else ("tuning", "blind")

    database = Database(args.database_url)
    try:
        run = build(database, args.model_dir or find_model_dir(), tuning_only=args.tuning_only)
        tables = comparisons(run)
        blind = None if args.tuning_only else blind_comparison(run)
        out_of_scope, in_scope = similarity_report(run)
        text = report(run, tables, blind, out_of_scope, in_scope, search_times(run))
        current = {name: run.summary(run.use(APP), blind=name == "blind")["all"] for name in sets}
    finally:
        database.close()

    print(text)
    if args.results:
        args.results.parent.mkdir(parents=True, exist_ok=True)
        args.results.write_text(text, encoding="utf-8", newline="\n")

    numbers = {
        name: {HIT_METRIC: round(summary.hit_rate, 4), "mrr": round(summary.mrr, 4)}
        for name, summary in current.items()
    }
    if args.update_baseline:
        if args.tuning_only:
            raise SystemExit("The baseline needs both sets of questions, so run without --tuning-only")
        BASELINE_FILE.write_text(
            json.dumps({"setting": APP.label, **numbers}, indent=2) + "\n", encoding="utf-8", newline="\n"
        )
        print(f"Saved the baseline: {numbers}")
    if args.check:
        baseline = json.loads(BASELINE_FILE.read_text(encoding="utf-8"))
        failures = [
            f"{questions} {metric}: {numbers[questions][metric]:.3f} is more than "
            f"{allowed_drop(metric, current[questions].count):.3f} "
            f"below the baseline {baseline[questions][metric]:.3f}"
            for questions in sets
            for metric in (HIT_METRIC, "mrr")
            if numbers[questions][metric] < baseline[questions][metric] - allowed_drop(metric, current[questions].count)
        ]
        if failures:
            print("Retrieval quality dropped:\n  " + "\n  ".join(failures), file=sys.stderr)
            return 1
        print(f"Retrieval quality is close enough to the baseline: {numbers}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
