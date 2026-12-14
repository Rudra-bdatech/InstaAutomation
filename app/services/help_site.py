"""The public help site: look and feel settings, search, and article page helpers."""

import difflib
import html
import re
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.help import HelpArticle, HelpCollection, HelpSection
from app.models.project import Project
from app.services.help_center import html_to_text, is_published, slugify

HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
THEMES = {"auto", "light", "dark"}
MAX_FOOTER_LINKS = 6

# Free Google Fonts the help site can use; "system" loads nothing and uses the device font.
SYSTEM_STACK = (
    '-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,"Noto Sans",'
    '"Helvetica Neue",Arial,sans-serif'
)
FONTS: dict[str, tuple[str, str]] = {
    "system": ("", SYSTEM_STACK),
    "inter": ("Inter:wght@400;500;600;700", f'"Inter",{SYSTEM_STACK}'),
    "roboto": ("Roboto:wght@400;500;700", f'"Roboto",{SYSTEM_STACK}'),
    "open-sans": ("Open+Sans:wght@400;600;700", f'"Open Sans",{SYSTEM_STACK}'),
    "lato": ("Lato:wght@400;700", f'"Lato",{SYSTEM_STACK}'),
    "poppins": ("Poppins:wght@400;500;600;700", f'"Poppins",{SYSTEM_STACK}'),
    "nunito": ("Nunito:wght@400;600;700", f'"Nunito",{SYSTEM_STACK}'),
    "merriweather": ("Merriweather:wght@400;700", '"Merriweather",Georgia,serif'),
}


def text_on(color: str) -> str:
    """Black or white, whichever reads better on this background colour."""
    r, g, b = (int(color[i : i + 2], 16) / 255 for i in (1, 3, 5))

    def lin(c: float) -> float:
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    # White unless it fails 3:1 (the large-text minimum), as on yellow, lime or white.
    return "#ffffff" if 1.05 / (lum + 0.05) >= 3 else "#17181c"


def _overlay(value: Any) -> int:
    try:
        return max(0, min(80, int(value)))
    except (TypeError, ValueError):
        return 40


def _footer_links(raw: Any) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        label = str(item.get("label") or "").strip()[:40]
        url = _https(item.get("url"))
        if label and url:
            out.append({"label": label, "url": url})
    return out[:MAX_FOOTER_LINKS]


def site_settings(project: Project) -> dict[str, Any]:
    raw = project.help_settings or {}
    color = str(raw.get("brand_color") or "")
    theme = str(raw.get("theme") or "auto")
    brand = color if HEX.match(color) else "#0a84ff"
    header = _https(raw.get("header_image_url"))
    font = str(raw.get("font") or "system")
    font = font if font in FONTS else "system"
    return {
        "enabled": raw.get("enabled", True) is not False,
        "title": str(raw.get("title") or f"{project.name} Help Center")[:80],
        "hero_title": str(raw.get("hero_title") or "How can we help?")[:80],
        "meta_description": str(
            raw.get("meta_description") or f"Answers and guides from the {project.name} team."
        )[:300],
        "brand_color": brand,
        "logo_url": _https(raw.get("logo_url")),
        "website_url": _https(raw.get("website_url")),
        "website_label": str(raw.get("website_label") or "Go to website")[:40],
        "show_chat": raw.get("show_chat", True) is not False,
        "theme": theme if theme in THEMES else "auto",
        "show_title": raw.get("show_title", True) is not False,
        "favicon_url": _https(raw.get("favicon_url")),
        "header_image_url": header,
        "header_overlay": _overlay(raw.get("header_overlay", 40)),
        # Text on the header: white over a photo (it gets a dark layer), else whatever
        # reads best on the brand colour, so a yellow or white brand stays readable.
        "header_text": "#ffffff" if header else text_on(brand),
        "on_brand": text_on(brand),
        "font": font,
        "font_family": FONTS[font][1],
        "font_css": (
            f"https://fonts.googleapis.com/css2?family={FONTS[font][0]}&display=swap"
            if FONTS[font][0]
            else ""
        ),
        "footer_text": str(raw.get("footer_text") or f"© {project.name}")[:120],
        "footer_links": _footer_links(raw.get("footer_links")),
    }


_URL_BAD = re.compile(r"[\s\"'()<>\\]")


