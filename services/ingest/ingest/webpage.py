"""Reads a web page's title and main text, as paragraphs under their headings.

selectolax (MIT licence) parses the HTML the way a browser does, broken pages
included. We then pick the part of the page that holds the article and walk
it from top to bottom. Menus, sidebars, footers, buttons and scripts are left
out, so search finds the answer and not the site's navigation.

The page is untrusted, and selectolax's parser can be made very slow: one tag
with 100,000 different attributes kept it busy for over 80 seconds. So the
HTML is rebuilt first, as plain tags with only the three attributes we use and
limits on nesting and on the number of tags. Whatever the page looked like,
the parser sees something simple. That matters because the free plan's CPU time is shared by everyone.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from collections import Counter
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from html import escape
from html.parser import HTMLParser
from urllib.parse import unquote, urlsplit

from selectolax.lexbor import LexborHTMLParser, LexborNode

from ingest.extract import MAX_TOTAL_CHARACTERS, Paragraph, clean
from ingest.files import FileProblem

MAX_TITLE_CHARACTERS = 80
# Tags nested deeper than this are dropped and their text is kept. Browsers
# stop at about the same depth; the help pages we tried go down to 41.
MAX_DEPTH = 512
# Opening tags, closing tags and pieces of text. The help pages we tried have
# up to 4,000 tags; a page over this limit is refused.
MAX_PIECES = 200_000
# A longer "heading" is body text in big letters, so it is read as text.
MAX_HEADING_CHARACTERS = 200
# Enough of a <title> to recognise the page's name in it.
MAX_TITLE_READ = 300
# How many <main> or <article> tags we compare to find the page's main part.
MAX_MAIN_CANDIDATES = 50
# A <main> or <article> with less text than this is probably an empty shell.
MIN_MAIN_CHARACTERS = 200
# A sidebar inside the article is kept when it reads like a note, and left
# out when at least this share of it is links.
LINK_LIST_SHARE = 0.5

_HEADINGS = {"h1": 1, "h2": 2, "h3": 3, "h4": 4, "h5": 5, "h6": 6}
_BLOCKS = frozenset(_HEADINGS) | {
    "address",
    "article",
    "aside",
    "blockquote",
    "body",
    "caption",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "header",
    "hr",
    "legend",
    "li",
    "main",
    "ol",
    "p",
    "pre",
    "section",
    "summary",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
}
_SKIPPED = frozenset(
    {
        "audio",
        "button",
        "canvas",
        "datalist",
        "dialog",
        "embed",
        "footer",
        "head",
        "iframe",
        "input",
        "math",
        "menu",
        "nav",
        "noscript",
        "object",
        "option",
        "script",
        "select",
        "style",
        "svg",
        "template",
        "textarea",
        "title",
        "video",
    }
)
_SKIPPED_ROLES = frozenset(
    {
        "alertdialog",
        "banner",
        "contentinfo",
        "dialog",
        "menu",
        "menubar",
        "navigation",
        "search",
        "tablist",
        "toolbar",
        "tooltip",
    }
)
# Signs that link to a heading, printed next to it by documentation tools.
_PERMALINK_SIGNS = "\u00b6\u00a7#"
# What sites put between a page's name and their own: | - : and longer dashes, dots and arrows.
_SEPARATOR = r"\s*[|:\-\u2013\u2014\u00b7\u2022\u00ab\u00bb<>]\s*"


# Tags that never have anything inside them.
_VOID = frozenset(
    ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]
)
# Tags the parser closes by itself ("<p>one<p>two"), so they don't add depth.
_SELF_CLOSING = frozenset(
    [
        "body",
        "caption",
        "colgroup",
        "dd",
        "dt",
        "head",
        "html",
        "li",
        "p",
        "rp",
        "rt",
        "tbody",
        "td",
        "tfoot",
        "th",
        "thead",
        "tr",
    ]
)
# Tags that carry no text of ours, and one that would swallow the rest of the page.
_DROPPED = frozenset(["img", "link", "meta", "optgroup", "option", "plaintext", "source", "track"])
_RAW_TEXT = frozenset(["script", "style"])
_KEPT_ATTRIBUTES = frozenset(["aria-hidden", "hidden", "role"])


@dataclass(frozen=True, slots=True)
class WebPage:
    title: str
    paragraphs: list[Paragraph]

    @property
    def sha256(self) -> str:
        """A fingerprint of the text people read. The HTML itself changes on
        every visit (timestamps, one-time tokens) even when the text doesn't."""
        digest = hashlib.sha256()
        headings: tuple[str, ...] = ()
        for paragraph in self.paragraphs:
            if paragraph.headings != headings:
                headings = paragraph.headings
                digest.update(("\n#" + "\t".join(headings)).encode())
            digest.update(("\n" + paragraph.text).encode())
        return digest.hexdigest()


