"""Updates: news posts the team writes, shown in the chatbot's own Updates tab."""

import re
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import Project
from app.models.update import ProjectUpdate, UpdateReaction
from app.services.help_center import html_to_text
from app.services.media.small_photo import cover_photo

MAX_UPDATES = 300
PAGE = 20
# Any of these can be offered under a post. A fixed list, so nobody can store other text.
EMOJIS = ("😍", "🎉", "👍", "🤯", "🚀", "❤️", "🔥", "👏", "😮", "🙏", "💡", "👎")
ICONS = {"megaphone", "sparkles", "bell", "gift", "star"}
LAYOUTS = {"large", "compact", "text"}


def settings_of(project: Project) -> dict[str, Any]:
    """How the Updates tab looks and behaves (off until the team switches it on)."""
    return clean_settings((project.widget_settings or {}).get("updates"))


def clean_settings(raw: Any) -> dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    picked = raw.get("emojis")
    emojis = [e for e in EMOJIS if e in picked] if isinstance(picked, list) else list(EMOJIS[:5])
    return {
        "enabled": bool(raw.get("enabled")),
        "name": " ".join(str(raw.get("name") or "").split())[:14] or "Updates",
        "icon": raw.get("icon") if raw.get("icon") in ICONS else "megaphone",
        "layout": raw.get("layout") if raw.get("layout") in LAYOUTS else "large",
        "reactions": raw.get("reactions") is not False,
        "emojis": emojis[:6],
        "show_dates": raw.get("show_dates") is not False,
        "show_dot": raw.get("show_dot") is not False,
        "on_home": bool(raw.get("on_home")),
    }


def clean_web_url(value: Any) -> str:
    """A web address, with https:// added when it was left out. Anything else is dropped."""
    url = str(value or "").strip()[:500]
    if not url or re.search(r"\s", url):
        return ""
    if re.match(r"^https?://", url, re.I) or re.match(r"^/(?!/)", url):
        return url
    if re.match(r"^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#].*)?$", url, re.I):
        return f"https://{url}"
    return ""


def clean_image(value: Any) -> str:
    url = str(value or "").strip()
    return url if len(url) <= 1000 and url.startswith("https://") else ""


def clean_color(value: Any) -> str:
    color = str(value or "").strip()
    return color if re.fullmatch(r"#[0-9a-fA-F]{6}", color) else ""


def status_of(post: ProjectUpdate, now_ms: int) -> str:
    """live | scheduled | draft (for the dashboard list)."""
    if not post.published:
        return "draft"
    return "scheduled" if (post.published_at_ms or 0) > now_ms else "live"


def summary_of(post: ProjectUpdate) -> str:
    if post.summary:
        return post.summary
    # The opening words; a heading or list squeezed into one line reads badly.
    opening = re.split(r"<(?:h[1-6]|ul|ol|table)\b", post.body_html, maxsplit=1)[0]
    # Two lines are shown, so a long story is not read to its end (nor left with half a tag).
    if len(opening) > 1500:
        opening = re.sub(r"<[^>]*$", "", opening[:1500])
    text = " ".join(html_to_text(opening).split()) or " ".join(html_to_text(post.body_html).split())
    return text if len(text) <= 160 else text[:160].rsplit(" ", 1)[0] + "…"


def _live(project_id: int, now_ms: int) -> tuple[Any, ...]:
    return (
        ProjectUpdate.project_id == project_id,
        ProjectUpdate.published.is_(True),
        ProjectUpdate.published_at_ms <= now_ms,
    )


async def feed(
    db: AsyncSession, project_id: int, now_ms: int, skip: int = 0
) -> tuple[list[ProjectUpdate], bool]:
    """What visitors see: pinned ones first, then the newest. Also says if there are more."""
    rows = (
        await db.scalars(
            select(ProjectUpdate)
            .where(*_live(project_id, now_ms))
            .order_by(
                ProjectUpdate.pinned.desc(),
                ProjectUpdate.published_at_ms.desc(),
                ProjectUpdate.id.desc(),
            )
            .offset(skip)
            .limit(PAGE + 1)
        )
    ).all()
    return list(rows[:PAGE]), len(rows) > PAGE


async def live_post(
    db: AsyncSession, project_id: int, post_id: int, now_ms: int
) -> ProjectUpdate | None:
    return await db.scalar(
        select(ProjectUpdate).where(ProjectUpdate.id == post_id, *_live(project_id, now_ms))
    )


async def reaction_counts(db: AsyncSession, ids: list[int]) -> dict[int, dict[str, int]]:
    out: dict[int, dict[str, int]] = {}
    if ids:
        rows = await db.execute(
            select(UpdateReaction.update_id, UpdateReaction.emoji, func.count())
            .where(UpdateReaction.update_id.in_(ids))
            .group_by(UpdateReaction.update_id, UpdateReaction.emoji)
        )
        for uid, emoji, n in rows.all():
            out.setdefault(int(uid), {})[str(emoji)] = int(n)
    return out


async def my_reactions(db: AsyncSession, ids: list[int], visitor: str) -> dict[int, list[str]]:
    out: dict[int, list[str]] = {}
    if ids and visitor:
        rows = await db.execute(
            select(UpdateReaction.update_id, UpdateReaction.emoji).where(
                UpdateReaction.update_id.in_(ids), UpdateReaction.visitor == visitor
            )
        )
        for uid, emoji in rows.all():
            out.setdefault(int(uid), []).append(str(emoji))
    return out


def card(post: ProjectUpdate) -> dict[str, Any]:
    """One post as the chatbot's list shows it."""
    return {
        "id": post.id,
        "title": post.title,
        "summary": summary_of(post),
        "image_url": cover_photo(post.image_url),
        "tag": post.tag,
        "tag_color": post.tag_color,
        "pinned": post.pinned,
        "at_ms": post.published_at_ms,
    }


async def for_config(db: AsyncSession, project: Project, now_ms: int) -> dict[str, Any] | None:
    """What the chatbot needs at the start. None: no Updates tab (off, or nothing published)."""
    s = settings_of(project)
    if not s["enabled"]:
        return None
    newest = await db.scalar(
        select(ProjectUpdate)
        .where(*_live(project.id, now_ms))
        .order_by(ProjectUpdate.published_at_ms.desc(), ProjectUpdate.id.desc())
        .limit(1)
    )
    if newest is None:
        return None
    return {
        "name": s["name"],
        "icon": s["icon"],
        "layout": s["layout"],
        "emojis": s["emojis"] if s["reactions"] else [],
        "show_dates": s["show_dates"],
        "show_dot": s["show_dot"],
        "on_home": s["on_home"],
        "latest": card(newest),
    }
