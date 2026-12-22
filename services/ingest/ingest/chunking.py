"""Cuts a document's paragraphs into sections the model can read whole.

The model reads at most 512 tokens, and anything longer is silently cut off.
Sections stay at or under MAX_TOKENS (450), counted with the model's own
tokenizer, including the heading line in front and the [CLS] and [SEP]
tokens. The rest of the 512 is headroom.

How text is split, coarsest first:
  1. at headings: a section never mixes text from two headings;
  2. at paragraphs, packed together while they fit;
  3. a paragraph too long on its own is split at sentences;
  4. a sentence too long on its own is split by tokens.
A new section within the same heading repeats the last sentence or two of
the previous one (about OVERLAP_TOKENS), so an answer that straddles the
boundary is still found whole. Sections under MIN_TOKENS are merged into a
neighbour, so a heading with one short line doesn't become its own section.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from itertools import groupby

from ingest.extract import Paragraph

MAX_TOKENS = 450
OVERLAP_TOKENS = 50
MIN_TOKENS = 40
# Every section is embedded as "[CLS] heading\n\ntext [SEP]".
SPECIAL_TOKENS = 2

CountTokens = Callable[[str], int]

_SENTENCE_END = re.compile(r"(?<=[.!?])[\"')\]]*\s+(?=[\"'(\[]?[A-Z0-9])")


@dataclass(frozen=True, slots=True)
class Section:
    ordinal: int
    heading: str
    content: str
    page_start: int | None
    page_end: int | None
    token_count: int

    def as_row(self) -> dict[str, object]:
        return {
            "ordinal": self.ordinal,
            "heading": self.heading,
            "content": self.content,
            "page_start": self.page_start,
            "page_end": self.page_end,
            "token_count": self.token_count,
        }


def section_text(heading: str, content: str) -> str:
    """What the model reads for a section: its heading path, then its text."""
    return f"{heading}\n\n{content}" if heading else content


@dataclass(slots=True)
class _Piece:
    """A sentence or paragraph, with its token count (no special tokens)."""

    text: str
    tokens: int
    page: int | None
    starts_paragraph: bool


@dataclass(slots=True)
class _Draft:
    heading: str
    pieces: list[_Piece] = field(default_factory=list)

    def content(self) -> str:
        out = ""
        for piece in self.pieces:
            if out:
                out += "\n\n" if piece.starts_paragraph else " "
            out += piece.text
        return out

    def pages(self) -> tuple[int | None, int | None]:
        numbers = [p.page for p in self.pieces if p.page is not None]
        return (min(numbers), max(numbers)) if numbers else (None, None)


def split_sections(paragraphs: Sequence[Paragraph], count_tokens: CountTokens) -> list[Section]:
    """Split paragraphs into sections of at most MAX_TOKENS tokens each."""

    def tokens(text: str) -> int:
        # Without [CLS] and [SEP]: those are added once per section.
        return max(count_tokens(text) - SPECIAL_TOKENS, 0)

    drafts: list[_Draft] = []
    for headings, group in groupby(paragraphs, key=lambda p: p.headings):
        heading = " > ".join(headings)
        budget = MAX_TOKENS - SPECIAL_TOKENS - (tokens(heading + "\n\n") if heading else 0)
        if budget < MIN_TOKENS:
            # An absurdly long heading path: keep only its last part.
            heading = headings[-1][:200]
            budget = MAX_TOKENS - SPECIAL_TOKENS - tokens(heading + "\n\n")
        drafts.extend(_pack(heading, list(group), budget, tokens))

    drafts = _merge_small(drafts, count_tokens)
    sections: list[Section] = []
    for draft in drafts:
        content = draft.content()
        if not content:
            continue
        start, end = draft.pages()
        exact = count_tokens(section_text(draft.heading, content))
        if exact <= MAX_TOKENS:
            sections.append(Section(len(sections), draft.heading, content, start, end, exact))
            continue

        # Counts add up exactly for this model's tokenizer, so this is only a
        # safety net for another model's: cut the text into runs that fit.
        def with_heading(text: str, heading: str = draft.heading) -> int:
            return count_tokens(section_text(heading, text))

        for part in _fit(content, MAX_TOKENS, with_heading):
            sections.append(Section(len(sections), draft.heading, part, start, end, with_heading(part)))
    return sections


def _pack(heading: str, paragraphs: list[Paragraph], budget: int, tokens: CountTokens) -> Iterator[_Draft]:
    """Pack one heading's paragraphs into drafts that fit the budget."""
    pieces: list[_Piece] = []
    for paragraph in paragraphs:
        size = tokens(paragraph.text)
        if size <= budget:
            pieces.append(_Piece(paragraph.text, size, paragraph.page, starts_paragraph=True))
            continue
        first = True
        for sentence in _sentences(paragraph.text):
            for part in _fit(sentence, budget, tokens):
                pieces.append(_Piece(part, tokens(part), paragraph.page, starts_paragraph=first))
                first = False

    draft = _Draft(heading)
    used = 0
    for piece in pieces:
        # Joining two pieces adds no tokens: BERT splits on whitespace first.
        if draft.pieces and used + piece.tokens > budget:
            yield draft
            carried = _overlap(draft.pieces, budget - piece.tokens, tokens)
            draft = _Draft(heading, carried)
            used = sum(p.tokens for p in carried)
        draft.pieces.append(piece)
        used += piece.tokens
    if draft.pieces:
        yield draft