def _https(value: Any) -> str:
    """An https link that is safe to drop into HTML attributes and CSS url()."""
    text = str(value or "").strip()[:500]
    return text if text.startswith("https://") and not _URL_BAD.search(text) else ""


def clean_site_settings(raw: dict[str, Any]) -> dict[str, Any]:
    """Validate settings sent from the dashboard; raises ValueError with a message."""
    out: dict[str, Any] = {}
    out["enabled"] = bool(raw.get("enabled", True))
    for key, limit in (("title", 80), ("hero_title", 80), ("meta_description", 300),
                       ("website_label", 40)):
        out[key] = str(raw.get(key) or "").strip()[:limit]
    color = str(raw.get("brand_color") or "#0a84ff")
    if not HEX.match(color):
        raise ValueError("Brand colour must look like #0a84ff.")
    out["brand_color"] = color
    for key in ("logo_url", "website_url", "favicon_url", "header_image_url"):
        value = str(raw.get(key) or "").strip()[:500]
        if value and not _https(value):
            raise ValueError("Links must start with https:// and have no spaces or quotes.")
        out[key] = value
    out["show_chat"] = bool(raw.get("show_chat", True))
    theme = str(raw.get("theme") or "auto")
    out["theme"] = theme if theme in THEMES else "auto"
    out["show_title"] = bool(raw.get("show_title", True))
    out["header_overlay"] = _overlay(raw.get("header_overlay", 40))
    font = str(raw.get("font") or "system")
    if font not in FONTS:
        raise ValueError("Unknown font.")
    out["font"] = font
    out["footer_text"] = str(raw.get("footer_text") or "").strip()[:120]
    links = raw.get("footer_links") or []
    if not isinstance(links, list):
        raise ValueError("Footer links must be a list.")
    if len(links) > MAX_FOOTER_LINKS:
        raise ValueError(f"Up to {MAX_FOOTER_LINKS} footer links.")
    clean: list[dict[str, str]] = []
    for item in links:
        label = str((item or {}).get("label") or "").strip()[:40]
        url = str((item or {}).get("url") or "").strip()[:500]
        if not label and not url:
            continue  # an empty row the user never filled in
        if not label:
            raise ValueError("Every footer link needs a name.")
        if not _https(url):
            raise ValueError("Footer links must start with https://")
        clean.append({"label": label, "url": url})
    out["footer_links"] = clean
    return out


async def site_by_slug(db: AsyncSession, slug: str) -> Project | None:
    project = await db.scalar(select(Project).where(Project.help_slug == slug.lower()))
    if project is None or not site_settings(project)["enabled"]:
        return None
    return project


async def published_articles(
    db: AsyncSession, project_id: int, signed_in: bool = False
) -> list[HelpArticle]:
    """Published articles customers may read. Signed-in-only ones are included only for
    `signed_in` (a customer the website verified, or the team)."""
    query = select(HelpArticle).where(
        HelpArticle.project_id == project_id,
        HelpArticle.published_body_html.is_not(None),
        HelpArticle.internal.is_(False),  # team-only articles never appear publicly
    )
    if not signed_in:
        query = query.where(HelpArticle.signed_in_only.is_(False))
    rows = await db.scalars(query.order_by(HelpArticle.position, HelpArticle.id))
    return [a for a in rows.all() if is_published(a)]


async def collections(db: AsyncSession, project_id: int) -> list[HelpCollection]:
    rows = await db.scalars(
        select(HelpCollection)
        .where(HelpCollection.project_id == project_id)
        .order_by(HelpCollection.position, HelpCollection.id)
    )
    return list(rows.all())


async def sections(db: AsyncSession, project_id: int) -> list[HelpSection]:
    rows = await db.scalars(
        select(HelpSection)
        .where(HelpSection.project_id == project_id)
        .order_by(HelpSection.position, HelpSection.id)
    )
    return list(rows.all())


def group_by_section(
    articles: list[HelpArticle], secs: list[HelpSection], collection_id: int
) -> tuple[list[HelpArticle], list[tuple[HelpSection, list[HelpArticle]]]]:
    """One collection's articles: those under no heading, then each heading with its own."""
    mine = [s for s in secs if s.collection_id == collection_id]
    ids = {s.id for s in mine}
    inside = [a for a in articles if a.collection_id == collection_id]
    loose = [a for a in inside if a.section_id not in ids]
    grouped = [(s, [a for a in inside if a.section_id == s.id]) for s in mine]
    return loose, [(s, arts) for s, arts in grouped if arts]


