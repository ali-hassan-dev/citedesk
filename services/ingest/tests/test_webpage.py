"""Reading a web page: the title, the main text, and what is left out."""

from __future__ import annotations

import pytest

from ingest.files import FileProblem
from ingest.webpage import MAX_PIECES, MAX_TITLE_CHARACTERS, WebPage, address_title, read_page, rebuild

URL = "https://example.com/help/returns"
FILLER = "Unworn items can be returned within 30 days of delivery for a full refund. " * 4


def read(body: str, title: str = "Returns", url: str = URL) -> WebPage:
    return read_page(f"<!doctype html><html><head><title>{title}</title></head><body>{body}</body></html>", url)


def texts(page: WebPage) -> list[str]:
    return [paragraph.text for paragraph in page.paragraphs]


# ---------------------------------------------------------------------------
# Main text
# ---------------------------------------------------------------------------


def test_the_main_part_is_read_and_the_rest_of_the_site_is_not() -> None:
    page = read(f"""
      <header><a href="/">Acme</a></header>
      <nav><ul><li><a href="/shipping">Shipping</a></li></ul></nav>
      <main>
        <nav>Home / Help / Returns</nav>
        <h1>Returns</h1>
        <p>{FILLER}</p>
        <button>Copy link</button>
        <script>track()</script><style>p {{ color: red }}</style>
      </main>
      <aside>Popular articles</aside>
      <footer>Copyright Acme</footer>
    """)
    assert texts(page) == [FILLER.strip()]
    assert page.paragraphs[0].headings == ("Returns",)
    assert page.paragraphs[0].page is None


def test_headings_nest_and_lose_their_permalink_signs() -> None:
    page = read("""
      <h1>Returns</h1><p>Intro.</p>
      <h2>Refunds<a href="#refunds">\u00b6</a></h2><p>Five days.</p>
      <h3>Gift cards</h3><p>Not refunded.</p>
      <h2>Exchanges</h2><p>Free.</p>
      <h2> </h2><p>Still exchanges.</p>
    """)
    assert [(p.headings, p.text) for p in page.paragraphs] == [
        (("Returns",), "Intro."),
        (("Returns", "Refunds"), "Five days."),
        (("Returns", "Refunds", "Gift cards"), "Not refunded."),
        (("Returns", "Exchanges"), "Free."),
        (("Returns", "Exchanges"), "Still exchanges."),
    ]


def test_lists_tables_code_and_line_breaks() -> None:
    page = read("""
      <p>Send it<br>back <b>un</b>worn.</p>
      <ul><li>Box</li><li><p>Label</p><p>Printed</p></li><li>Outer<ul><li>Inner</li></ul></li></ul>
      <table><thead><tr><th>Region</th><th>Days</th></tr></thead>
        <tr><td>UK</td><td><p>3</p></td></tr><tr><td></td></tr></table>
      <pre>curl  -X POST
  /returns</pre>
      <dl><dt>RMA</dt><dd>Return number</dd></dl>
    """)
    assert texts(page) == [
        "Send it back unworn.",
        "- Box",
        "- Label",
        "Printed",
        "- Outer",
        "- Inner",
        "Region | Days",
        "UK | 3",
        "curl -X POST\n/returns",
        "RMA",
        "Return number",
    ]


def test_closed_faq_answers_inside_the_main_part_are_kept() -> None:
    page = read(f"""<main><h1>FAQ</h1><p>{FILLER}</p>
      <h2>Is it free?</h2><div hidden aria-hidden="true"><p>Yes, within the UK.</p></div>
      <details><summary>How long?</summary><p>30 days.</p></details></main>""")
    assert texts(page)[1:] == ["Yes, within the UK.", "How long?", "30 days."]


def test_without_a_main_part_hidden_menus_and_the_site_header_are_left_out() -> None:
    page = read("""
      <header>Acme</header><div hidden>Menu</div><div aria-hidden="true">Popup</div>
      <div role="navigation">Links</div><div role="dialog">Accept cookies?</div>
      <div><p>Returns are free.</p></div>""")
    assert texts(page) == ["Returns are free."]


def test_a_note_is_kept_and_a_list_of_links_is_not() -> None:
    page = read(f"""<main><p>{FILLER}</p>
      <aside>Note: gift cards can't be returned. See the <a href="/x">rules</a>.</aside>
      <aside><a href="/a">Shipping times</a> <a href="/b">Order tracking</a></aside></main>""")
    assert texts(page)[1:] == ["Note: gift cards can't be returned. See the rules."]


def test_an_almost_empty_main_part_falls_back_to_the_whole_page() -> None:
    page = read("<main>Loading</main><div><p>Returns are free.</p></div>")
    assert texts(page) == ["Loading", "Returns are free."]


def test_a_single_article_is_the_main_part_but_several_are_not() -> None:
    one = read(f"<div>Site news</div><article><p>{FILLER}</p></article>")
    assert texts(one) == [FILLER.strip()]
    two = read(f"<article><p>{FILLER}</p></article><article><p>{FILLER}</p></article>")
    assert len(two.paragraphs) == 2


@pytest.mark.parametrize(
    "body", ["", "<script>render()</script><noscript>Turn on JavaScript</noscript>", "<nav>Home</nav>"]
)
def test_a_page_without_readable_text_is_refused(body: str) -> None:
    with pytest.raises(FileProblem) as caught:
        read(body)
    assert caught.value.code == "page_no_text"


