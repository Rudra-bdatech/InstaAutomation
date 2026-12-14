"""Copy articles from another help website into the Help Center.

Each page's main content is kept with its formatting (headings, lists, links, images,
tables); menus, headers, footers, breadcrumbs and feedback boxes are left out. Pages
become drafts unless the team asks to publish them straight away.
"""

import json
import logging
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from html import escape
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urljoin, urlsplit

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis
from app.models.help import HelpArticle
from app.models.project import Project
from app.services import help_center as hc
from app.services.bot import crawler
from app.services.bot.ingest import IngestError

logger = logging.getLogger(__name__)

MAX_IMPORT_PAGES = 100
STATUS_TTL_SECONDS = 24 * 3600

_VOID = {"br", "hr", "img", "input", "meta", "link", "source", "wbr", "area", "base", "col"}
# Never part of an article: page chrome, scripts and forms.
_DROP = {
    "script", "style", "noscript", "template", "svg", "nav", "header", "footer", "aside",
    "form", "button", "input", "select", "textarea", "label", "head", "title", "meta", "link",
}
# Boxes inside the article that aren't the article: breadcrumbs, votes, share links...
_DROP_CLASS = re.compile(
    r"breadcrumb|article-votes|article-vote|feedback|was-this|share|social|related|"
    r"table-of-contents|\btoc\b|sidebar|subscribe|comments?\b|pagination|article-meta|"
    r"article-author|author-info|cookie|skip-link|sr-only|visually-hidden",
    re.I,
)
# Where help sites usually put the article text (Zendesk, Intercom, Freshdesk, WordPress...).
_BODY_CLASS = re.compile(
    r"article[-_]?body|article[-_]?content|article__body|post[-_]?content|entry[-_]?content|"
    r"markdown[-_]?body|kb[-_]?article|article_body|fr-view|help[-_]?article|content[-_]?body",
    re.I,
)


@dataclass
class _Node:
    tag: str
    attrs: dict[str, str] = field(default_factory=dict)
    children: list["_Node | str"] = field(default_factory=list)

    def text(self) -> str:
        return "".join(c if isinstance(c, str) else c.text() for c in self.children)

    def walk(self) -> "list[_Node]":
        out: list[_Node] = [self]
        for c in self.children:
            if isinstance(c, _Node):
                out.extend(c.walk())
        return out


