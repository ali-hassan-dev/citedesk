from __future__ import annotations

import pytest

from ingest import chunking
from ingest.chunking import MAX_TOKENS, MIN_TOKENS, Section, section_text, split_sections
from ingest.extract import Paragraph


def count(text: str) -> int:
    """One token per word, plus [CLS] and [SEP]."""
    return len(text.split()) + 2


def words(n: int, word: str = "gear") -> str:
    return " ".join([word] * n)


def sentence(n: int, word: str = "gear") -> str:
    """n words ending with a full stop, starting with a capital."""
    return (word.capitalize() + " " + words(n - 1, word)).strip() + "."


def split(*paragraphs: Paragraph) -> list[Section]:
    sections = split_sections(paragraphs, count)
    for section in sections:
        assert section.token_count == count(section_text(section.heading, section.content))
        assert section.token_count <= MAX_TOKENS
    return sections


def test_short_paragraphs_under_one_heading_make_one_section() -> None:
    [section] = split(Paragraph(("Returns",), sentence(30)), Paragraph(("Returns",), sentence(30, "kit")))
    assert section.heading == "Returns"
    assert section.content == sentence(30) + "\n\n" + sentence(30, "kit")
    assert section.ordinal == 0


def test_the_heading_path_is_joined_and_counted() -> None:
    [section] = split(Paragraph(("Shipping", "Europe"), sentence(60)))
    assert section.heading == "Shipping > Europe"
    assert section.token_count == 60 + 3 + 2  # the text, "Shipping > Europe" and the two specials


def test_sections_never_mix_headings() -> None:
    sections = split(Paragraph(("A",), sentence(100)), Paragraph(("B",), sentence(100, "kit")))
    assert [s.heading for s in sections] == ["A", "B"]


def test_paragraphs_are_packed_until_the_limit() -> None:
    paragraphs = [Paragraph(("Guide",), sentence(100, f"w{n}")) for n in range(9)]
    sections = split(*paragraphs)
    assert len(sections) == 3
    # Each section starts at a paragraph, apart from the carried-over sentence.
    assert all(s.token_count > MAX_TOKENS - 120 for s in sections[:-1])


def test_a_new_section_repeats_the_last_sentences_of_the_previous_one() -> None:
    first = " ".join(sentence(20, f"a{n}") for n in range(20))  # 400 words
    second = " ".join(sentence(20, f"b{n}") for n in range(10))  # 200 words
    sections = split(Paragraph(("Guide",), first), Paragraph(("Guide",), second))
    assert len(sections) == 2
    last_two = sentence(20, "a18") + " " + sentence(20, "a19")
    assert sections[0].content.endswith(last_two)
    assert sections[1].content.startswith(last_two)


def test_a_long_paragraph_is_split_at_sentences() -> None:
    long = " ".join(sentence(30, f"s{n}") for n in range(30))  # 900 words
    sections = split(Paragraph((), long))
    assert len(sections) >= 2
    for section in sections:
        assert section.content.endswith(".")


def test_a_sentence_longer_than_a_section_is_split_by_words() -> None:
    sections = split(Paragraph((), words(1000) + "."))
    assert len(sections) >= 3
    assert sum(len(s.content.split()) for s in sections) >= 1000


def test_one_huge_word_is_cut_by_characters() -> None:
    def by_characters(text: str) -> int:
        return len(text) // 4 + 2

    huge = "x" * 4000
    sections = split_sections([Paragraph((), huge)], by_characters)
    assert len(sections) >= 2
    assert "".join(s.content for s in sections) == huge
    assert all(by_characters(s.content) <= MAX_TOKENS for s in sections)


def test_small_sections_are_merged_into_the_next_one() -> None:
    sections = split(
        Paragraph(("Intro",), "Welcome."),
        Paragraph(("Returns",), sentence(100)),
    )
    [section] = sections
    assert section.heading == "Returns"
    assert section.content.startswith("Intro: Welcome.\n\n")


def test_a_small_last_section_is_merged_into_the_previous_one() -> None:
    sections = split(Paragraph(("Returns",), sentence(100)), Paragraph(("Contact",), "Email us."))
    [section] = sections
    assert section.heading == "Returns"
    assert section.content.endswith("\n\nContact: Email us.")


def test_small_sections_stay_when_merging_would_not_fit() -> None:
    sections = split(
        Paragraph(("Big",), sentence(446)),
        Paragraph(("Tiny",), "Short note."),
        Paragraph(("Big too",), sentence(446, "kit")),
    )
    assert [s.heading for s in sections] == ["Big", "Tiny", "Big too"]
    assert sections[1].token_count < MIN_TOKENS


def test_pages_span_the_paragraphs_a_section_holds() -> None:
    [section] = split(Paragraph((), sentence(30), 3), Paragraph((), sentence(30, "kit"), 4))
    assert (section.page_start, section.page_end) == (3, 4)


def test_text_without_pages_has_none() -> None:
    [section] = split(Paragraph((), sentence(50)))
    assert (section.page_start, section.page_end) == (None, None)


def test_a_very_long_heading_path_keeps_only_its_last_part() -> None:
    headings = tuple(words(100, f"h{n}") for n in range(5))
    [section] = split(Paragraph(headings, sentence(50)))
    assert section.heading == headings[-1][:200]


def test_ordinals_count_up_from_zero() -> None:
    sections = split(*[Paragraph((f"H{n}",), sentence(100)) for n in range(5)])
    assert [s.ordinal for s in sections] == [0, 1, 2, 3, 4]


def test_as_row_has_every_column_the_database_needs() -> None:
    [section] = split(Paragraph(("Returns",), sentence(50), 2))
    assert set(section.as_row()) == {"ordinal", "heading", "content", "page_start", "page_end", "token_count"}


def test_section_text_puts_the_heading_first() -> None:
    assert section_text("Returns", "Thirty days.") == "Returns\n\nThirty days."
    assert section_text("", "Thirty days.") == "Thirty days."


@pytest.mark.parametrize("n", [0, 1])
def test_no_paragraphs_make_no_sections(n: int) -> None:
    assert split_sections([Paragraph((), "")] * n, count) == []


def test_a_tokenizer_whose_counts_do_not_add_up_still_gets_sections_that_fit() -> None:
    def joins_cost_extra(text: str) -> int:
        # Pretend every line break costs 20 tokens.
        return count(text) + 20 * text.count("\n")

    paragraphs = [Paragraph(("Guide",), sentence(40, f"w{n}")) for n in range(30)]
    sections = split_sections(paragraphs, joins_cost_extra)
    assert all(s.token_count <= MAX_TOKENS for s in sections)
    assert all(s.token_count == joins_cost_extra(section_text(s.heading, s.content)) for s in sections)


def test_the_limit_leaves_headroom_under_the_models_512() -> None:
    assert MAX_TOKENS <= 512 - 50
    assert chunking.OVERLAP_TOKENS < MAX_TOKENS // 4
