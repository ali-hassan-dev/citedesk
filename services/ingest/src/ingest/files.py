"""Checks that a file is what its extension says.

Stage 2 only confirms a file is usable. Reading its text comes in Stage 3.
"""

from __future__ import annotations

PDF_EOF_WINDOW = 1024


class FileProblem(Exception):
    """The file itself is unusable. Trying again would fail the same way."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def check_file(data: bytes, extension: str) -> None:
    """Raise FileProblem with a short error code if the file can't be used."""
    if not data:
        raise FileProblem("empty_file")
    if extension == "pdf":
        _check_pdf(data)
    elif extension in ("md", "txt"):
        _check_text(data)
    else:
        raise FileProblem("wrong_type")


def _check_pdf(data: bytes) -> None:
    # Every PDF starts with "%PDF-". A PNG or Word file renamed to .pdf doesn't.
    if not data.startswith(b"%PDF-"):
        raise FileProblem("wrong_type")
    # Every complete PDF ends with "%%EOF". A cut-off download doesn't.
    if b"%%EOF" not in data[-PDF_EOF_WINDOW:]:
        raise FileProblem("damaged_file")


def _check_text(data: bytes) -> None:
    # Text files never contain NUL bytes; images and other binary files do.
    if b"\x00" in data:
        raise FileProblem("wrong_type")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise FileProblem("not_utf8") from error
    if not text.strip():
        raise FileProblem("empty_file")