class _Tree(HTMLParser):
    """A forgiving tree builder: unclosed tags are closed when a parent closes."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = _Node("root")
        self.stack = [self.root]

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        node = _Node(tag.lower(), {k.lower(): v or "" for k, v in attrs})
        self.stack[-1].children.append(node)
        if node.tag not in _VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.stack[-1].children.append(_Node(tag.lower(), {k.lower(): v or "" for k, v in attrs}))

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == t:
                del self.stack[i:]
                return

    def handle_data(self, data: str) -> None:
        self.stack[-1].children.append(data)


def _classes(node: _Node) -> str:
    return f"{node.attrs.get('class', '')} {node.attrs.get('id', '')}"


def _words(node: _Node) -> int:
    return len(re.findall(r"\w+", _visible_text(node)))


def _visible_text(node: _Node) -> str:
    if node.tag in _DROP or _DROP_CLASS.search(_classes(node)):
        return ""
    return " ".join(c if isinstance(c, str) else _visible_text(c) for c in node.children)


def _content_node(root: _Node) -> _Node:
    """The element holding the article: a known article-body box, else <article>, else
    <main>, else <body>. When several match, the one with the most words wins."""
    nodes = root.walk()
    for pick in (
        lambda n: bool(_BODY_CLASS.search(_classes(n))) and n.tag not in _DROP,
        lambda n: n.tag == "article",
        lambda n: n.tag == "main" or n.attrs.get("role") == "main",
        lambda n: n.tag == "body",
    ):
        found = [n for n in nodes if pick(n) and _words(n) >= 20]
        if found:
            return max(found, key=_words)
    return root


_RENAME = {"h1": "h2", "h5": "h4", "h6": "h4", "b": "strong", "i": "em"}
_BLOCKS = {
    "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "pre", "blockquote",
    "div", "section", "article", "main", "figure", "img", "hr", "iframe", "details", "dl",
}
_BOXES = {"div", "section", "article", "main", "center"}


def _has_block(node: _Node) -> bool:
    return any(isinstance(c, _Node) and c.tag in _BLOCKS for c in node.children)


def _src(node: _Node, base: str) -> str:
    # Lazy-loading sites keep the real picture in data-src.
    for key in ("data-src", "data-original", "src"):
        value = node.attrs.get(key, "").strip()
        if value and not value.startswith("data:"):
            return urljoin(base, value)
    return ""


def _render(node: _Node, base: str, skip: set[int]) -> str:
    out: list[str] = []
    for c in node.children:
        if isinstance(c, str):
            out.append(escape(c, quote=False))
            continue
        if id(c) in skip or c.tag in _DROP or _DROP_CLASS.search(_classes(c)):
            continue
        tag = _RENAME.get(c.tag, c.tag)
        if tag in _BOXES:
            # Layout boxes: a box of plain text is a paragraph, a box of blocks just its blocks.
            inner = _render(c, base, skip)
            out.append(inner if _has_block(c) or not inner.strip() else f"<p>{inner}</p>")
            continue
        if tag == "a" and (not c.attrs.get("href") or c.attrs["href"].strip().startswith("#")):
            out.append(_render(c, base, skip))  # an in-page anchor: keep only its text
            continue
        if tag == "img":
            src = _src(c, base)
            if src:
                alt = escape(c.attrs.get("alt", ""))
                out.append(f'<img src="{escape(src)}" alt="{alt}">')
            continue
        if tag in ("br", "hr"):
            out.append(f"<{tag}>")
            continue
        attrs = ""
        if tag == "a":
            attrs = f' href="{escape(urljoin(base, c.attrs["href"].strip()))}"'
        elif tag == "iframe" and c.attrs.get("src"):
            attrs = f' src="{escape(urljoin(base, c.attrs["src"]))}"'
        elif tag in ("td", "th"):
            for k in ("colspan", "rowspan"):
                if c.attrs.get(k, "").isdigit():
                    attrs += f' {k}="{c.attrs[k]}"'
        out.append(f"<{tag}{attrs}>{_render(c, base, skip)}</{tag}>")
    return "".join(out)


def _clean_title(text: str, site_title: str = "") -> str:
    title = re.sub(r"\s+", " ", text).strip()
    if site_title:
        # "Refund policy | Acme Help Center" -> "Refund policy"
        title = re.split(r"\s+[|–—-]\s+", title)[0].strip() or title
    return title[:200]


@dataclass
class ImportedPage:
    title: str
    description: str
    body_html: str


def extract_article(url: str, html: str) -> ImportedPage | None:
    """The article in a fetched help page, or None if there is no readable text."""
    tree = _Tree()
    tree.feed(html[: crawler.MAX_FETCH_BYTES])
    tree.close()
    root = tree.root
    nodes = root.walk()
    content = _content_node(root)

    # The first heading is the article's title; keep it out of the body.
    h1 = next((n for n in content.walk() if n.tag == "h1"), None)
    h1 = h1 or next((n for n in nodes if n.tag == "h1"), None)
    title = _clean_title(h1.text()) if h1 is not None else ""
    if not title:
        page_title = next((n for n in nodes if n.tag == "title"), None)
        title = _clean_title(page_title.text(), "site") if page_title is not None else ""
    description = ""
    for n in nodes:
        if n.tag == "meta" and n.attrs.get("name", "").lower() == "description":
            description = re.sub(r"\s+", " ", n.attrs.get("content", "")).strip()[:300]
            break

    skip = {id(h1)} if h1 is not None else set()
    body = hc.clean_html(_render(content, url, skip))
    # Wrappers the editor doesn't use, and the empty boxes left behind by dropped parts.
    body = re.sub(r"</?(div|span)>", "", body)
    body = re.sub(r"<(p|li|h2|h3|h4|strong|em)>\s*</\1>", "", body)
    body = re.sub(r"\s*\n\s*", "\n", body).strip()
    if len(hc.html_to_text(body).strip()) < crawler.MIN_TEXT_CHARS or not title:
        return None
    if "<" not in body:
        body = f"<p>{body}</p>"
    return ImportedPage(title=title, description=description, body_html=body)


# --- finding pages ---------------------------------------------------------------------------


async def find_pages(url: str, whole_site: bool) -> list[str]:
    """The link itself, plus (for a whole site) every page found under it."""
    start = crawler.validate_public_url(url)
    pages = [start]
    if whole_site:
        try:
            pages += await crawler.discover_pages(start, limit=MAX_IMPORT_PAGES)
        except IngestError as exc:
            raise ValueError(str(exc)) from exc
    seen: list[str] = []
    for p in pages:
        if p.rstrip("/") not in {s.rstrip("/") for s in seen}:
            seen.append(p)
    return seen[:MAX_IMPORT_PAGES]


# --- import progress (kept in Redis, so the dashboard can show a progress bar) --------------


def _status_key(project_id: int) -> str:
    return f"instaflow:{project_id}:help-import"


async def get_status(project_id: int) -> dict[str, Any] | None:
    raw = await get_redis().get(_status_key(project_id))
    return json.loads(raw) if raw else None


async def set_status(project_id: int, status: dict[str, Any]) -> None:
    await get_redis().set(_status_key(project_id), json.dumps(status), ex=STATUS_TTL_SECONDS)


# --- importing -------------------------------------------------------------------------------


async def import_pages(
    db: AsyncSession,
    project_id: int,
    urls: list[str],
    collection_id: int | None,
    publish: bool,
    author: str,
    fetch: Callable[[str], Awaitable[tuple[str, str, bytes]]] | None = None,
    on_published: Callable[[int], Awaitable[Any]] | None = None,
) -> dict[str, Any]:
    """Create one article per page. Progress is saved after every page."""
    get_page = fetch or crawler._fetch
    project = await db.scalar(select(Project).where(Project.id == project_id))
    status: dict[str, Any] = {
        "running": True,
        "total": len(urls),
        "done": 0,
        "created": 0,
        "published": publish,
        "skipped": [],
        "started_at_ms": int(time.time() * 1000),
    }
    await set_status(project_id, status)
    if project is None:
        status["running"] = False
        await set_status(project_id, status)
        return status

    existing = {
        t.strip().lower()
        for t in (
            await db.scalars(select(HelpArticle.title).where(HelpArticle.project_id == project_id))
        ).all()
    }
    position = int(
        await db.scalar(
            select(func.max(HelpArticle.position)).where(HelpArticle.project_id == project_id)
        )
        or 0
    )

    def skip(url: str, reason: str) -> None:
        status["skipped"].append({"url": url, "reason": reason})

    for url in urls:
        try:
            final, content_type, body = await get_page(url)
            if "html" not in content_type.lower():
                skip(url, "Not a web page")
                continue
            page = extract_article(final, body.decode("utf-8", errors="replace"))
            if page is None:
                skip(url, "No article text found (the page may need a login or JavaScript)")
                continue
            if page.title.strip().lower() in existing:
                skip(url, f"An article called “{page.title}” already exists")
                continue
            if publish:
                await db.refresh(project)  # a failed page's rollback expires it
            at = hc.now_ms()
            position += 1
            article = HelpArticle(
                project_id=project_id,
                collection_id=collection_id,
                slug=await hc.unique_slug(db, HelpArticle, project_id, hc.slugify(page.title)),
                title=page.title,
                description=page.description,
                body_html=page.body_html,
                author=author,
                position=position,
                created_at_ms=at,
                updated_at_ms=at,
            )
            db.add(article)
            await db.flush()
            if publish:
                await hc.publish(db, project, article, author)
            await db.commit()
            existing.add(page.title.strip().lower())
            status["created"] += 1
            if publish and on_published is not None:
                await on_published(article.id)
        except (IngestError, ValueError) as exc:
            await db.rollback()
            skip(url, str(exc))
        except Exception:  # one broken page must not stop the rest
            logger.exception("help import failed for %s", url)
            await db.rollback()
            skip(url, "Something went wrong reading this page")
        finally:
            status["done"] += 1
            await set_status(project_id, status)

    status["running"] = False
    await set_status(project_id, status)
    return status


def page_label(url: str, start: str = "") -> str:
    """A short name for a page in the picker: its last part, in words."""
    path = urlsplit(url).path.rstrip("/")
    if start and _same_page(url, start):
        return "This page (the link itself)"
    last = path.rsplit("/", 1)[-1] or urlsplit(url).netloc
    last = re.sub(r"\.(html?|php|aspx?)$", "", last)
    last = re.sub(r"^\d+-", "", last)  # Zendesk/Intercom ids: "4408-refund-policy"
    words = re.sub(r"[-_+]+", " ", last).strip()
    return (words[:1].upper() + words[1:]) or path or url


def _same_page(a: str, b: str) -> bool:
    pa, pb = urlsplit(a), urlsplit(b)
    return pa.netloc.lower() == pb.netloc.lower() and pa.path.rstrip("/") == pb.path.rstrip("/")