def test_far_too_much_text_is_refused() -> None:
    with pytest.raises(FileProblem) as caught:
        read(f"<p>{'word ' * 300_001}</p>")
    assert caught.value.code == "page_too_large"


# Each of these is small enough to download, and kept selectolax's parser busy
# for seconds or minutes before the HTML was rebuilt first.
HOSTILE = {
    "nested tags": ("<div>" * 50_000, "<div>", 512),
    "nested inline tags": ("<b>" * 50_000, "<b>", 512),
    "closing tags alone": ("</b>" * 100_000, "</b>", 0),
    "different attributes": ("<div" + "".join(f" a{n}" for n in range(100_000)) + ">", " a", 0),
}


@pytest.mark.parametrize(("html", "piece", "limit"), HOSTILE.values(), ids=HOSTILE.keys())
def test_a_page_built_to_be_slow_is_cut_down_before_parsing(html: str, piece: str, limit: int) -> None:
    assert rebuild(html).count(piece) == limit
    assert "Returns are free." in " ".join(texts(read(html + "<p>Returns are free.</p>")))


@pytest.mark.parametrize("piece", ["<p>", "</p>", "<p>x", "<", "<tr><td>x"])
def test_a_page_with_far_too_many_tags_is_refused(piece: str) -> None:
    with pytest.raises(FileProblem, match="page_too_large"):
        read(piece * (MAX_PIECES + 1))


def test_a_giant_title_and_heading_do_not_slow_the_reader_down() -> None:
    html = "<title>" + "|a" * 400_000 + "</title><h1>" + "a|" * 300_000 + "b</h1><p>Text.</p>"
    page = read_page(html, "https://example.com/")
    assert len(page.title) == MAX_TITLE_CHARACTERS
    assert page.paragraphs[-1].headings == ()


def test_a_very_long_heading_is_read_as_text() -> None:
    long = "All returns need a receipt. " * 10
    page = read(f"<h1>Returns</h1><h2>{long}</h2><p>Text.</p>")
    assert [(p.headings, p.text) for p in page.paragraphs] == [(("Returns",), long.strip()), (("Returns",), "Text.")]


def test_the_fingerprint_covers_headings_and_text() -> None:
    pages = [
        "<h1>A</h1><p>x</p><p>y</p>",
        "<h1>B</h1><p>x</p><p>y</p>",
        "<h1>A</h1><p>x</p><h1>B</h1><p>y</p>",
        "<p>x y</p>",
    ]
    assert len({read(html).sha256 for html in pages}) == len(pages)


def test_rebuilding_keeps_the_text_and_only_the_attributes_we_use() -> None:
    html = """<!-- note --><div class="a" role='main' data-x="<b>" hidden onclick=x()>5 &lt; 6 &amp;&nbsp;7</p></div>
<script>if (a < b) "<p>"</script><img src=x alt=y><br/><p>one<p>two"""
    assert rebuild(html) == ('<div role="main" hidden="">5 &lt; 6 &amp;\u00a07</div>\n<br><p>one<p>two')


def test_a_page_cannot_fake_a_search_highlight() -> None:
    assert texts(read("<p>Free \ue000returns\ue001</p>")) == ["Free returns"]


# ---------------------------------------------------------------------------
# Title
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("title", "heading", "expected"),
    [
        ("  Returns \n &amp;  refunds ", "Something else", "Returns & refunds"),
        ("Returns - Acme Help", "Returns", "Returns"),
        ("Acme Help | Returns", "Returns", "Returns"),
        ("Returns \u2014 Acme 3.1 documentation", "Returns\u00b6", "Returns"),
        ("Returns policy", "Returns", "Returns policy"),
        ("Acme | Help", "Welcome", "Acme | Help"),
        ("Re\u202eturns\u200b\x07", "", "Returns"),
        ("", "Returns", "example.com/help/returns"),
        ("   ", "", "example.com/help/returns"),
    ],
)
def test_the_title_is_tidied(title: str, heading: str, expected: str) -> None:
    assert read(f"<h1>{heading}</h1><p>Text.</p>", title).title == expected


def test_a_long_title_is_cut_at_a_word() -> None:
    title = read("<p>Text.</p>", "How to return an item you bought online " * 4).title
    assert title == "How to return an item you bought online How to return an item you bought..."
    assert len(title) <= MAX_TITLE_CHARACTERS
    assert read("<p>Text.</p>", "a" * 200).title == "a" * 77 + "..."
    assert read("<p>Text.</p>", "a" * 80).title == "a" * 80


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("https://example.com/", "example.com"),
        ("https://example.com/help/?a=1#top", "example.com/help"),
        ("https://example.com/caf%C3%A9%0A", "example.com/caf\u00e9"),
        ("https://example.com/" + "a" * 100, "example.com/" + "a" * 65 + "..."),
    ],
)
def test_the_address_stands_in_for_a_missing_title(url: str, expected: str) -> None:
    assert address_title(url) == expected


# ---------------------------------------------------------------------------
# Fingerprint
# ---------------------------------------------------------------------------


def test_the_fingerprint_follows_the_text_and_not_the_html() -> None:
    first = read("<h1>Returns</h1><p>Free.</p><script>nonce=1</script>")
    same = read('<h1 class="big">Returns</h1>\n<p data-t="2">Free.</p><script>nonce=2</script>')
    changed = read("<h1>Returns</h1><p>Paid.</p>")
    moved = read("<h1>Exchanges</h1><p>Free.</p>")
    assert first.sha256 == same.sha256
    assert len({first.sha256, changed.sha256, moved.sha256}) == 3
