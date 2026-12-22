"""Reads the text out of a checked file, as paragraphs under their headings.

PDF:      pypdf (BSD licence), page by page, so every paragraph knows its
          page. The PDF's bookmarks become headings when it has them.
Markdown: markdown-it-py (MIT licence), which finds real headings and
          ignores "#" inside code blocks.
Text:     paragraphs are separated by blank lines.

Uploaded PDFs are untrusted, and pypdf leaves catching errors to the caller.
So page count, each page's content size and the total text are capped, and
any error while reading becomes "unreadable_pdf" instead of a crash.
"""

from __future__ import annotations

import io
import re
import unicodedata
from collections import Counter
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from typing import Any

from ingest.files import FileProblem

MAX_PAGES = 300
# A page of text needs a few kilobytes of drawing instructions. Pages far
# beyond this are skipped: pypdf's docs warn that huge content streams take
# gigabytes of memory to read.
MAX_PAGE_CONTENT_BYTES = 2 * 1024 * 1024
MAX_TOTAL_CHARACTERS = 1_500_000
# Private-use characters that mark highlighted words in search snippets.
# They are removed from text so a document can't fake a highlight.
SNIPPET_MARKERS = "\ue000\ue001"

# Tighter than pypdf's defaults (75 MB): no single stream may expand past 20 MB.
_PYPDF_LIMITS: dict[str, Any] = {
    "zlib_maximum_output_length": 20_000_000,
    "lzw_maximum_output_length": 20_000_000,
    "run_length_maximum_output_length": 20_000_000,
    "ascii85_maximum_output_length": 20_000_000,
    "brotli_maximum_output_length": 20_000_000,
    "array_based_stream_maximum_output_length": 20_000_000,
    "stream_decoding_work_maximum_length": 100_000_000,
}


@dataclass(frozen=True, slots=True)
class Paragraph:
    """A paragraph of clean text, the headings above it, and its PDF page."""

    headings: tuple[str, ...]
    text: str
    page: int | None = None


@dataclass(frozen=True, slots=True)
class Extracted:
    paragraphs: list[Paragraph]
    page_count: int | None = None


def extract(data: bytes, extension: str) -> Extracted:
    """Return the file's paragraphs. Raises FileProblem when there's no usable text."""
    if extension == "pdf":
        result = extract_pdf(data)
    elif extension == "md":
        result = Extracted(extract_markdown(_decode(data)))
    elif extension == "txt":
        result = Extracted(extract_text(_decode(data)))
    else:
        raise FileProblem("wrong_type")
    if not result.paragraphs:
        raise FileProblem("no_text" if extension == "pdf" else "empty_file")
    if sum(len(p.text) for p in result.paragraphs) > MAX_TOTAL_CHARACTERS:
        raise FileProblem("too_large")
    return result


# ---------------------------------------------------------------------------
# Cleaning
# ---------------------------------------------------------------------------

_HYPHEN_BREAK = re.compile(r"(?<=[a-z])-\n(?=[a-z])")
_SPACES = re.compile(r"[ \t\u00a0]+")
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def clean(text: str) -> str:
    """Normalize Unicode (NFKC turns ligatures like "ﬁ" into "fi"), rejoin
    words hyphenated across a line break, and tidy whitespace."""
    text = unicodedata.normalize("NFKC", text)
    text = text.translate({ord(c): None for c in SNIPPET_MARKERS})
    text = _CONTROL.sub("", text.replace("\r\n", "\n").replace("\r", "\n"))
    text = _HYPHEN_BREAK.sub("", text)
    return "\n".join(_SPACES.sub(" ", line).strip() for line in text.split("\n"))


def _decode(data: bytes) -> str:
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise FileProblem("not_utf8") from error


def _paragraphs_from_lines(text: str) -> Iterator[str]:
    """Blank lines separate paragraphs; lines inside one are joined."""
    for block in re.split(r"\n\s*\n", text):
        joined = " ".join(line.strip() for line in block.split("\n") if line.strip())
        if joined:
            yield joined


# ---------------------------------------------------------------------------
# Plain text
# ---------------------------------------------------------------------------


def extract_text(text: str) -> list[Paragraph]:
    return [Paragraph((), p) for p in _paragraphs_from_lines(clean(text))]


# ---------------------------------------------------------------------------
# Markdown
# ---------------------------------------------------------------------------


def extract_markdown(source: str) -> list[Paragraph]:
    from markdown_it import MarkdownIt

    tokens = MarkdownIt("commonmark", {"html": True}).enable("table").parse(clean(source))
    paragraphs: list[Paragraph] = []
    headings: list[tuple[int, str]] = []
    in_heading: int | None = None
    row: list[str] = []

    for index, token in enumerate(tokens):
        if token.type == "heading_open":
            in_heading = int(token.tag[1])
        elif token.type == "heading_close":
            in_heading = None
        elif token.type == "inline" and in_heading is not None:
            title = _inline_text(token.children or [])
            headings = [(level, text) for level, text in headings if level < in_heading]
            if title:
                headings.append((in_heading, title))
        elif token.type == "inline" and _inside(tokens, index, "th_open", "td_open"):
            row.append(_inline_text(token.children or []))
        elif token.type == "tr_close":
            if any(row):
                paragraphs.append(Paragraph(_path(headings), " | ".join(row)))
            row = []
        elif token.type == "inline":
            text = _inline_text(token.children or [])
            if text:
                bullet = "- " if _inside(tokens, index, "list_item_open") else ""
                paragraphs.append(Paragraph(_path(headings), bullet + text))
        elif token.type in ("fence", "code_block"):
            code = token.content.strip()
            if code:
                paragraphs.append(Paragraph(_path(headings), code))
        elif token.type == "html_block":
            text = " ".join(re.sub(r"<[^>]*>", " ", token.content).split())
            if text:
                paragraphs.append(Paragraph(_path(headings), text))
    return paragraphs


