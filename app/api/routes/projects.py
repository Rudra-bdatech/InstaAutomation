"""Project (workspace) management: create, rename, settings, Instagram disconnect."""

import re
import time
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    get_current_admin,
    get_current_user,
    get_project_manager,
    is_manager,
    load_project,
)
from app.core.database import get_db
from app.core.live import tell_after_commit
from app.core.redis import get_redis
from app.models.help import HelpArticle
from app.models.knowledge import BotReplyLog
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project, new_widget_key, new_widget_secret
from app.models.team import ProjectMember
from app.services.audit import audited
from app.services.chat_access import SCOPE_MANAGER
from app.services.chatbot_rules import clean_chatbot_rules, rule_stats
from app.services.conversations import schedule_media_cleanup
from app.services.media.cleanup import delete_unused_media, forget_cached, project_media
from app.services.tickets import clean_settings, ticket_settings

router = APIRouter(prefix="/api/projects", tags=["projects"])

_CHAT_EDITOR_KEYS = frozenset(
    {
        "title",
        "color",
        "header_style",
        "header_color",
        "header_color_2",
        "header_gradient_type",
        "header_gradient_angle",
        "header_gradient_height",
        "header_solid_height",
        "suggested_articles",
        "greeting",
        "avatar_url",
        "theme",
        "position",
        "side_offset",
        "bottom_offset",
        "launcher_style",
        "launcher_label",
        "launcher_icon",
        "launcher_logo_url",
        "input_placeholder",
        "show_attachments",
        "show_emoji",
        "show_voice",
        "help_tab",
        "sound_enabled",
        "springy_messages",
        "email_ask",
        "back_time",
        "end_chat",
        "bot_name",
        "privacy_url",
        "privacy_text",
        "proactive_enabled",
        "proactive_message",
        "proactive_delay_seconds",
        "proactive_rules",
        "away_text",
        "csat_prompt",
        "home_headline",
        "home_subtitle",
        "home_headline_color",
        "home_subtitle_color",
        "home_logo_position",
        "header_align",
        "header_underline",
        "header_underline_home",
        "starter_prompts",
        "home_links",
        "home_ask",
        "home_stretch",
        "home_cover",
        "home_cover_url",
        "help_icons",
        "response_time_text",
        "chat_wallpaper",
        "bubble_style",
        "font_family",
        "heading_font",
        "text_size",
        "visitor_bubble_color",
        "bot_bubble_color",
        "show_powered_by",
        "powered_by_text",
        "powered_by_url",
        "hide_on_paths",
        "show_only_on_paths",
        "show_on_mobile",
    }
)


_HOME_LINK_ICONS = {"book", "calendar", "sparkles", "tag", "globe", "link"}


def clean_proactive_rules(raw: Any) -> list[dict[str, Any]]:
    """Sanitize URL-targeted proactive message rules."""
    if not isinstance(raw, list):
        return []
    cleaned: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        match = str(item.get("match") or "").strip()[:120]
        message = str(item.get("message") or "").strip()[:160]
        if not match or not message:
            continue
        delay_raw = item.get("delay_seconds")
        delay: int | None = None
        if delay_raw is not None and str(delay_raw).strip() != "":
            try:
                delay = max(0, min(120, int(delay_raw)))
            except (TypeError, ValueError):
                delay = None
        cleaned.append(
            {
                "match": match,
                "message": message,
                **({"delay_seconds": delay} if delay is not None else {}),
            }
        )
    return cleaned


MAX_PATH_RULES = 30


def clean_path_rules(raw: Any) -> list[str]:
    """Page rules like "/checkout" or "/account/*": one per entry, no blanks or repeats."""
    if isinstance(raw, str):
        raw = raw.splitlines()
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    for item in raw:
        rule = str(item or "").strip()[:120]
        if rule and rule not in out:
            out.append(rule)
        if len(out) >= MAX_PATH_RULES:
            break
    return out


MAX_SUGGESTED = 5
MAX_SUGGESTED_RULES = 10


def _article_ids(raw: Any) -> list[int]:
    out: list[int] = []
    for item in raw if isinstance(raw, list) else []:
        try:
            n = int(item)
        except (TypeError, ValueError):
            continue
        if n > 0 and n not in out:
            out.append(n)
        if len(out) >= MAX_SUGGESTED:
            break
    return out


