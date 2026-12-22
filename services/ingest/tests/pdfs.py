"""Builds small PDFs for tests with pypdf itself, so no extra package is needed."""

from __future__ import annotations

import io
from collections.abc import Sequence

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

LINE_HEIGHT = 14


def _escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def page_stream(lines: Sequence[str]) -> bytes:
    """Draw each line in Helvetica, top to bottom. An empty string leaves a blank line."""
    body = [f"BT /F1 11 Tf {LINE_HEIGHT} TL 72 750 Td"]
    for line in lines:
        body.append(f"({_escape(line)}) Tj T*" if line else "T*")
    body.append("ET")
    return "\n".join(body).encode("latin-1")


def make_pdf(
    pages: Sequence[Sequence[str]],
    *,
    outline: Sequence[tuple[str, int]] = (),
    user_password: str | None = None,
    owner_password: str | None = None,
    raw_streams: dict[int, bytes] | None = None,
) -> bytes:
    """A PDF with one page per entry. `outline` adds bookmarks (title, page
    index); `raw_streams` replaces a page's drawing instructions."""
    writer = PdfWriter()
    font = writer._add_object(
        DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
                NameObject("/Encoding"): NameObject("/WinAnsiEncoding"),
            }
        )
    )
    for index, lines in enumerate(pages):
        page = writer.add_blank_page(612, 792)
        stream = DecodedStreamObject()
        stream.set_data((raw_streams or {}).get(index, page_stream(lines)))
        page[NameObject("/Contents")] = writer._add_object(stream)
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
        )
    for title, page_index in outline:
        writer.add_outline_item(title=title, page_number=page_index)
    if user_password is not None or owner_password is not None:
        writer.encrypt(user_password or "", owner_password, algorithm="AES-256")
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()
