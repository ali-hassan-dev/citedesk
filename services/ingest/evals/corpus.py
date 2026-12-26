"""The eval's inputs: a demo help centre and labelled questions.

The help centre is a made-up outdoor gear shop. Markdown articles are used as
they are. PDFs are kept as plain text sources (`*.pdf.txt`) and turned into
real PDFs here, with bookmarks, a running header and page numbers, so they go
through the same PDF reader as an upload.
"""

from __future__ import annotations

import json
import textwrap
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from tests.pdfs import make_pdf

EVAL_DIR = Path(__file__).resolve().parent
KB_DIR = EVAL_DIR / "kb"
QUESTIONS_FILE = EVAL_DIR / "questions.json"
# Held out in Stage 3 and used then, so these are tuning questions now.
HOLDOUT_FILE = EVAL_DIR / "questions-holdout.json"
# Written for Stage 4 by a separate agent that never saw a score.
BLIND_FILE = EVAL_DIR / "questions-blind.json"

PAGE_BREAK = "=== page ==="
WRAP_WIDTH = 90

QuestionType = Literal["paraphrase", "exact", "typo", "multi", "follow_up", "out_of_scope", "near_miss", "trick"]
IN_SCOPE_TYPES: tuple[QuestionType, ...] = ("paraphrase", "exact", "typo", "multi", "follow_up")
# The help centre has no answer to these, so search isn't scored on them.
UNANSWERABLE_TYPES: tuple[QuestionType, ...] = ("out_of_scope", "near_miss", "trick")
QUESTION_TYPES: tuple[QuestionType, ...] = (*IN_SCOPE_TYPES, *UNANSWERABLE_TYPES)


@dataclass(frozen=True)
class Question:
    id: str
    type: QuestionType
    question: str
    # Phrases from the passages that answer it. A result is relevant when it
    # contains one. "multi" questions need every phrase among the sections
    # the bot reads.
    expect: tuple[str, ...]
    # Only for follow_up questions: the question rewritten so it makes sense
    # without the chat before it. The bot does this rewriting with its chat
    # model; here a person's version stands in, so search is tested alone.
    standalone: str | None = None

    @property
    def search_text(self) -> str:
        return self.standalone or self.question


@dataclass(frozen=True)
class Document:
    name: str
    extension: str
    data: bytes


def normalize(text: str) -> str:
    """Case, width and spacing differences don't matter when matching phrases."""
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def contains(text: str, phrase: str) -> bool:
    return normalize(phrase) in normalize(text)


def load_questions(path: Path = QUESTIONS_FILE) -> list[Question]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    questions = [
        Question(
            id=item["id"],
            type=item["type"],
            question=item["question"],
            expect=tuple(item["expect"]),
            standalone=item.get("standalone"),
        )
        for item in raw
    ]
    for question in questions:
        if question.type not in QUESTION_TYPES:
            raise ValueError(f"{question.id}: unknown type {question.type!r}")
        if (question.type in UNANSWERABLE_TYPES) != (not question.expect):
            raise ValueError(f"{question.id}: only questions without an answer have no expected phrases")
        if (question.type == "follow_up") != bool(question.standalone):
            raise ValueError(f"{question.id}: follow-up questions, and only those, need a standalone version")
    if len({question.id for question in questions}) != len(questions):
        raise ValueError("Question ids must be unique")
    return questions


def pdf_from_source(source: str) -> bytes:
    """Turns a `*.pdf.txt` source into a PDF.

    The first line is `title: ...`. Pages are separated by `=== page ===`.
    A line starting with `# ` is a heading and becomes a bookmark. Blank
    lines separate paragraphs, which are wrapped to fit the page.
    """
    first, _, body = source.partition("\n")
    if not first.startswith("title:"):
        raise ValueError("A PDF source starts with 'title: ...'")
    title = first.removeprefix("title:").strip()
    page_sources = [page.strip("\n") for page in body.split(PAGE_BREAK)]

    pages: list[list[str]] = []
    outline: list[tuple[str, int]] = []
    for index, page_source in enumerate(page_sources):
        lines = [f"Larchwood Outdoor | {title}", ""]
        for block in page_source.split("\n\n"):
            block = block.strip()
            if not block:
                continue
            if block.startswith("# "):
                heading = block.removeprefix("# ").strip()
                outline.append((heading, index))
                lines += [heading, ""]
            else:
                lines += [*textwrap.wrap(" ".join(block.split()), WRAP_WIDTH), ""]
        lines.append(f"Page {index + 1} of {len(page_sources)}")
        pages.append(lines)
    return make_pdf(pages, outline=outline)


def load_documents(directory: Path = KB_DIR) -> list[Document]:
    documents: list[Document] = []
    for path in sorted(directory.iterdir()):
        if path.name.endswith(".pdf.txt"):
            name = path.name.removesuffix(".txt")
            data = pdf_from_source(path.read_text(encoding="utf-8"))
            documents.append(Document(name=name, extension="pdf", data=data))
        elif path.suffix == ".md":
            documents.append(Document(name=path.name, extension="md", data=path.read_bytes()))
    if not documents:
        raise FileNotFoundError(f"No help articles in {directory}")
    return documents