def read_page(html: str, url: str) -> WebPage:
    """Return the page's title and text. Raises FileProblem when it has no text."""
    tree = LexborHTMLParser(rebuild(html))
    body = tree.body
    if body is None:
        raise FileProblem("page_no_text")
    main = _main_part(tree)
    paragraphs = list(_paragraphs(main, whole_page=False)) if main is not None else []
    if not paragraphs:
        paragraphs = list(_paragraphs(body, whole_page=True))
    if not paragraphs:
        raise FileProblem("page_no_text")
    if sum(len(p.text) for p in paragraphs) > MAX_TOTAL_CHARACTERS:
        raise FileProblem("page_too_large")
    return WebPage(_title(tree, url), paragraphs)


# ---------------------------------------------------------------------------
# Rebuilding the HTML
# ---------------------------------------------------------------------------


def rebuild(html: str) -> str:
    """The same page as plain, bounded HTML that is safe to give the parser."""
    rebuilder = _Rebuilder()
    rebuilder.feed(html)
    rebuilder.close()
    return "".join(rebuilder.parts)


class _Rebuilder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._open: Counter[str] = Counter()
        self._depth = 0
        self._in_raw_text = False
        self._pieces = 0

    def _count(self) -> None:
        self._pieces += 1
        if self._pieces > MAX_PIECES:
            raise FileProblem("page_too_large")

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._count()
        self._in_raw_text = tag in _RAW_TEXT
        if tag in _DROPPED or self._in_raw_text:
            return
        if tag not in _VOID:
            if tag not in _SELF_CLOSING:
                if self._depth >= MAX_DEPTH:
                    return
                self._depth += 1
            self._open[tag] += 1
        kept = {name: value or "" for name, value in attrs if name in _KEPT_ATTRIBUTES}
        self.parts.append(f"<{tag}{''.join(f' {name}="{escape(value)}"' for name, value in kept.items())}>")

    def handle_endtag(self, tag: str) -> None:
        self._count()
        self._in_raw_text = False
        # A closing tag without an opening one is dropped.
        if self._open[tag] > 0:
            self._open[tag] -= 1
            if tag not in _SELF_CLOSING:
                self._depth -= 1
            self.parts.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        self._count()
        if not self._in_raw_text:
            self.parts.append(escape(data.replace("\0", ""), quote=False))


# ---------------------------------------------------------------------------
# Title
# ---------------------------------------------------------------------------


def _title(tree: LexborHTMLParser, url: str) -> str:
    """The page's own title, tidied and at most 80 characters. Without one,
    the host and path of its address."""
    node = tree.css_first("head title") or tree.css_first("title")
    title = _one_line(node.text())[:MAX_TITLE_READ] if node is not None else ""
    heading = tree.css_first("h1")
    name = _one_line(heading.text()).strip(_PERMALINK_SIGNS + " ")[:MAX_TITLE_READ] if heading is not None else ""
    # "Returns - Acme Help" and "Acme Help | Returns" both become "Returns"
    # when the page's main heading says that is its name.
    if name and (
        re.match(re.escape(name) + _SEPARATOR, title, re.IGNORECASE)
        or re.search(_SEPARATOR + re.escape(name) + "$", title, re.IGNORECASE)
    ):
        title = name
    return shorten(title or address_title(url))


def address_title(url: str) -> str:
    """ "example.com/help/returns", for pages without a title."""
    parts = urlsplit(url)
    return shorten(_one_line((parts.hostname or "") + unquote(parts.path).rstrip("/")) or "Web page")


def shorten(text: str, limit: int = MAX_TITLE_CHARACTERS) -> str:
    """Cut at a space when there is one near the end, and mark the cut."""
    if len(text) <= limit:
        return text
    cut = text[: limit - 3]
    space = cut.rfind(" ")
    if space > limit // 2:
        cut = cut[:space]
    return cut.rstrip() + "..."