def clean_suggested(raw: Any) -> dict[str, Any]:
    """Suggested articles on the widget's Home: a default list, plus lists for certain pages."""
    raw = raw if isinstance(raw, dict) else {}
    rules: list[dict[str, Any]] = []
    for item in raw.get("rules") if isinstance(raw.get("rules"), list) else []:
        if not isinstance(item, dict):
            continue
        page = str(item.get("page") or "").strip()[:120]
        ids = _article_ids(item.get("article_ids"))
        if page and ids:
            rules.append({"page": page, "article_ids": ids})
        if len(rules) >= MAX_SUGGESTED_RULES:
            break
    return {"article_ids": _article_ids(raw.get("article_ids")), "rules": rules}


def clean_privacy_url(raw: Any) -> str:
    """The privacy policy's address: http(s) or a page of the same site; anything else is dropped."""
    url = str(raw or "").strip()[:300]
    if not url or re.search(r"\s", url):
        return ""
    if url.lower().startswith(("http://", "https://")):
        return url
    if url.startswith("/") and not url.startswith("//"):
        return url
    if re.match(r"[\w-]+(\.[\w-]+)+([/?#]|$)", url):
        return f"https://{url}"
    return ""


def clean_home_links(raw: Any) -> list[dict[str, Any]]:
    """Sanitize custom Home link cards (http/https or relative URLs only)."""
    if not isinstance(raw, list):
        return []
    cleaned: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()[:50]
        url = str(item.get("url") or "").strip()[:500]
        if not title or not url:
            continue
        if not (url.startswith("https://") or url.startswith("http://") or url.startswith("/")):
            if "://" not in url and "." in url:
                url = f"https://{url}"
            else:
                continue
        subtitle = str(item.get("subtitle") or "").strip()[:80]
        icon = str(item.get("icon") or "link").strip()
        if icon not in _HOME_LINK_ICONS:
            icon = "link"
        new_tab = item.get("new_tab")
        cleaned.append(
            {
                "title": title,
                "subtitle": subtitle,
                "url": url,
                "icon": icon,
                "new_tab": True if new_tab is None else bool(new_tab),
            }
        )
    return cleaned


class ChatEditorUpdate(BaseModel):
    widget_settings: dict[str, Any]


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("Project name cannot be empty")
        return s


class ProjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    ig_token: str | None = None
    ig_user_id: str | None = None
    ig_handle: str | None = None
    ai_enabled: bool | None = None
    ai_system_prompt: str | None = None
    bot_threshold: float | None = Field(default=None, ge=0.0, le=1.0)
    handoff_message: str | None = None
    widget_origins: list[str] | None = None
    widget_settings: dict[str, Any] | None = None
    ticket_settings: dict[str, Any] | None = None

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        s = v.strip()
        if not s:
            raise ValueError("Project name cannot be empty")
        return s


def _normalize_origin(value: str) -> str:
    """Turn 'example.com' or 'https://example.com/page' into 'https://example.com'."""
    value = value.strip()
    if not value:
        return ""
    if "://" not in value:
        value = f"https://{value}"
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=f"Invalid website: {value}"
        )
    return f"{parts.scheme}://{parts.netloc.lower()}"


def _summary(p: Project) -> dict[str, Any]:
    return {
        "id": p.id,
        "name": p.name,
        "ig_connected": p.ig_connected,
        "ig_handle": p.ig_handle or "",
    }


def _detail(p: Project) -> dict[str, Any]:
    return {
        **_summary(p),
        "ig_user_id": p.ig_user_id or "",
        "ai_enabled": p.ai_enabled,
        "ai_system_prompt": p.ai_system_prompt,
        "bot_threshold": p.bot_threshold,
        "handoff_message": p.handoff_message,
        "widget_key": p.widget_key,
        "widget_secret": p.widget_secret,
        "widget_origins": p.widget_origins,
        "widget_settings": p.widget_settings,
        "ticket_settings": ticket_settings(p),
    }


async def _managed_ids(db: AsyncSession, user: dict[str, Any]) -> set[int] | None:
    """The projects a teammate is the manager of; None for an admin, who runs them all."""
    if user.get("role") == "admin":
        return None
    return set(
        (
            await db.scalars(
                select(ProjectMember.project_id).where(
                    ProjectMember.user_id == user["uid"], ProjectMember.scope == SCOPE_MANAGER
                )
            )
        ).all()
    )


