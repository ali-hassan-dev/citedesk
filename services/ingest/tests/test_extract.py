from __future__ import annotations

import pytest

from ingest import extract as extract_module
from ingest.extract import Paragraph, clean, extract
from ingest.files import FileProblem
from tests.pdfs import make_pdf


def problem(data: bytes, extension: str) -> str:
    with pytest.raises(FileProblem) as caught:
        extract(data, extension)
    return caught.value.code


# ---------------------------------------------------------------------------
# Cleaning
# ---------------------------------------------------------------------------


def test_nfkc_turns_ligatures_and_full_width_letters_into_plain_ones() -> None:
    assert clean("the \ufb01rst \uff21\uff22\uff23 offer") == "the first ABC offer"


def test_words_hyphenated_across_lines_are_rejoined() -> None:
    assert clean("deliv-\nery and well-\nKnown") == "delivery and well-\nKnown"


def test_snippet_markers_and_control_characters_are_removed() -> None:
    assert clean("a\ue000b\ue001c\x07d") == "abcd"


def test_spaces_are_tidied_and_line_endings_unified() -> None:
    assert clean("  one\u00a0\u00a0two \r\nthree\rfour  ") == "one two\nthree\nfour"


# ---------------------------------------------------------------------------
# Plain text and Markdown
# ---------------------------------------------------------------------------


def test_text_paragraphs_are_split_at_blank_lines() -> None:
    result = extract(b"First line\ncontinues here.\n\n\nSecond paragraph.", "txt")
    assert [p.text for p in result.paragraphs] == ["First line continues here.", "Second paragraph."]
    assert result.page_count is None


def test_markdown_headings_become_a_path() -> None:
    source = b"# Shipping\n\nIntro.\n\n## Europe\n\nThree days.\n\n## Asia\n\nFive days.\n\n# Returns\n\nThirty days."
    assert extract(source, "md").paragraphs == [
        Paragraph(("Shipping",), "Intro."),
        Paragraph(("Shipping", "Europe"), "Three days."),
        Paragraph(("Shipping", "Asia"), "Five days."),
        Paragraph(("Returns",), "Thirty days."),
    ]


def test_markdown_hash_signs_in_code_are_not_headings() -> None:
    source = b"# Setup\n\n```\n# not a heading\nrun it\n```\n"
    assert extract(source, "md").paragraphs == [Paragraph(("Setup",), "# not a heading\nrun it")]


def test_markdown_keeps_link_text_and_drops_urls() -> None:
    result = extract(b"See [our returns page](https://example.test/returns) and ![a tent](tent.png).", "md")
    assert [p.text for p in result.paragraphs] == ["See our returns page and a tent."]


def test_markdown_lists_tables_and_html_keep_their_text() -> None:
    source = (
        b"# Sizes\n\n- Small\n- Large\n\n"
        b"| Size | Fits |\n| --- | --- |\n| S | 1 person |\n\n"
        b"<div><b>Note:</b> heavy</div>\n"
    )
    assert [p.text for p in extract(source, "md").paragraphs] == [
        "- Small",
        "- Large",
        "Size | Fits",
        "S | 1 person",
        "Note: heavy",
    ]


def test_markdown_with_no_text_is_an_empty_file() -> None:
    assert problem(b"# \n\n---\n", "md") == "empty_file"


def test_unknown_extensions_are_refused() -> None:
    assert problem(b"hello", "docx") == "wrong_type"


def test_invalid_utf8_is_refused() -> None:
    assert problem(b"caf\xe9", "txt") == "not_utf8"


