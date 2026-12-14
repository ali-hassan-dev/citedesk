from __future__ import annotations

import pytest

from ingest.files import FileProblem, check_file

PNG = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01"
SMALL_PDF = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"


def problem(data: bytes, extension: str) -> str:
    with pytest.raises(FileProblem) as caught:
        check_file(data, extension)
    return caught.value.code


@pytest.mark.parametrize(
    ("data", "extension"),
    [
        (SMALL_PDF, "pdf"),
        (b"# Returns\n\nYou can return items within 30 days.\n", "md"),
        (b"Shipping takes 3 to 5 days.", "txt"),
        ("﻿Café مرحبا \U0001f44b".encode(), "txt"),
    ],
)
def test_good_files_pass(data: bytes, extension: str) -> None:
    check_file(data, extension)


def test_renamed_png_saved_as_pdf_fails_as_wrong_type() -> None:
    assert problem(PNG, "pdf") == "wrong_type"


def test_truncated_pdf_fails_as_damaged() -> None:
    assert problem(SMALL_PDF[: len(SMALL_PDF) // 2], "pdf") == "damaged_file"


def test_pdf_eof_must_be_near_the_end() -> None:
    assert problem(SMALL_PDF + b"x" * 2000, "pdf") == "damaged_file"


@pytest.mark.parametrize("extension", ["pdf", "md", "txt"])
def test_empty_files_fail(extension: str) -> None:
    assert problem(b"", extension) == "empty_file"


@pytest.mark.parametrize("data", [b"   \n\t  ", b"\xef\xbb\xbf", b"\xef\xbb\xbf  \n"])
def test_whitespace_only_text_fails_as_empty(data: bytes) -> None:
    assert problem(data, "md") == "empty_file"


def test_text_with_nul_bytes_fails_as_wrong_type() -> None:
    assert problem(PNG, "txt") == "wrong_type"


def test_text_that_is_not_utf8_fails() -> None:
    assert problem("Café".encode("latin-1"), "txt") == "not_utf8"


def test_unknown_extensions_fail() -> None:
    assert problem(b"hello", "docx") == "wrong_type"