def _one_line(text: str) -> str:
    """One line without control or invisible formatting characters."""
    joined = " ".join(clean(text).split())
    return "".join(c for c in joined if not unicodedata.category(c).startswith("C")).strip()


# ---------------------------------------------------------------------------
# Main text
# ---------------------------------------------------------------------------


def _main_part(tree: LexborHTMLParser) -> LexborNode | None:
    """The page's <main>, or its only <article>. None means: read the whole body."""
    mains = [n for n in tree.css("main, [role=main]")[:MAX_MAIN_CANDIDATES] if _length(n) >= MIN_MAIN_CHARACTERS]
    if mains:
        return max(mains, key=_length)
    articles = [n for n in tree.css("article")[:MAX_MAIN_CANDIDATES] if _length(n) >= MIN_MAIN_CHARACTERS]
    return articles[0] if len(articles) == 1 else None


def _length(node: LexborNode) -> int:
    return len(node.text(separator=" ").strip())


def _paragraphs(root: LexborNode, *, whole_page: bool) -> Iterator[Paragraph]:
    """Walk the tree in reading order. No recursion, so a page that nests tags
    a hundred thousand deep can't exhaust the stack."""
    headings: list[tuple[int, str]] = []
    inline: list[str] = []
    rows: list[list[str]] = []
    bullet = False
    heading_level: int | None = None
    pre_depth = 0

    def flush() -> Iterator[Paragraph]:
        nonlocal bullet
        text = clean("".join(inline))
        inline.clear()
        text = text.strip() if pre_depth else " ".join(text.split())
        if not text:
            return
        if heading_level is not None and len(text) <= MAX_HEADING_CHARACTERS:
            title = text.strip(_PERMALINK_SIGNS + " ")
            if title:
                headings[:] = [(level, name) for level, name in headings if level < heading_level]
                headings.append((heading_level, title))
        elif rows:
            rows[-1].append(text)
        else:
            yield Paragraph(_path(headings), f"- {text}" if bullet else text)
        bullet = False

    node: LexborNode | None = root
    while node is not None:
        tag = node.tag or ""
        descend = False
        if node.is_text_node:
            inline.append(node.text_content or "")
        elif tag == "br":
            inline.append("\n" if pre_depth else " ")
        elif node.is_element_node and not (node.mem_id != root.mem_id and _is_skipped(node, tag, whole_page)):
            descend = True
            if tag in _BLOCKS:
                yield from flush()
            if tag in _HEADINGS:
                heading_level = _HEADINGS[tag]
            elif tag == "pre":
                pre_depth += 1
            elif tag == "tr":
                rows.append([])
            elif tag == "li":
                bullet = True

        if descend and node.child is not None:
            node = node.child
            continue

        # Leave this node, and every parent it was the last child of.
        leaving: LexborNode | None = node
        entered = descend
        while leaving is not None:
            tag = leaving.tag or ""
            if entered and tag in _BLOCKS:
                yield from flush()
                if tag in _HEADINGS:
                    heading_level = None
                elif tag == "pre":
                    pre_depth -= 1
                elif tag == "li":
                    bullet = False
                elif tag == "tr":
                    cells = rows.pop()
                    if cells and rows:
                        rows[-1].extend(cells)
                    elif cells:
                        yield Paragraph(_path(headings), " | ".join(cells))
            if leaving.mem_id == root.mem_id:
                yield from flush()
                return
            if leaving.next is not None:
                break
            leaving = leaving.parent
            entered = True
        node = leaving.next if leaving is not None else None


def _is_skipped(node: LexborNode, tag: str, whole_page: bool) -> bool:
    if tag in _SKIPPED:
        return True
    attributes = node.attributes
    if (attributes.get("role") or "").strip().lower() in _SKIPPED_ROLES:
        return True
    if tag == "aside":
        return whole_page or _is_link_list(node)
    if whole_page:
        # Without a <main>, the site's own header and hidden menus sit next to
        # the text. Inside a <main>, hidden parts are usually closed FAQ
        # answers, which are exactly what we want to read.
        return tag == "header" or "hidden" in attributes or attributes.get("aria-hidden") == "true"
    return False


def _is_link_list(node: LexborNode) -> bool:
    links = sum(_length(link) for link in node.css("a"))
    return links >= LINK_LIST_SHARE * max(_length(node), 1)


def _path(headings: Sequence[tuple[int, str]]) -> tuple[str, ...]:
    return tuple(text for _, text in headings)