def _overlap(previous: list[_Piece], room: int, tokens: CountTokens) -> list[_Piece]:
    """The last whole sentences of the previous section, up to OVERLAP_TOKENS."""
    carried: list[_Piece] = []
    total = 0
    for piece in reversed(previous):
        sentences = _sentences(piece.text)
        for index in range(len(sentences) - 1, -1, -1):
            sentence = sentences[index]
            size = piece.tokens if len(sentences) == 1 else tokens(sentence)
            if total + size > min(OVERLAP_TOKENS, room):
                return carried
            # Only a paragraph's first sentence starts a new paragraph.
            starts = piece.starts_paragraph and index == 0
            carried.insert(0, _Piece(sentence, size, piece.page, starts_paragraph=starts))
            total += size
    return carried


def _sentences(text: str) -> list[str]:
    return [s for s in _SENTENCE_END.split(text) if s.strip()]


def _fit(sentence: str, budget: int, tokens: CountTokens) -> Iterator[str]:
    """Split a sentence longer than the budget into word runs that fit."""
    if tokens(sentence) <= budget:
        yield sentence
        return
    words = sentence.split()
    start = 0
    while start < len(words):
        # Grow the run one word at a time; counts are exact, so it always fits.
        end = start + 1
        while end < len(words) and tokens(" ".join(words[start : end + 1])) <= budget:
            end += 1
        run = " ".join(words[start:end])
        if tokens(run) > budget:
            # One "word" longer than the budget (a URL, a hash): cut by characters.
            yield from _cut_characters(run, budget, tokens)
        else:
            yield run
        start = end


def _cut_characters(text: str, budget: int, tokens: CountTokens) -> Iterator[str]:
    while text:
        size = len(text)
        while size > 1 and tokens(text[:size]) > budget:
            size = size * 3 // 4
        yield text[:size]
        text = text[size:]


def _merge_small(drafts: list[_Draft], count_tokens: CountTokens) -> list[_Draft]:
    """Merge drafts under MIN_TOKENS into the next draft (or the previous one,
    for the last), when the result still fits. The larger draft's heading wins."""
    merged: list[_Draft] = []
    pending: _Draft | None = None
    for draft in drafts:
        if pending is not None:
            joined = _Draft(draft.heading, [*_as_paragraphs(pending), *draft.pieces])
            if _fits(joined, count_tokens):
                draft = joined
            else:
                merged.append(pending)
            pending = None
        if _size(draft, count_tokens) < MIN_TOKENS:
            pending = draft
        else:
            merged.append(draft)
    if pending is not None:
        if merged:
            joined = _Draft(merged[-1].heading, [*merged[-1].pieces, *_as_paragraphs(pending)])
            if _fits(joined, count_tokens):
                merged[-1] = joined
                return merged
        merged.append(pending)
    return merged


def _as_paragraphs(draft: _Draft) -> list[_Piece]:
    """A small draft's text, starting a new paragraph, with its heading kept inline."""
    pieces = list(draft.pieces)
    if pieces:
        first = pieces[0]
        title = draft.heading.rsplit(" > ", 1)[-1]
        text = f"{title}: {first.text}" if title and title not in first.text else first.text
        pieces[0] = _Piece(text, first.tokens, first.page, starts_paragraph=True)
    return pieces


def _size(draft: _Draft, count_tokens: CountTokens) -> int:
    return count_tokens(section_text(draft.heading, draft.content()))


def _fits(draft: _Draft, count_tokens: CountTokens) -> bool:
    return _size(draft, count_tokens) <= MAX_TOKENS