@router.get("")
async def list_projects(
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    stmt = select(Project).order_by(Project.id)
    if user.get("role") == "agent":
        stmt = stmt.join(ProjectMember, ProjectMember.project_id == Project.id).where(
            ProjectMember.user_id == user["uid"]
        )
    projects = (await db.scalars(stmt)).all()
    managed = await _managed_ids(db, user)
    return [
        {
            **_summary(p),
            "can_manage": managed is None or p.id in managed,
            "team_chat_editor": bool((p.widget_settings or {}).get("team_chat_editor")),
            "banners_enabled": bool((p.widget_settings or {}).get("banners_enabled")),
        }
        for p in projects
    ]


OVERVIEW_DAYS = 7
DAY_MS = 24 * 60 * 60 * 1000


@router.get("/overview")
async def projects_overview(
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    """Every project's health at a glance, for the Projects page (one query per number).
    A manager gets the projects they manage."""
    managed = await _managed_ids(db, user)
    if managed is not None and not managed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required"
        )
    since = int(time.time() * 1000) - OVERVIEW_DAYS * DAY_MS
    stmt = select(Project).order_by(Project.id)
    if managed is not None:
        stmt = stmt.where(Project.id.in_(managed))
    projects = (await db.scalars(stmt)).all()

    contacts = dict(
        (await db.execute(select(Lead.project_id, func.count()).group_by(Lead.project_id))).all()
    )
    # Same rule as the Overview page: open chats the bot handed to the team.
    needs_reply = dict(
        (
            await db.execute(
                select(Lead.project_id, func.count())
                .where(Lead.needs_human.is_(True), Lead.conversation_status == "open")
                .group_by(Lead.project_id)
            )
        ).all()
    )
    last_activity = dict(
        (
            await db.execute(
                select(Message.project_id, func.max(Message.created_at_ms)).group_by(
                    Message.project_id
                )
            )
        ).all()
    )
    web_visits = dict(
        (
            await db.execute(
                select(Message.project_id, func.count())
                .join(
                    Lead,
                    (Lead.project_id == Message.project_id)
                    & (Lead.subscriber_id == Message.subscriber_id),
                )
                .where(
                    Lead.channel == "web",
                    Message.role == "lead",
                    Message.created_at_ms >= since,
                )
                .group_by(Message.project_id)
            )
        ).all()
    )
    # Same counting as Bot health: every logged bot turn; "answer" is answered.
    replies: dict[int, list[int]] = {}
    for project_id, kind, count in (
        await db.execute(
            select(BotReplyLog.project_id, BotReplyLog.kind, func.count())
            .where(BotReplyLog.created_at_ms >= since)
            .group_by(BotReplyLog.project_id, BotReplyLog.kind)
        )
    ).all():
        totals = replies.setdefault(project_id, [0, 0])
        totals[1] += count
        if kind == "answer":
            totals[0] += count

    out: list[dict[str, Any]] = []
    for p in projects:
        answered, total = replies.get(p.id, [0, 0])
        settings = p.widget_settings or {}
        out.append(
            {
                **_summary(p),
                "contacts": int(contacts.get(p.id, 0)),
                "needs_reply": int(needs_reply.get(p.id, 0)),
                "answer_rate": round(answered / total * 100) if total else None,
                "last_activity_ms": last_activity.get(p.id),
                "website_live": bool(web_visits.get(p.id)),
                "website_set_up": bool(p.widget_origins),
                "avatar_url": settings.get("avatar_url") or "",
                "color": settings.get("color") or "",
            }
        )
    return out


@router.post(
    "", status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(audited("Created a project"))],
)
async def create_project(
    body: ProjectCreate,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    project = Project(name=body.name.strip())
    db.add(project)
    tell_after_commit(db, "projects")
    await db.commit()
    await db.refresh(project)
    return _detail(project)


@router.get("/{project_id}")
async def get_project_detail(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_project_manager),
) -> dict[str, Any]:
    return _detail(await load_project(db, project_id))


@router.get("/{project_id}/chatbot-rule-stats")
async def get_chatbot_rule_stats(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_project_manager),
) -> dict[str, dict[str, Any]]:
    """For each chatbot rule: times it fired in the last 30 days, and when it last fired."""
    project = await load_project(db, project_id)
    return await rule_stats(db, project.id, int(time.time() * 1000))


async def _load_chat_editor_project(
    db: AsyncSession, project_id: int, user: dict[str, Any]
) -> Project:
    project = await load_project(db, project_id)
    if not await is_manager(db, user, project.id):
        assigned = await db.scalar(
            select(ProjectMember.project_id).where(
                ProjectMember.user_id == user["uid"],
                ProjectMember.project_id == project.id,
            )
        )
        if assigned is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You are not assigned to this project",
            )
        if not bool((project.widget_settings or {}).get("team_chat_editor")):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Chat Editor access is restricted to admins",
            )
    return project