# --- article page ----------------------------------------------------------------------------

_HEADING = re.compile(r"<(h[23])>(.*?)</\1>", re.S)


def with_heading_ids(body_html: str) -> tuple[str, list[dict[str, str]]]:
    """Give each h2/h3 an id (for the "On this page" list and shareable #links)."""
    toc: list[dict[str, str]] = []
    used: set[str] = set()

    def repl(m: re.Match[str]) -> str:
        tag, inner = m.group(1), m.group(2)
        text = html.unescape(re.sub(r"<[^>]+>", "", inner)).strip()
        base = slugify(text, "section")[:60]
        anchor, n = base, 2
        while anchor in used:
            anchor, n = f"{base}-{n}", n + 1
        used.add(anchor)
        if text:
            toc.append({"id": anchor, "text": text, "level": tag})
        return f'<{tag} id="{anchor}">{inner}</{tag}>'

    return _HEADING.sub(repl, body_html), toc


def reading_minutes(body_html: str) -> int:
    return max(1, round(len(html_to_text(body_html).split()) / 200))


# --- search ----------------------------------------------------------------------------------

_WORD = re.compile(r"\w+", re.U)
_STOP = {
    "a", "an", "the", "is", "are", "to", "of", "in", "on", "for", "my", "i", "do", "does",
    "how", "what", "can", "and", "or", "it", "me", "you", "your", "with", "be", "kya", "hai",
    "ka", "ki", "ke", "se", "mein", "kaise",
}


def _words(text: str) -> list[str]:
    return [w for w in _WORD.findall(text.lower()) if len(w) > 1]


@dataclass
class Hit:
    article: HelpArticle
    score: float
    snippet: str


def _snippet(text: str, terms: list[str], width: int = 160) -> str:
    low = text.lower()
    pos = min((p for t in terms if (p := low.find(t)) >= 0), default=-1)
    if pos < 0:
        return text[:width].rstrip() + ("…" if len(text) > width else "")
    start = max(0, pos - 50)
    piece = text[start:start + width].strip()
    return ("…" if start else "") + piece + ("…" if start + width < len(text) else "")


def search(articles: list[HelpArticle], query: str, limit: int = 10) -> list[Hit]:
    """Rank published articles for a query. Title words count most; small typos still match."""
    terms = [w for w in _words(query) if w not in _STOP] or _words(query)
    if not terms:
        return []
    docs = []
    vocab: set[str] = set()
    for a in articles:
        title = (a.published_title or "").lower()
        desc = (a.published_description or "").lower()
        body = html_to_text(a.published_body_html or "")
        tw, dw, bw = set(_words(title)), set(_words(desc)), _words(body.lower())
        vocab |= tw | dw | set(bw)
        docs.append((a, title, tw, dw, bw, body))

    # Map each term to the words it should match (itself, or the closest word if misspelt).
    expanded: dict[str, list[tuple[str, float]]] = {}
    for t in terms:
        if t in vocab or any(v.startswith(t) for v in vocab if len(t) >= 3):
            expanded[t] = [(t, 1.0)]
        else:
            close = difflib.get_close_matches(t, list(vocab), n=2, cutoff=0.78)
            expanded[t] = [(c, 0.7) for c in close]

    phrase = " ".join(_words(query))
    hits: list[Hit] = []
    for a, title, tw, dw, bw, body in docs:
        score = 0.0
        matched = 0
        for t in terms:
            best = 0.0
            for word, weight in expanded[t]:
                s = 0.0
                if word in tw:
                    s += 6
                elif len(word) >= 3 and any(w.startswith(word) for w in tw):
                    s += 4
                if word in dw:
                    s += 3
                count = bw.count(word) or (
                    sum(1 for w in bw if w.startswith(word)) if len(word) >= 3 else 0
                )
                s += min(count, 5) * 0.8
                best = max(best, s * weight)
            if best:
                matched += 1
            score += best
        if not matched:
            continue
        score *= matched / len(terms)  # articles matching every word rank first
        if len(phrase) > 3 and phrase in title:
            score += 8
        hits.append(Hit(a, score, _snippet(body, [w for t in terms for w, _ in expanded[t]])))
    hits.sort(key=lambda h: (-h.score, h.article.position, h.article.id))
    return hits[:limit]