def test_too_much_text_is_too_large(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(extract_module, "MAX_TOTAL_CHARACTERS", 10)
    assert problem(b"More than ten characters.", "txt") == "too_large"


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------


def test_pdf_paragraphs_know_their_page() -> None:
    result = extract(make_pdf([["Tents keep you dry."], ["Stoves boil water."]]), "pdf")
    assert result.page_count == 2
    assert result.paragraphs == [Paragraph((), "Tents keep you dry.", 1), Paragraph((), "Stoves boil water.", 2)]


def test_pdf_lines_are_grouped_into_paragraphs() -> None:
    pdf = make_pdf(
        [
            [
                "Care and cleaning",
                "Wash the tent with cold water and a soft sponge. Never put it in a washing",
                "machine or a dryer, because the coating will peel.",
                "Storage",
                "Dry the tent fully before you pack it away for the season, or mould will grow",
                "on the fabric within days.",
            ]
        ]
    )
    assert [p.text for p in extract(pdf, "pdf").paragraphs] == [
        "Care and cleaning",
        "Wash the tent with cold water and a soft sponge. Never put it in a washing machine or a dryer, "
        "because the coating will peel.",
        "Storage",
        "Dry the tent fully before you pack it away for the season, or mould will grow on the fabric within days.",
    ]


def test_pdf_bookmarks_become_headings_and_their_title_lines_are_dropped() -> None:
    pdf = make_pdf(
        [["Returns", "Thirty days to send it back."], ["Shipping", "Three to five days."]],
        outline=[("Returns", 0), ("Shipping", 1)],
    )
    assert extract(pdf, "pdf").paragraphs == [
        Paragraph(("Returns",), "Thirty days to send it back.", 1),
        Paragraph(("Shipping",), "Three to five days.", 2),
    ]


def test_a_bookmark_in_the_middle_of_a_page_splits_it() -> None:
    pdf = make_pdf([["Intro text here.", "Warranty", "Two years on tents."]], outline=[("Warranty", 0)])
    assert extract(pdf, "pdf").paragraphs == [
        Paragraph((), "Intro text here.", 1),
        Paragraph(("Warranty",), "Two years on tents.", 1),
    ]


def test_a_bookmark_whose_title_is_not_on_the_page_starts_at_the_top() -> None:
    pdf = make_pdf([["Two years on tents."]], outline=[("Warranty terms", 0)])
    assert extract(pdf, "pdf").paragraphs == [Paragraph(("Warranty terms",), "Two years on tents.", 1)]


def test_running_headers_and_page_numbers_are_dropped() -> None:
    facts = ["Tents keep you dry.", "Stoves boil water.", "Packs carry gear.", "Boots grip rock."]
    pages = [["Trailhead Outfitters help guide", fact, f"Page {n} of 4"] for n, fact in enumerate(facts, start=1)]
    texts = [p.text for p in extract(make_pdf(pages), "pdf").paragraphs]
    assert texts == facts


def test_a_pdf_without_text_has_no_text() -> None:
    assert problem(make_pdf([[], []]), "pdf") == "no_text"


def test_a_pdf_with_a_user_password_is_encrypted() -> None:
    assert problem(make_pdf([["Secret"]], user_password="open sesame"), "pdf") == "encrypted_pdf"


def test_a_pdf_with_only_an_owner_password_opens() -> None:
    result = extract(make_pdf([["Readable"]], owner_password="owner"), "pdf")
    assert [p.text for p in result.paragraphs] == ["Readable"]


def test_too_many_pages_is_too_large(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(extract_module, "MAX_PAGES", 2)
    assert problem(make_pdf([["One"], ["Two"], ["Three"]]), "pdf") == "too_large"


@pytest.mark.parametrize(
    "data",
    [
        b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
        b"%PDF-1.7\ngarbage that is not a PDF at all\n%%EOF\n",
        make_pdf([["Fine"]])[:-200] + b"\n%%EOF\n",
    ],
)
def test_broken_pdfs_are_unreadable(data: bytes) -> None:
    assert problem(data, "pdf") == "unreadable_pdf"


def test_any_error_inside_pypdf_becomes_unreadable(monkeypatch: pytest.MonkeyPatch) -> None:
    def explode(*_: object, **__: object) -> None:
        raise RecursionError("deeply nested")

    monkeypatch.setattr("pypdf.PdfReader", explode)
    assert problem(make_pdf([["Fine"]]), "pdf") == "unreadable_pdf"