def _chat_editor_detail(p: Project) -> dict[str, Any]:
    ws = p.widget_settings or {}
    return {
        **_summary(p),
        "widget_key": p.widget_key,
        "widget_settings": {
            k: v for k, v in ws.items() if k in _CHAT_EDITOR_KEYS or k == "team_chat_editor"
        },
        "ticket_settings": ticket_settings(p),  # the hours, for "We're back tomorrow at 10 am"
    }


@router.get("/{project_id}/chat-editor")
async def get_chat_editor(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    return _chat_editor_detail(await _load_chat_editor_project(db, project_id, user))


@router.get("/{project_id}/chat-editor/help-articles")
async def chat_editor_help_articles(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Public articles the widget can show (Help tab count, suggested-article choices)."""
    project = await _load_chat_editor_project(db, project_id, user)
    rows = (
        await db.execute(
            select(HelpArticle.id, HelpArticle.published_title, HelpArticle.signed_in_only)
            .where(
                HelpArticle.project_id == project.id,
                HelpArticle.internal.is_(False),
                HelpArticle.published_body_html.is_not(None),
            )
            .order_by(HelpArticle.position, HelpArticle.id)
        )
    ).all()
    # Suggested articles show to every visitor, so signed-in-only ones can't be picked.
    articles = [{"id": int(i), "title": str(t or "")} for i, t, signed in rows if not signed]
    return {"published": len(rows), "articles": articles}


@router.patch(
    "/{project_id}/chat-editor",
    dependencies=[Depends(audited("Changed the chatbot", merge=True))],
)
async def update_chat_editor(
    project_id: int,
    body: ChatEditorUpdate,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    project = await _load_chat_editor_project(db, project_id, user)
    merged = dict(project.widget_settings or {})
    for k, v in (body.widget_settings or {}).items():
        if k in _CHAT_EDITOR_KEYS:
            if k == "home_links":
                merged[k] = clean_home_links(v)
            elif k == "proactive_rules":
                merged[k] = clean_proactive_rules(v)
            elif k in ("hide_on_paths", "show_only_on_paths"):
                merged[k] = clean_path_rules(v)
            elif k == "privacy_url":
                merged[k] = clean_privacy_url(v)
            elif k == "suggested_articles":
                merged[k] = clean_suggested(v)
            elif k in (
                "show_on_mobile",
                "help_tab",
                "home_ask",
                "home_stretch",
                "help_icons",
                "springy_messages",
                "email_ask",
                "back_time",
                "end_chat",
            ):
                merged[k] = bool(v)
            else:
                merged[k] = v
        elif k == "team_chat_editor" and user.get("role") == "admin":
            merged["team_chat_editor"] = bool(v)
    project.widget_settings = merged
    await db.commit()
    return _chat_editor_detail(project)


@router.patch(
    "/{project_id}",
    dependencies=[Depends(audited("Changed project settings", merge=True))],
)
async def update_project(
    project_id: int,
    body: ProjectUpdate,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_project_manager),
) -> dict[str, Any]:
    project = await load_project(db, project_id)
    data = body.model_dump(exclude_unset=True)

    ig_fields: dict[str, str | None] = {
        key: (data.pop(key) or "").strip() or None
        for key in ("ig_token", "ig_user_id", "ig_handle")
        if key in data
    }
    if ig_fields.get("ig_user_id"):
        clash = await db.scalar(
            select(Project).where(
                Project.ig_user_id == ig_fields["ig_user_id"], Project.id != project.id
            )
        )
        if clash is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This Instagram account is already connected to "
                + (f"project {clash.name}" if _admin.get("role") == "admin" else "another project"),
            )
    for ig_key, ig_value in ig_fields.items():
        setattr(project, ig_key, ig_value)
    if "widget_origins" in data:
        origins = [_normalize_origin(o) for o in data.pop("widget_origins") or []]
        project.widget_origins = list(dict.fromkeys(o for o in origins if o))
    if "name" in data:
        project.name = data.pop("name").strip()
    if "ticket_settings" in data:
        try:
            project.ticket_settings = clean_settings(data.pop("ticket_settings") or {})
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    if "widget_settings" in data and isinstance(data["widget_settings"], dict):
        incoming = data["widget_settings"]
        ws = dict(project.widget_settings or {})
        # Updates have their own page: an older copy sent along here must not undo it.
        incoming.pop("updates", None)
        ws.update(incoming)
        if "home_links" in incoming:
            ws["home_links"] = clean_home_links(ws["home_links"])
        if "proactive_rules" in incoming:
            ws["proactive_rules"] = clean_proactive_rules(ws["proactive_rules"])
        for key in ("hide_on_paths", "show_only_on_paths"):
            if key in incoming:
                ws[key] = clean_path_rules(ws[key])
        if "privacy_url" in incoming:
            ws["privacy_url"] = clean_privacy_url(ws["privacy_url"])
        if "suggested_articles" in incoming:
            ws["suggested_articles"] = clean_suggested(ws["suggested_articles"])
        for key in (
            "show_on_mobile",
            "help_tab",
            "home_ask",
            "home_stretch",
            "help_icons",
            "springy_messages",
            "email_ask",
            "back_time",
            "end_chat",
            "banners_enabled",
            "gravatar_photos",
        ):
            if key in incoming:
                ws[key] = bool(ws[key])
        if "chatbot_rules" in incoming:
            ws["chatbot_rules"] = clean_chatbot_rules(ws["chatbot_rules"])
        ws.pop("sla_settings", None)  # retired: replaced by the overdue alert
        data["widget_settings"] = ws
    for key, value in data.items():
        setattr(project, key, value.strip() if isinstance(value, str) else value)

    tell_after_commit(db, "projects")
    await db.commit()
    return _detail(project)


async def _clear_project_redis(project_id: int) -> None:
    """Remove all Redis keys scoped to a deleted project."""
    try:
        redis = get_redis()
        for pattern in (f"instaflow:{project_id}:*", f"instaflow:email:bot:{project_id}*"):
            batch: list[str] = []
            async for key in redis.scan_iter(match=pattern, count=200):
                batch.append(key)
                if len(batch) >= 200:
                    await redis.delete(*batch)
                    batch.clear()
            if batch:
                await redis.delete(*batch)
    except Exception:
        pass


@router.delete(
    "/{project_id}", status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(audited("Deleted a project"))],
)
async def delete_project(
    project_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> None:
    project = await load_project(db, project_id)
    if int(await db.scalar(select(func.count()).select_from(Project)) or 0) <= 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="You can't delete the last project"
        )
    media, mids = await project_media(db, project)
    await forget_cached(db, mids)
    await db.delete(project)
    tell_after_commit(db, "projects")
    await db.commit()
    await _clear_project_redis(project_id)
    arq = getattr(request.app.state, "arq", None)
    if arq is not None:
        await schedule_media_cleanup(arq, media)
    elif media:
        await delete_unused_media(db, media)


@router.post(
    "/{project_id}/disconnect-instagram",
    dependencies=[Depends(audited("Disconnected Instagram"))],
)
async def disconnect_instagram(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_project_manager),
) -> dict[str, Any]:
    project = await load_project(db, project_id)
    project.ig_token = project.ig_user_id = project.ig_page_id = project.ig_handle = None
    project.comments_watermark = 0
    tell_after_commit(db, "projects")
    await db.commit()
    return _detail(project)


CHANNEL_STAT_KEYS = ("instagram", "whatsapp", "telegram", "web", "email")
_STAT_RANGES = {"24h": (24, 3_600_000), "7d": (7, 86_400_000), "30d": (30, 86_400_000)}


@router.get("/{project_id}/channel-stats")
async def channel_stats(
    project_id: int,
    range_: str = Query(default="24h", alias="range", pattern="^(24h|7d|30d)$"),
    tz_offset_min: int = Query(default=0, ge=-840, le=840),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_project_manager),
) -> dict[str, Any]:
    """Messages per channel over time for the Channels page's live graphs.

    24h is hourly, 7d/30d daily. tz_offset_min is the browser's minutes east of UTC, so day
    buckets start at the admin's local midnight. "received" is customer messages, "replied"
    is bot plus team replies. "chats" is chats with a customer message in the range;
    "chats_answered" is those that got a bot or team reply after it.
    """
    await load_project(db, project_id)
    count, step = _STAT_RANGES[range_]
    offset = tz_offset_min * 60_000
    now_ms = int(time.time() * 1000)
    # Bucket starts in local time; the last bucket holds "now".
    last_start = (now_ms + offset) // step * step - offset
    first_start = last_start - (count - 1) * step
    starts = [first_start + i * step for i in range(count)]

    def empty() -> dict[str, Any]:
        return {
            "received": [0] * count,
            "replied": [0] * count,
            "total_received": 0,
            "total_replied": 0,
            "chats": 0,
            "chats_answered": 0,
        }

    channels: dict[str, dict[str, Any]] = {key: empty() for key in CHANNEL_STAT_KEYS}
    rows = (
        await db.execute(
            select(Message.created_at_ms, Message.role, Lead.channel, Message.subscriber_id)
            .join(
                Lead,
                (Lead.project_id == Message.project_id)
                & (Lead.subscriber_id == Message.subscriber_id),
            )
            .where(
                Message.project_id == project_id,
                Lead.is_test.is_(False),
                Message.created_at_ms >= first_start,
            )
        )
    ).all()
    first_ask: dict[tuple[str, str], int] = {}  # chat -> its first customer message in range
    reply_times: dict[tuple[str, str], list[int]] = {}
    for created_at_ms, role, channel, sid in rows:
        stats = channels.get(channel or "")
        idx = (created_at_ms - first_start) // step
        if stats is None or not 0 <= idx < count:
            continue
        chat = (channel, sid)
        if role == "lead":
            stats["received"][idx] += 1
            stats["total_received"] += 1
            first_ask[chat] = min(created_at_ms, first_ask.get(chat, created_at_ms))
        elif role in ("bot", "agent"):
            stats["replied"][idx] += 1
            stats["total_replied"] += 1
            reply_times.setdefault(chat, []).append(created_at_ms)
    for chat, asked_at in first_ask.items():
        stats = channels[chat[0]]
        stats["chats"] += 1
        if any(t >= asked_at for t in reply_times.get(chat, ())):
            stats["chats_answered"] += 1
    return {
        "range": range_,
        "step_ms": step,
        "starts": starts,
        "now_ms": now_ms,
        "channels": channels,
    }


@router.get("/{project_id}/instagram-stats")
async def instagram_stats(
    project_id: int,
    days: int = Query(default=30, ge=1, le=90),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_project_manager),
) -> dict[str, Any]:
    """Daily sent/received Instagram message counts for the Channels page sparkline."""
    await load_project(db, project_id)
    now_ms = int(time.time() * 1000)
    since_ms = now_ms - (days - 1) * 86_400_000
    end_day = datetime.fromtimestamp(now_ms / 1000, UTC).date()
    start_day = end_day - timedelta(days=days - 1)

    buckets: dict[str, dict[str, Any]] = {}
    cur = start_day
    while cur <= end_day:
        key = cur.isoformat()
        buckets[key] = {
            "date": key,
            "label": cur.strftime("%b %d").replace(" 0", " "),
            "sent": 0,
            "received": 0,
        }
        cur += timedelta(days=1)

    rows = (
        await db.execute(
            select(Message.created_at_ms, Message.role)
            .join(
                Lead,
                (Lead.project_id == Message.project_id)
                & (Lead.subscriber_id == Message.subscriber_id),
            )
            .where(
                Message.project_id == project_id,
                Lead.channel == "instagram",
                Lead.is_test.is_(False),
                Message.created_at_ms >= since_ms,
            )
        )
    ).all()

    total_sent = 0
    total_received = 0
    for created_at_ms, role in rows:
        day_key = datetime.fromtimestamp(created_at_ms / 1000, UTC).date().isoformat()
        if day_key not in buckets:
            continue
        if role in ("bot", "agent"):
            buckets[day_key]["sent"] += 1
            total_sent += 1
        elif role == "lead":
            buckets[day_key]["received"] += 1
            total_received += 1

    return {
        "days": days,
        "total_sent": total_sent,
        "total_received": total_received,
        "daily": list(buckets.values()),
    }


@router.post(
    "/{project_id}/widget-key",
    dependencies=[Depends(audited("Made a new widget key"))],
)
async def regenerate_widget_key(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_project_manager),
) -> dict[str, Any]:
    project = await load_project(db, project_id)
    project.widget_key = new_widget_key()
    await db.commit()
    return _detail(project)


@router.post(
    "/{project_id}/widget-secret",
    dependencies=[Depends(audited("Made a new widget secret"))],
)
async def regenerate_widget_secret(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_project_manager),
) -> dict[str, Any]:
    project = await load_project(db, project_id)
    project.widget_secret = new_widget_secret()
    await db.commit()
    return _detail(project)