def _path(headings: Sequence[tuple[int, str]]) -> tuple[str, ...]:
    return tuple(text for _, text in headings)


def _inside(tokens: Sequence[Any], index: int, *opening: str) -> bool:
    """True when the token at `index` sits directly inside one of `opening`."""
    for previous in reversed(tokens[:index]):
        if previous.type in ("paragraph_open", "paragraph_close"):
            continue
        return bool(previous.type in opening)
    return False


def _inline_text(children: Iterable[Any]) -> str:
    """The visible text of an inline token: link text but not URLs, image alt text."""
    parts: list[str] = []
    for child in children:
        if child.type in ("text", "code_inline"):
            parts.append(child.content)
        elif child.type in ("softbreak", "hardbreak"):
            parts.append(" ")
        elif child.type == "image":
            parts.append(child.content)
    return " ".join("".join(parts).split())


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------


def extract_pdf(data: bytes) -> Extracted:
    import pypdf
    from pypdf.errors import DependencyError, FileNotDecryptedError

    try:
        with pypdf.apply_configuration(None, **_PYPDF_LIMITS):
            reader = pypdf.PdfReader(io.BytesIO(data))
            if reader.is_encrypted and reader.decrypt("") == pypdf.PasswordType.NOT_DECRYPTED:
                # Many PDFs only have an owner password (to restrict printing)
                # and open with an empty one. This one needs a real password.
                raise FileProblem("encrypted_pdf")
            page_count = len(reader.pages)
            if page_count > MAX_PAGES:
                raise FileProblem("too_large")
            pages = [_page_text(page) for page in reader.pages]
            outline = _outline(reader)
    except FileProblem:
        raise
    except (FileNotDecryptedError, DependencyError) as error:
        raise FileProblem("encrypted_pdf") from error
    except Exception as error:  # any pypdf failure on an untrusted file
        raise FileProblem("unreadable_pdf") from error

    pages = _drop_repeated_lines(pages)
    paragraphs: list[Paragraph] = []
    headings: tuple[str, ...] = ()
    for number, text in enumerate(pages, start=1):
        for piece_headings, piece in _split_at_bookmarks(text, outline.get(number, []), headings):
            headings = piece_headings
            paragraphs.extend(Paragraph(headings, p, number) for p in _pdf_paragraphs(piece))
    return Extracted(paragraphs, page_count)


def _page_text(page: Any) -> str:
    contents = page.get_contents()
    if contents is not None and len(contents.get_data()) > MAX_PAGE_CONTENT_BYTES:
        return ""
    return clean(page.extract_text(extraction_mode="plain") or "")


def _pdf_paragraphs(text: str) -> Iterator[str]:
    """PDF text has no blank lines between paragraphs, only line breaks. A
    paragraph ends at a line that stops well short of the page's widest line:
    a short line (a heading), or a shorter one ending a sentence."""
    lines = [line.strip() for line in text.split("\n")]
    widest = max((len(line) for line in lines), default=0)
    current: list[str] = []
    for line in lines:
        if line:
            current.append(line)
        short = len(line) < widest * 0.6 or (len(line) < widest * 0.85 and line.endswith((".", "!", "?", ":")))
        if current and (not line or short):
            yield " ".join(current)
            current = []
    if current:
        yield " ".join(current)


def _drop_repeated_lines(pages: list[str]) -> list[str]:
    """Remove running headers, footers and page numbers: short lines that
    appear on most pages (digits ignored, so "Page 3 of 9" counts as one line)."""
    if len(pages) < 3:
        return pages

    def key(line: str) -> str:
        return re.sub(r"\d+", "#", line.strip().lower())

    seen = Counter(k for page in pages for k in {key(line) for line in page.split("\n") if 0 < len(line.strip()) <= 80})
    repeated = {k for k, count in seen.items() if count >= max(3, len(pages) * 0.6)}
    return ["\n".join(line for line in page.split("\n") if key(line) not in repeated) for page in pages]


def _outline(reader: Any) -> dict[int, list[tuple[tuple[str, ...], str]]]:
    """Bookmarks by page number: (heading path, title) in reading order."""
    found: dict[int, list[tuple[tuple[str, ...], str]]] = {}

    def walk(items: Iterable[Any], parents: tuple[str, ...]) -> None:
        last: tuple[str, ...] = parents
        for item in items:
            if isinstance(item, list):
                walk(item, last)
                continue
            title = " ".join(clean(str(getattr(item, "title", "") or "")).split())
            page_index = reader.get_destination_page_number(item)
            if not title or page_index is None:
                continue
            last = (*parents, title)
            found.setdefault(page_index + 1, []).append((last, title))

    walk(reader.outline, ())
    return found


def _split_at_bookmarks(
    text: str, bookmarks: Sequence[tuple[tuple[str, ...], str]], current: tuple[str, ...]
) -> Iterator[tuple[tuple[str, ...], str]]:
    """Split a page where each bookmark's title appears in its text. A title
    that can't be found still starts its heading at the top of the page."""
    rest = text
    headings = current
    for path, title in bookmarks:
        match = re.search(r"(?im)^\s*" + r"\s+".join(map(re.escape, title.split())) + r"\s*$", rest)
        if match is None:
            if not rest.strip() or rest is text:
                headings = path
            continue
        before, rest = rest[: match.start()], rest[match.end() :]
        if before.strip():
            yield headings, before
        headings = path
    yield headings, rest
