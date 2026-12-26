"""Live Inbox API routes and real-time Redis Pub/Sub WebSocket."""

import asyncio
import contextlib
import json
import re
import time
import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, WebSocket, status
from pydantic import BaseModel, Field
from sqlalchemy import String, cast, delete, desc, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    SESSION_COOKIE_NAME,
    get_current_user,
    get_inbox_project,
    viewer_manages,
)
from app.api.routes.inbox_scheduled import thread_scheduled
from app.api.routes.inbox_teams import project_teams
from app.core.config import get_settings
from app.core.database import AsyncSessionLocal, get_db
from app.core.guards import same_site
from app.core.live import tell_after_commit
from app.core.realtime import relay_channel
from app.core.redis import get_redis, inbox_project_channel, publish_inbox_event
from app.core.security import verify_session_token
from app.models.help import HelpArticle
from app.models.inbox_read import InboxRead, TicketLink
from app.models.inbox_team import InboxTeam
from app.models.lead import Lead, LeadTag
from app.models.message import MediaCache, Message
from app.models.notification import Notification
from app.models.project import Project
from app.models.setting import AppSetting
from app.models.team import ProjectMember, TeamUser
from app.models.ticket import Ticket
from app.services import custom_fields as cf
from app.services import tickets as ticket_svc
from app.services.audit import audited
from app.services.bot.respond import BOT_PAUSE_MS
from app.services.chat_access import (
    SCOPE_MANAGER,
    lead_visible,
    scope_for,
    ticket_visible,
    visible_clause,
)
from app.services.chat_routing import waiting_since_many
from app.services.chat_summary import rewrite_reply, summarize_chat
from app.services.conversations import (
    BLOCKED,
    SNOOZED,
    STATUSES,
    apply_status,
    delete_conversation,
    lock_lead,
    publish_status,
    reopen_on_message,
    schedule_media_cleanup,
)
from app.services.email import email_configured
from app.services.flow.engine import WINDOW_24H_MS, is_within_24h_window
from app.services.geo import locate_ip
from app.services.handover import chat_owner
from app.services.meta.client import MetaAPIError, send_dm
from app.services.notifications import add_notifications, contact_name, project_usernames
from app.services.push import send_mention_push
from app.services.reply_email import can_email
from app.services.tickets import (
    app_usernames,
    away_usernames,
    mark_app_closed,
    mark_app_open,
    mark_offline,
    mark_online,
    on_agent_reply,
    set_away,
    ticket_settings,
    within_working_hours,
    working_ms_between,
)

router = APIRouter(tags=["inbox"])

MAX_SNOOZE_MS = 90 * 24 * 60 * 60 * 1000


class ManualReplyRequest(BaseModel):
    """Manual DM reply sent by a human agent from the Web Inbox."""

    text: str = ""
    attachment_url: str | None = None
    attachment_type: str | None = None  # image | video | file
    attachment_name: str | None = Field(default=None, max_length=200)
    attachment_size: int | None = Field(default=None, ge=0, le=100 * 1024 * 1024)
    # Email only: who is copied on this reply (None = keep the conversation's list).
    cc: list[str] | None = Field(default=None, max_length=20)
    # Email only: hidden copies for this one reply (not kept for the conversation).
    bcc: list[str] | None = Field(default=None, max_length=20)
    # A published Help Center article, sent as a card the visitor can open in the chat.
    article_id: int | None = None
    # The Inbox's own id for this reply: trying again with the same one never sends it twice.
    client_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9-]{8,64}$")


def _email_compose(project: Project, lead: Lead) -> dict[str, str]:
    """What the email composer shows: the fixed sender and the subject the reply will use."""
    from app.services.email_channel import reply_subject

    thread = dict((lead.metadata_json or {}).get("email_thread") or {})
    settings_ = dict(project.email_settings or {})
    return {
        "from_address": str(project.email_address or ""),
        "from_name": str(settings_.get("from_name") or project.name or ""),
        "to": str(lead.email or lead.subscriber_id.removeprefix("email:")),
        "subject": reply_subject(str(thread.get("subject") or f"Your message to {project.name}")),
    }


class StatusRequest(BaseModel):
    """Open, snooze or close a conversation."""

    status: str
    snoozed_until: int | None = None  # epoch ms, required when snoozing


class BlockRequest(BaseModel):
    """Block (spam) or unblock a contact."""

    blocked: bool


class TagRequest(BaseModel):
    """Add or remove a tag on a contact."""

    tag: str


class UpdateLeadRequest(BaseModel):
    """Update editable contact details, pipeline stage, and teammate assignment."""

    first_name: str | None = None
    email: str | None = None
    phone: str | None = None
    stage: str | None = None
    assigned_to: str | None = None
    team_id: int | None = None  # the team the chat is given to (None: no team)
    priority: bool | None = None  # starred as urgent: sorts to the top of the list


class NoteRequest(BaseModel):
    """Add a private internal note to a conversation."""

    text: str


async def _get_lead(db: AsyncSession, project: Project, subscriber_id: str) -> Lead:
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is None or not lead_visible(project, lead):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contact not found")
    return lead


def _bot_paused_until(lead: Lead, now_ms: int) -> int | None:
    """When the bot resumes after a teammate's reply, or None if it isn't paused."""
    if not lead.bot_paused_at:
        return None
    until = lead.bot_paused_at + BOT_PAUSE_MS
    return until if until > now_ms else None


def _by_email(m: Message) -> bool:
    if m.role != "lead":
        return m.emailed_at_ms is not None
    # Typed on the website there is no message id; an email always has one.
    return bool(m.mid) and m.subscriber_id.startswith(("web:", "email:"))


async def _now_on_email(db: AsyncSession, project_id: int, leads: list[Lead]) -> set[str]:
    """Website chats whose visitor was last reached, or last wrote, by email. A reply that
    hasn't been emailed says nothing about where they are, so it doesn't count."""
    subs = [
        ld.subscriber_id
        for ld in leads
        if ld.channel == "web" and (ld.metadata_json or {}).get("email_sent_at_ms")
    ]
    if not subs:
        return set()
    latest = (
        select(func.max(Message.id))
        .where(
            Message.project_id == project_id,
            Message.subscriber_id.in_(subs),
            or_(Message.role == "lead", Message.emailed_at_ms.is_not(None)),
        )
        .group_by(Message.subscriber_id)
    )
    rows = await db.scalars(select(Message).where(Message.id.in_(latest)))
    return {m.subscriber_id for m in rows if _by_email(m)}


def _normalize_attachments(
    attachments: list[dict[str, Any]] | None,
    cached: MediaCache | None = None,
) -> list[dict[str, Any]]:
    """Ensure every attachment has top-level 'type' and 'url' when available."""
    normalized: list[dict[str, Any]] = []
    for raw in attachments or []:
        if not isinstance(raw, dict):
            continue
        if raw.get("type") in ("actions", "ticket"):
            continue  # chatbot buttons and ticket markers are for the visitor's widget
        item = dict(raw)
        if not item.get("url"):
            payload = item.get("payload")
            if isinstance(payload, dict) and payload.get("url"):
                item["url"] = payload["url"]
            elif cached and cached.cloudinary_url and item.get("type") != "source":
                item["url"] = cached.cloudinary_url
        item.setdefault("type", cached.media_type if cached else "file")
        normalized.append(item)
    if not normalized and cached and cached.cloudinary_url:
        normalized.append({"type": cached.media_type, "url": cached.cloudinary_url})
    return normalized


def _preview(message: Message) -> str:
    """The thread list's last-message line: the text, or what was attached."""
    if (message.text or "").strip():
        return message.text
    for item in message.attachments or []:
        if isinstance(item, dict) and item.get("type") == "article":
            return f"📖 {item.get('title') or 'Article'}"
        if isinstance(item, dict) and item.get("type") == "image":
            return "📷 Photo"
        if isinstance(item, dict) and item.get("type") in ("file", "video"):
            return f"📄 {item.get('name') or 'File'}"
    return message.text or ""


def _window_remaining_ms(lead: Lead, now_ms: int) -> int:
    if lead.channel != "instagram":
        return WINDOW_24H_MS  # Only Instagram enforces Meta's 24-hour messaging window.
    if not lead.last_inbound_at:
        return 0
    return max(0, (lead.last_inbound_at + WINDOW_24H_MS) - now_ms)


@router.get("/api/inbox/team")
async def list_inbox_team(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    """List assignable users (admin + active teammates) for the selected project.

    `online` means they have HelpAssist open, on any page."""
    settings = get_settings()
    members = (
        await db.scalars(
            select(TeamUser)
            .where(
                TeamUser.is_active.is_(True),
                TeamUser.username != settings.ADMIN_USERNAME,
                or_(
                    TeamUser.is_admin.is_(True),
                    TeamUser.id.in_(
                        select(ProjectMember.user_id).where(ProjectMember.project_id == project.id)
                    ),
                ),
            )
            .order_by(TeamUser.display_name)
        )
    ).all()
    managers = set(
        (
            await db.scalars(
                select(ProjectMember.user_id).where(
                    ProjectMember.project_id == project.id, ProjectMember.scope == SCOPE_MANAGER
                )
            )
        ).all()
    )
    admin_avatar_row = await db.scalar(
        select(AppSetting).where(AppSetting.key == f"user_avatar:{settings.ADMIN_USERNAME}")
    )

    open_chats: dict[str, int] = {}
    lead_metas = (
        await db.scalars(
            select(Lead.metadata_json).where(
                Lead.project_id == project.id,
                Lead.conversation_status != "closed",
                Lead.status != BLOCKED,
            )
        )
    ).all()
    for meta in lead_metas:
        assignee = (meta or {}).get("assigned_to") if isinstance(meta, dict) else None
        if assignee:
            open_chats[assignee] = open_chats.get(assignee, 0) + 1

    open_tickets: dict[str, int] = {}
    ticket_assignees = (
        await db.scalars(
            select(Ticket.assignee).where(
                Ticket.project_id == project.id,
                Ticket.status == ticket_svc.OPEN,
                Ticket.assignee.is_not(None),
            )
        )
    ).all()
    for assignee in ticket_assignees:
        if assignee:
            open_tickets[assignee] = open_tickets.get(assignee, 0) + 1

    away = await away_usernames()
    online = await app_usernames()
    me = str(user.get("sub") or "")
    if me and me not in online and me not in away:
        # Just opened the app: its live connection may still be on the way.
        await mark_app_open(f"{me}|page", 30)
        online.add(me)
    teams_of: dict[str, list[dict[str, Any]]] = {}
    for team in await project_teams(db, project.id):
        for member in team.members or []:
            teams_of.setdefault(member, []).append(
                {"id": team.id, "name": team.name, "icon": team.icon, "color": team.color}
            )
    users: list[dict[str, Any]] = [
        {
            "username": settings.ADMIN_USERNAME,
            "away": settings.ADMIN_USERNAME in away,
            "online": settings.ADMIN_USERNAME in online,
            "teams": teams_of.get(settings.ADMIN_USERNAME, []),
            "display_name": "Admin",
            "role": "admin",
            "avatar_url": admin_avatar_row.value
            if admin_avatar_row and admin_avatar_row.value
            else None,
            "open_chats": open_chats.get(settings.ADMIN_USERNAME, 0),
            "open_tickets": open_tickets.get(settings.ADMIN_USERNAME, 0),
        }
    ]
    for m in members:
        users.append(
            {
                "username": m.username,
                "display_name": m.display_name,
                "away": m.username in away,
                "online": m.username in online,
                "teams": teams_of.get(m.username, []),
                "role": "admin" if m.is_admin else ("manager" if m.id in managers else "agent"),
                "avatar_url": m.avatar_url,
                "open_chats": open_chats.get(m.username, 0),
                "open_tickets": open_tickets.get(m.username, 0),
            }
        )
    return users


class AwayRequest(BaseModel):
    away: bool


@router.get("/api/inbox/away")
async def get_away(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    """Whether you're set to Away (no new chats come to you)."""
    since = (await away_usernames()).get(str(user.get("sub") or ""))
    return {"away": since is not None, "since_ms": since}


@router.put("/api/inbox/away")
async def put_away(
    body: AwayRequest,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Switch yourself to Away or back to available, for every project. While away, new
    chats skip you, a customer waiting on you is handed to someone available, and you don't
    count as online on the website."""
    username = str(user.get("sub") or "")
    if not username:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not signed in")
    since = await set_away(username, body.away)
    project_ids = (
        await db.scalars(
            select(ProjectMember.project_id)
            .join(TeamUser, TeamUser.id == ProjectMember.user_id)
            .where(TeamUser.username == username)
        )
    ).all()
    if user.get("role") == "admin":
        project_ids = (await db.scalars(select(Project.id))).all()
    for pid in project_ids:
        await publish_inbox_event(pid, "", "agent.away", {"username": username, "away": body.away})
    return {"away": body.away, "since_ms": since}


async def _reads_start_ms(db: AsyncSession) -> int:
    """Chats from before per-person read marks existed count as read up to then."""
    row = await db.scalar(select(AppSetting).where(AppSetting.key == "inbox_reads_start_ms"))
    try:
        return int(row.value) if row is not None else 0
    except ValueError:
        return 0


async def _mark_read(
    db: AsyncSession, project_id: int, subscriber_id: str, username: str, at_ms: int
) -> None:
    """Remember that this teammate has read the chat up to now (the caller commits)."""
    if not username:
        return
    row = await db.get(InboxRead, (project_id, subscriber_id, username))
    if row is None:
        db.add(InboxRead(
            project_id=project_id, subscriber_id=subscriber_id, username=username,
            read_at_ms=at_ms,
        ))
    elif row.read_at_ms < at_ms:
        row.read_at_ms = at_ms


async def _unread_counts(
    db: AsyncSession, project_id: int, subs: list[str], username: str
) -> dict[str, int]:
    """Customer messages each chat got since this teammate last read it (any device)."""
    if not subs or not username:
        return {}
    start = await _reads_start_ms(db)
    rows = (
        await db.execute(
            select(Message.subscriber_id, func.count(Message.id))
            .outerjoin(
                InboxRead,
                (InboxRead.project_id == Message.project_id)
                & (InboxRead.subscriber_id == Message.subscriber_id)
                & (InboxRead.username == username),
            )
            .where(
                Message.project_id == project_id,
                Message.subscriber_id.in_(subs),
                Message.role == "lead",
                Message.created_at_ms > func.coalesce(InboxRead.read_at_ms, start),
            )
            .group_by(Message.subscriber_id)
        )
    ).all()
    return {sid: int(n) for sid, n in rows if n}


# The Inbox list holds every open/snoozed chat up to this many, plus the latest closed ones.
MAX_ACTIVE_THREADS = 2000
MAX_CLOSED_THREADS = 200


@router.get("/api/inbox/threads")
async def list_threads(
    ids: Annotated[list[str] | None, Query(max_length=50)] = None,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    """List the project's chats ordered by most recent inbound activity: every open or
    snoozed chat (the work queue: none may go missing, the folder counts come from this),
    plus the most recent closed ones. With `ids`, only those chats: the screen asks for the
    ones that just changed instead of the whole list."""
    only = [Lead.subscriber_id.in_(ids)] if ids else []
    order = (desc(Lead.last_inbound_at).nulls_last(), desc(Lead.created_at))
    active = (
        await db.scalars(
            select(Lead)
            .where(
                Lead.project_id == project.id,
                Lead.conversation_status != "closed",
                *visible_clause(project),
                *only,
            )
            .order_by(*order)
            .limit(MAX_ACTIVE_THREADS)
        )
    ).all()
    closed = (
        await db.scalars(
            select(Lead)
            .where(
                Lead.project_id == project.id,
                Lead.conversation_status == "closed",
                *visible_clause(project),
                *only,
            )
            .order_by(*order)
            .limit(MAX_CLOSED_THREADS)
        )
    ).all()
    leads = sorted(
        [*active, *closed],
        key=lambda ld: (
            ld.last_inbound_at is not None,
            ld.last_inbound_at or 0,
            ld.created_at.timestamp() if ld.created_at else 0,
        ),
        reverse=True,
    )
    now_ms = int(time.time() * 1000)
    subs = [ld.subscriber_id for ld in leads]
    last_ids = (
        select(func.max(Message.id))
        .where(Message.project_id == project.id, Message.subscriber_id.in_(subs))
        .group_by(Message.subscriber_id)
    )
    last_msgs = {
        m.subscriber_id: m
        for m in (await db.scalars(select(Message).where(Message.id.in_(last_ids)))).all()
    } if subs else {}
    on_email = await _now_on_email(db, project.id, leads)
    waiting = await waiting_since_many(db, project, leads, now_ms)
    unread = await _unread_counts(db, project.id, subs, str(user.get("sub") or ""))
    reply_target_min = int(ticket_settings(project)["reply_target_min"])
    hours_open = within_working_hours(project, now_ms)
    chat_fields = cf.definitions(project.custom_fields, "chat")
    team_ids = {t.id for t in await project_teams(db, project.id)}
    tag_rows = (
        await db.execute(
            select(LeadTag.subscriber_id, LeadTag.tag).where(
                LeadTag.project_id == project.id, LeadTag.subscriber_id.in_(subs)
            )
        )
    ).all()
    tags_by_sub: dict[str, list[str]] = {}
    for sid, tg in tag_rows:
        tags_by_sub.setdefault(sid, []).append(tg)
    threads: list[dict[str, Any]] = []
    for lead in leads:
        last_msg = last_msgs.get(lead.subscriber_id)
        meta = lead.metadata_json or {}
        since = waiting.get(lead.subscriber_id)
        waited = working_ms_between(project, since, now_ms) if since else 0
        threads.append(
            {
                "subscriber_id": lead.subscriber_id,
                "username": lead.username,
                "first_name": lead.first_name,
                "email": lead.email,
                "identity_verified": lead.identity_verified,
                "profile_pic_url": lead.profile_pic_url,
                "channel": lead.channel,
                # A website chat that has moved to email (the list's channel mark turns over).
                "on_email": lead.subscriber_id in on_email,
                "status": lead.status,
                "stage": lead.stage,
                "needs_human": lead.needs_human,
                "conversation_status": lead.conversation_status,
                "snoozed_until": lead.snoozed_until,
                "entry_source": meta.get("entry_source"),
                "assigned_to": meta.get("assigned_to"),
                "priority": bool(meta.get("priority")),
                "unread_count": min(unread.get(lead.subscriber_id, 0), 99),
                "merged_into": meta.get("merged_into"),
                "team_id": meta.get("team_id") if meta.get("team_id") in team_ids else None,
                "mentioned_me": user["sub"] in (meta.get("unread_mentions") or []),
                "waiting_since_ms": since,
                # The reply clock only runs in working hours: the screen counts on from
                # wait_clock_ms, or shows wait_paused_ms frozen while the team is off.
                "wait_clock_ms": now_ms - waited if since and hours_open else None,
                "wait_paused_ms": waited if since and not hours_open else None,
                "reply_target_min": reply_target_min,
                "tags": tags_by_sub.get(lead.subscriber_id, []),
                "fields": cf.shown_values(meta.get("fields"), chat_fields),
                "current_user": user["sub"],
                "window_remaining_ms": _window_remaining_ms(lead, now_ms),
                "last_message": _preview(last_msg) if last_msg else "",
                "last_message_at": last_msg.created_at_ms if last_msg else None,
                # Who wrote the last message (lead, bot or agent): the list marks team replies.
                "last_message_role": last_msg.role if last_msg else None,
                # Website chats: how far the visitor's page has received and read replies
                # (the list's grey and blue double ticks).
                "visitor_delivered_at_ms": meta.get("visitor_delivered_at_ms"),
                "visitor_seen_at_ms": meta.get("visitor_seen_at_ms"),
                # Email: a link in our reply was clicked / our email bounced.
                "email_clicked_at_ms": meta.get("email_clicked_at_ms"),
                "email_bounce": meta.get("email_bounce"),
                "started_at_ms": (
                    int(lead.created_at.timestamp() * 1000) if lead.created_at else None
                ),
            }
        )
    return threads


def _snippet(text: str, q: str, width: int = 70) -> str:
    """A short piece of the text around the first match, so results show why they matched."""
    flat = " ".join(text.split())
    at = flat.lower().find(q.lower())
    if at < 0:
        return flat[: width * 2]
    start = max(0, at - width // 2)
    end = min(len(flat), at + len(q) + width)
    return ("…" if start else "") + flat[start:end] + ("…" if end < len(flat) else "")


@router.get("/api/inbox/search")
async def search_conversations(
    q: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> list[dict[str, Any]]:
    """Find chats by anything said in them, internal notes, or the contact's details."""
    query = q.strip()[:100]
    if len(query) < 2:
        return []
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    pattern = f"%{escaped}%"
    hits: dict[str, dict[str, Any]] = {}

    def keep(sid: str, kind: str, snippet: str, at_ms: int | None) -> None:
        if sid not in hits:
            hits[sid] = {"subscriber_id": sid, "match": kind, "snippet": snippet, "at_ms": at_ms}

    contacts = (
        await db.scalars(
            select(Lead)
            .where(
                Lead.project_id == project.id,
                or_(
                    Lead.first_name.ilike(pattern, escape="\\"),
                    Lead.username.ilike(pattern, escape="\\"),
                    Lead.email.ilike(pattern, escape="\\"),
                    Lead.subscriber_id.ilike(pattern, escape="\\"),
                    cast(Lead.metadata_json, String).ilike(pattern, escape="\\"),
                ),
            )
            .limit(200)
        )
    ).all()
    leads: dict[str, Lead] = {lead.subscriber_id: lead for lead in contacts}

    messages = (
        await db.scalars(
            select(Message)
            .where(
                Message.project_id == project.id,
                Message.text.ilike(pattern, escape="\\"),
            )
            .order_by(desc(Message.id))
            .limit(300)
        )
    ).all()
    for m in messages:
        keep(m.subscriber_id, "message", _snippet(m.text, query), m.created_at_ms)

    low = query.lower()
    for lead in contacts:
        meta = lead.metadata_json or {}
        for note in meta.get("notes") or []:
            if low in str(note.get("text") or "").lower():
                keep(
                    lead.subscriber_id,
                    "note",
                    _snippet(str(note["text"]), query),
                    note.get("created_at_ms"),
                )
                break
        for label, value in (
            ("Name", lead.first_name),
            ("Username", lead.username),
            ("Email", lead.email),
            ("Phone", meta.get("phone")),
        ):
            if value and low in str(value).lower():
                keep(lead.subscriber_id, "contact", f"{label}: {value}", lead.last_inbound_at)
                break

    missing = [sid for sid in hits if sid not in leads]
    if missing:
        for lead in (
            await db.scalars(
                select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id.in_(missing))
            )
        ).all():
            leads[lead.subscriber_id] = lead

    results: list[dict[str, Any]] = []
    for sid, hit in hits.items():
        found = leads.get(sid)
        if found is None or not lead_visible(project, found):
            continue
        results.append(
            {
                **hit,
                "username": found.username,
                "first_name": found.first_name,
                "email": found.email,
                "channel": found.channel,
                "conversation_status": found.conversation_status,
            }
        )
    results.sort(key=lambda r: r["at_ms"] or 0, reverse=True)
    return results[:30]


@router.get("/api/inbox/threads/{subscriber_id}")
async def get_thread(
    subscriber_id: str,
    seen: bool = True,
    limit: int = 100,
    before_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Fetch full message history and tags for a specific contact. `seen=false` (the Inbox
    tab is in the background) loads it without telling the visitor it was seen.

    Long chats come in pages: the latest `limit` messages, and `before_id` for older ones
    ("Load older messages"). Chats merged into this one show their messages too."""
    lead = await _get_lead(db, project, subscriber_id)
    limit = max(1, min(limit, 2000))
    pre_meta = lead.metadata_json or {}
    merged_from = [s for s in (pre_meta.get("merged_from") or []) if isinstance(s, str)]
    page = select(Message).where(
        Message.project_id == project.id,
        Message.subscriber_id.in_([subscriber_id, *merged_from]),
    )
    if before_id is not None:
        # Older than that message by time (ids can be out of order for imported history).
        anchor = await db.scalar(
            select(Message.created_at_ms).where(
                Message.project_id == project.id, Message.id == before_id
            )
        )
        if anchor is not None:
            page = page.where(
                or_(
                    Message.created_at_ms < anchor,
                    (Message.created_at_ms == anchor) & (Message.id < before_id),
                )
            )
    newest_first = (desc(Message.created_at_ms), desc(Message.id))
    msgs = list((await db.scalars(page.order_by(*newest_first).limit(limit + 1))).all())
    has_more = len(msgs) > limit
    msgs = msgs[:limit][::-1]
    own = [m for m in msgs if m.subscriber_id == subscriber_id]
    profiles: dict[str, dict[str, Any] | None] = {}
    for author in {m.author for m in msgs if m.role == "agent" and m.author}:
        profiles[author] = await _inbox_agent_profile(db, author)
    tags = list(
        (
            await db.scalars(
                select(LeadTag.tag).where(
                    LeadTag.project_id == project.id, LeadTag.subscriber_id == subscriber_id
                )
            )
        ).all()
    )
    now_ms = int(time.time() * 1000)
    meta = dict(lead.metadata_json or {})
    latest_lead_ms = max((m.created_at_ms for m in own if m.role == "lead"), default=0)
    if seen and before_id is None:
        await _mark_read(db, project.id, subscriber_id, str(user.get("sub") or ""), now_ms)
        await db.commit()
    if seen and latest_lead_ms and latest_lead_ms > int(meta.get("agent_seen_at_ms") or 0):
        await lock_lead(db, lead)  # don't erase a note a chatbot rule is adding right now
        meta = dict(lead.metadata_json or {})
        meta["agent_seen_at_ms"] = now_ms
        lead.metadata_json = meta
        await db.commit()
        await publish_inbox_event(project.id, subscriber_id, "agent.seen", {"at_ms": now_ms})
    location = meta.get("geo") if isinstance(meta.get("geo"), dict) else None
    if meta.get("ip") and (location is None or location.get("ip") != meta["ip"]):
        # Looked up once per visitor IP, the first time someone opens the chat.
        location = {**(await locate_ip(meta["ip"]) or {}), "ip": meta["ip"]}
        await lock_lead(db, lead)
        meta = dict(lead.metadata_json or {})
        meta["geo"] = location
        lead.metadata_json = meta
        await db.commit()
    first_reply, last_reply = (
        await db.execute(
            select(func.min(Message.created_at_ms), func.max(Message.created_at_ms)).where(
                Message.project_id == project.id,
                Message.subscriber_id == subscriber_id,
                Message.role != "lead",
            )
        )
    ).one()
    visited_pages = meta.get("visited_pages") or (
        [meta["page_url"]] if meta.get("page_url") else []
    )
    cache_by_mid: dict[str, MediaCache] = {}
    mids = [m.mid for m in msgs if m.mid]
    if mids:
        cached_rows = (await db.scalars(select(MediaCache).where(MediaCache.mid.in_(mids)))).all()
        cache_by_mid = {c.mid: c for c in cached_rows}
    return {
        "current_user": user["sub"],
        "lead": {
            "subscriber_id": lead.subscriber_id,
            "username": lead.username,
            "first_name": lead.first_name,
            "email": lead.email,
            "phone": meta.get("phone"),
            "identity_verified": lead.identity_verified,
            "page_url": meta.get("page_url"),
            "visited_pages": visited_pages,
            "user_agent": meta.get("user_agent"),
            "ip_address": meta.get("ip"),
            "location": (
                {k: v for k, v in location.items() if k != "ip"}
                if location and location.get("country")
                else None
            ),
            "notes": meta.get("notes", []),
            "priority": bool(meta.get("priority")),
            "entry_source": meta.get("entry_source"),
            "assigned_to": meta.get("assigned_to"),
            "team_id": meta.get("team_id")
            if meta.get("team_id") in {t.id for t in await project_teams(db, project.id)}
            else None,
            "current_user": user["sub"],
            "profile_pic_url": lead.profile_pic_url,
            "channel": lead.channel,
            "status": lead.status,
            "stage": lead.stage,
            "needs_human": lead.needs_human,
            "email_cc": list((meta.get("email_thread") or {}).get("cc") or [])
            if lead.channel == "email"
            else [],
            # Website chats: a reply they miss reaches them by email.
            "emails_missed_replies": can_email(project, lead),
            "used_email": lead.channel == "web" and bool(meta.get("email_sent_at_ms")),
            "email_compose": _email_compose(project, lead) if lead.channel == "email" else None,
            "conversation_status": lead.conversation_status,
            "snoozed_until": lead.snoozed_until,
            "created_at_ms": int(lead.created_at.timestamp() * 1000) if lead.created_at else None,
            "closed_at": lead.closed_at,
            "ended_by_visitor": bool(lead.closed_at)
            and meta.get("visitor_ended_at") == lead.closed_at,
            "first_reply_at": first_reply,
            "last_reply_at": last_reply,
            "bot_paused_until": _bot_paused_until(lead, now_ms),
            "window_remaining_ms": _window_remaining_ms(lead, now_ms),
            "visitor_seen_at_ms": meta.get("visitor_seen_at_ms"),
            "visitor_delivered_at_ms": meta.get("visitor_delivered_at_ms"),
            "email_clicked_at_ms": meta.get("email_clicked_at_ms"),
            "email_bounce": meta.get("email_bounce"),
            "agent_seen_at_ms": meta.get("agent_seen_at_ms"),
            "conversation_rating": meta.get("conversation_rating"),
            "fields": cf.shown_values(
                meta.get("fields"), cf.definitions(project.custom_fields, "chat")
            ),
            "tags": tags,
            # Merging a chat someone handed over means they can't take it back: say so first.
            "handed_over_by": await chat_owner(db, lead),
            "merged_into": meta.get("merged_into"),
            "merged_from": [
                {"subscriber_id": s, "name": n}
                for s, n in (await _chat_names(db, project.id, merged_from)).items()
            ],
            "linked_tickets": await _linked_tickets(db, project.id, subscriber_id),
            "activity": await _activity_stats(db, project.id, [subscriber_id, *merged_from]),
        },
        "has_more": has_more,
        "scheduled": await thread_scheduled(db, project.id, subscriber_id)
        if lead.channel == "email"
        else [],
        "messages": [
            {
                "id": m.id,
                "role": m.role,
                "text": m.text,
                "attachments": _normalize_attachments(
                    m.attachments, cache_by_mid.get(m.mid) if m.mid else None
                ),
                "created_at_ms": m.created_at_ms,
                # Website chats: they answered from their email app / we emailed them this reply.
                "by_email": lead.channel == "web" and _by_email(m),
                # Who on the team sent it (name + photo), so each reply shows its sender.
                "author": m.author if m.role == "agent" else None,
                "agent": profiles.get(m.author) if m.role == "agent" and m.author else None,
                # From a chat merged into this one (shown to the team only).
                "merged_from": m.subscriber_id if m.subscriber_id != subscriber_id else None,
            }
            for m in msgs
        ],
    }


async def _activity_stats(
    db: AsyncSession, project_id: int, subscriber_ids: list[str]
) -> dict[str, int]:
    """Message counts for the details card: everything in the chat, merged chats included."""
    rows = (
        await db.execute(
            select(Message.role, func.count())
            .where(Message.project_id == project_id, Message.subscriber_id.in_(subscriber_ids))
            .group_by(Message.role)
        )
    ).all()
    by_role = {str(role): int(count) for role, count in rows}
    received = by_role.get("lead", 0)
    ai = by_role.get("bot", 0)
    human = by_role.get("agent", 0)
    return {
        "total": received + ai + human,
        "received": received,
        "sent": ai + human,
        "ai_replies": ai,
        "human": human,
    }


async def _chat_names(db: AsyncSession, project_id: int, subs: list[str]) -> dict[str, str]:
    if not subs:
        return {}
    leads = (
        await db.scalars(
            select(Lead).where(Lead.project_id == project_id, Lead.subscriber_id.in_(subs))
        )
    ).all()
    by_sub = {ld.subscriber_id: contact_name(ld) for ld in leads}
    return {s: by_sub[s] for s in subs if s in by_sub}


async def _linked_tickets(
    db: AsyncSession, project_id: int, subscriber_id: str
) -> list[dict[str, Any]]:
    """Tickets from other chats that this chat is linked to."""
    rows = (
        await db.execute(
            select(Ticket, TicketLink.created_at_ms)
            .join(
                TicketLink,
                (TicketLink.ticket_id == Ticket.id) & (TicketLink.project_id == Ticket.project_id),
            )
            .where(TicketLink.project_id == project_id, TicketLink.subscriber_id == subscriber_id)
            .order_by(TicketLink.created_at_ms)
        )
    ).all()
    return [
        {
            "id": t.id,
            "subject": t.subject,
            "status": t.status,
            "subscriber_id": t.subscriber_id,
            "linked_at_ms": at,
        }
        for t, at in rows
    ]


class MergeRequest(BaseModel):
    from_subscriber_id: str = Field(min_length=1, max_length=128)


@router.post("/api/inbox/threads/{subscriber_id}/merge")
async def merge_chats(
    subscriber_id: str,
    body: MergeRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Merge another chat into this one, like Intercom. The other chat is closed and its
    messages, notes, tags and tickets show here for the team. Customers see nothing new:
    each keeps their own chat window, so one customer never sees another's messages."""
    other_id = body.from_subscriber_id
    if other_id == subscriber_id:
        raise HTTPException(status_code=400, detail="Pick a different chat to merge.")
    main = await _get_lead(db, project, subscriber_id)
    other = await _get_lead(db, project, other_id)
    await lock_lead(db, main)
    await lock_lead(db, other)
    main_meta = dict(main.metadata_json or {})
    other_meta = dict(other.metadata_json or {})
    if main_meta.get("merged_into"):
        raise HTTPException(status_code=400, detail="This chat was merged into another one.")
    if other_meta.get("merged_into"):
        raise HTTPException(status_code=400, detail="That chat is already merged.")
    now_ms = int(time.time() * 1000)
    merged = [s for s in main_meta.get("merged_from") or [] if s != other_id]
    merged += [other_id, *[s for s in other_meta.get("merged_from") or [] if s not in merged]]
    main_meta["merged_from"] = merged[:50]
    notes = [*(main_meta.get("notes") or []), *(other_meta.get("notes") or [])]
    notes.sort(key=lambda n: int(n.get("created_at_ms") or 0), reverse=True)
    main_meta["notes"] = notes[:100]
    main.metadata_json = main_meta
    other_meta["merged_into"] = subscriber_id
    other_meta.pop("merged_from", None)
    other_meta["notes"] = []
    other.metadata_json = other_meta
    if other.conversation_status != "closed":
        apply_status(other, "closed", now_ms)
    other.needs_human = False
    have = set(
        (
            await db.scalars(
                select(LeadTag.tag).where(
                    LeadTag.project_id == project.id, LeadTag.subscriber_id == subscriber_id
                )
            )
        ).all()
    )
    for tag in (
        await db.scalars(
            select(LeadTag.tag).where(
                LeadTag.project_id == project.id, LeadTag.subscriber_id == other_id
            )
        )
    ).all():
        if tag not in have:
            db.add(LeadTag(project_id=project.id, subscriber_id=subscriber_id, tag=tag))
            have.add(tag)
    linked = set(
        (
            await db.scalars(
                select(TicketLink.ticket_id).where(
                    TicketLink.project_id == project.id, TicketLink.subscriber_id == subscriber_id
                )
            )
        ).all()
    )
    for tid in (
        await db.scalars(
            select(Ticket.id).where(Ticket.project_id == project.id, Ticket.subscriber_id == other_id)
        )
    ).all():
        if tid not in linked:
            db.add(TicketLink(
                project_id=project.id, ticket_id=tid, subscriber_id=subscriber_id,
                linked_by=str(user.get("sub") or ""), created_at_ms=now_ms,
            ))
    await db.commit()
    await publish_status(other)
    await publish_inbox_event(project.id, subscriber_id, "lead.updated", {"merged": other_id})
    return {"status": "ok", "merged_from": main_meta["merged_from"]}


class TicketLinkRequest(BaseModel):
    ticket_id: int


@router.post("/api/inbox/threads/{subscriber_id}/ticket-links")
async def link_ticket(
    subscriber_id: str,
    body: TicketLinkRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    """Link this chat to an existing ticket (e.g. many customers with the same problem)."""
    await _get_lead(db, project, subscriber_id)
    ticket = await db.scalar(
        select(Ticket).where(Ticket.project_id == project.id, Ticket.id == body.ticket_id)
    )
    if ticket is None or not await ticket_visible(db, project, ticket):
        raise HTTPException(status_code=404, detail="Ticket not found")
    if ticket.subscriber_id == subscriber_id:
        raise HTTPException(status_code=400, detail="That ticket already belongs to this chat.")
    if await db.get(TicketLink, (project.id, ticket.id, subscriber_id)) is None:
        db.add(TicketLink(
            project_id=project.id, ticket_id=ticket.id, subscriber_id=subscriber_id,
            linked_by=str(user.get("sub") or ""), created_at_ms=int(time.time() * 1000),
        ))
        await db.commit()
    await publish_inbox_event(project.id, subscriber_id, "lead.updated", {"ticket_link": ticket.id})
    return await _linked_tickets(db, project.id, subscriber_id)


@router.delete("/api/inbox/threads/{subscriber_id}/ticket-links/{ticket_id}")
async def unlink_ticket(
    subscriber_id: str,
    ticket_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> list[dict[str, Any]]:
    await _get_lead(db, project, subscriber_id)
    await db.execute(
        delete(TicketLink).where(
            TicketLink.project_id == project.id,
            TicketLink.subscriber_id == subscriber_id,
            TicketLink.ticket_id == ticket_id,
        )
    )
    await db.commit()
    await publish_inbox_event(project.id, subscriber_id, "lead.updated", {"ticket_link": ticket_id})
    return await _linked_tickets(db, project.id, subscriber_id)


def _agent_initials(name: str) -> str:
    parts = [p for p in name.strip().split() if p]
    if not parts:
        return "T"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[-1][0]).upper()


async def _agent_profile_from_user(db: AsyncSession, user: dict[str, Any]) -> dict[str, Any]:
    role = str(user.get("role") or "")
    username = str(user.get("sub") or "")
    name = "Team"
    avatar_url: str | None = None
    if role == "agent" or user.get("uid") is not None:
        uid = user.get("uid")
        member = await db.scalar(
            select(TeamUser).where(TeamUser.id == uid)
            if uid
            else select(TeamUser).where(TeamUser.username == username)
        )
        if member is not None:
            name = member.display_name
            avatar_url = member.avatar_url
        elif user.get("name"):
            name = str(user["name"])
    else:
        setting = await db.scalar(
            select(AppSetting).where(AppSetting.key == f"user_avatar:{username}")
        )
        if setting is not None and setting.value:
            avatar_url = setting.value
        if username and username.lower() != "admin":
            name = username
    return {"name": name, "initials": _agent_initials(name), "avatar_url": avatar_url}


async def _agent_profile_by_username(
    db: AsyncSession, username: str | None
) -> dict[str, Any] | None:
    if not username:
        return None
    if username == get_settings().ADMIN_USERNAME:
        setting = await db.scalar(
            select(AppSetting).where(AppSetting.key == f"user_avatar:{username}")
        )
        avatar_url = setting.value if setting is not None and setting.value else None
        label = "Team" if username.lower() == "admin" else username
        return {"name": label, "initials": _agent_initials(label), "avatar_url": avatar_url}
    member = await db.scalar(select(TeamUser).where(TeamUser.username == username))
    if member is None:
        return None
    return {
        "name": member.display_name,
        "initials": _agent_initials(member.display_name),
        "avatar_url": member.avatar_url,
    }


async def _inbox_agent_profile(db: AsyncSession, username: str) -> dict[str, Any] | None:
    """A teammate's name and photo as the team sees it (the admin shows as "Admin", not "Team")."""
    profile = await _agent_profile_by_username(db, username)
    if (
        profile is not None
        and username == get_settings().ADMIN_USERNAME
        and profile["name"] == "Team"
    ):
        profile = {**profile, "name": "Admin", "initials": "AD"}
    return profile


# A reply that got no answer counts as under way for this long; a sent one is remembered a day.
REPLY_PENDING_SECONDS = 120
REPLY_SENT_SECONDS = 86_400


@router.post("/api/inbox/threads/{subscriber_id}/reply")
async def reply_once(
    subscriber_id: str,
    body: ManualReplyRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Send a reply. With a ``client_id``, the same reply is never sent a second time."""
    if body.client_id is None:
        return await send_manual_reply(subscriber_id, body, request, db, project, user)
    redis = get_redis()
    key = f"instaflow:{project.id}:reply:{subscriber_id}:{body.client_id}"
    if not await redis.set(key, "pending", nx=True, ex=REPLY_PENDING_SECONDS):
        if await redis.get(key) in ("sent", b"sent"):
            return {"status": "sent", "mid": None}
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Still being sent. Try again in a minute.",
        )
    try:
        result = await send_manual_reply(subscriber_id, body, request, db, project, user)
    except HTTPException:
        # Refused, so nothing went out: it can be tried again straight away.
        await redis.delete(key)
        raise
    await redis.set(key, "sent", ex=REPLY_SENT_SECONDS)
    return result


async def send_manual_reply(
    subscriber_id: str,
    body: ManualReplyRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Send a manual reply from the Web Inbox (Instagram enforces Meta's 24h window)."""
    lead = await _get_lead(db, project, subscriber_id)
    now_ms = int(time.time() * 1000)
    mid: str | None = None
    text = body.text.strip()
    if not text and not body.attachment_url and body.article_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message is empty")
    article_card = (
        await _article_card(db, project, body.article_id) if body.article_id is not None else None
    )
    # Instagram and email can't show the card: they get the title and the link.
    sent_text = text
    if article_card is not None and lead.channel in ("instagram", "email", "whatsapp", "telegram"):
        if not article_card["url"]:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Turn on the public help site (Help Center → Settings) to send articles "
                "by Instagram or email.",
            )
        link = f"{article_card['title']}: {article_card['url']}"
        sent_text = f"{text}\n\n{link}" if text else link
    att_type = body.attachment_type or "image"
    if att_type not in ("image", "video", "file"):
        att_type = "image"
    attachment: dict[str, Any] | None = None
    if body.attachment_url:
        attachment = {"type": att_type, "url": body.attachment_url}
        if body.attachment_name:
            attachment["name"] = body.attachment_name
        if body.attachment_size:
            attachment["size"] = body.attachment_size

    if lead.channel == "instagram":
        if not is_within_24h_window(lead, now_ms):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="24-hour Meta messaging window has expired for this contact",
            )
        if not project.ig_token or not project.ig_user_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Instagram account is not connected yet",
            )
        try:
            if attachment and att_type == "file":
                # Instagram DMs don't take documents: send the link instead.
                label = body.attachment_name or "File"
                link = f"{label}: {body.attachment_url}"
                mid = await send_dm(
                    project.ig_token,
                    project.ig_user_id,
                    subscriber_id,
                    f"{sent_text}\n{link}" if sent_text else link,
                )
            else:
                mid = await send_dm(
                    project.ig_token,
                    project.ig_user_id,
                    subscriber_id,
                    sent_text,
                    attachment_url=body.attachment_url,
                    attachment_type=att_type,
                )
        except MetaAPIError as exc:
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    elif lead.channel == "email":
        from app.services.email_channel import MailboxError
        from app.services.email_inbox import send_email_reply

        if not sent_text and attachment is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message is empty")
        from app.services.email_channel import clean_cc

        if body.cc is not None:
            contact = (lead.email or subscriber_id.removeprefix("email:")).lower()
            mailbox = str(project.email_address or "").lower()
            typed = [c.strip().lower() for c in body.cc if c.strip()]
            cc = clean_cc(typed, {contact, mailbox})
            bad = [c for c in typed if c not in cc and c not in {contact, mailbox}]
            if bad:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Not a valid email address: {bad[0][:80]}",
                )
            await lock_lead(db, lead)
            meta = dict(lead.metadata_json or {})
            meta["email_thread"] = {**dict(meta.get("email_thread") or {}), "cc": cc}
            lead.metadata_json = meta
            await db.commit()  # saved now, so no lock is held while the email is sent
        bcc: list[str] = []
        if body.bcc:
            contact = (lead.email or subscriber_id.removeprefix("email:")).lower()
            mailbox = str(project.email_address or "").lower()
            typed = [c.strip().lower() for c in body.bcc if c.strip()]
            bcc = clean_cc(typed, {contact, mailbox})
            bad = [c for c in typed if c not in bcc and c not in {contact, mailbox}]
            if bad:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Not a valid email address: {bad[0][:80]}",
                )
        signer = (await _agent_profile_from_user(db, user))["name"]
        try:
            mid = await send_email_reply(
                db,
                project,
                lead,
                sent_text,
                automated=False,
                attachment=attachment,
                sender_name=None if signer == "Team" else signer,
                bcc=bcc,
            )
        except MailboxError as exc:
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    elif lead.channel == "whatsapp":
        from app.services import whatsapp as wa

        wa_text = sent_text
        if attachment is not None:
            # Files go as a link for now (sending media comes later).
            label = body.attachment_name or "Attachment"
            link = f"{label}: {body.attachment_url}"
            wa_text = f"{sent_text}\n{link}" if sent_text else link
        try:
            mid = await wa.send_text(db, project, lead, wa_text, now_ms)
        except wa.WhatsAppError as exc:
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    elif lead.channel == "telegram":
        from app.services import telegram as tg

        tg_text = sent_text
        if attachment is not None:
            label = body.attachment_name or "Attachment"
            link = f"{label}: {body.attachment_url}"
            tg_text = f"{sent_text}\n{link}" if sent_text else link
        try:
            mid = await tg.send_text(project, lead, tg_text)
        except tg.TelegramError as exc:
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    # Website chats need no send call: the visitor's widget receives the inbox event below.

    db.add(
        Message(
            project_id=project.id,
            subscriber_id=subscriber_id,
            role="agent",
            text=text,
            mid=mid,
            attachments=[a for a in (attachment, article_card) if a],
            author=str(user.get("sub") or "")[:64] or None,
            created_at_ms=now_ms,
        )
    )
    # Like Intercom: replying to a chat nobody owns makes it yours (an owned chat stays put).
    sender = str(user.get("sub") or "")[:64]
    await lock_lead(db, lead)
    auto_assigned = bool(sender) and not (lead.metadata_json or {}).get("assigned_to")
    if auto_assigned:
        lead.metadata_json = {**(lead.metadata_json or {}), "assigned_to": sender}
    # Pause the bot for 24h so a human conversation stays uninterrupted.
    lead.bot_paused_at = now_ms
    lead.needs_human = False
    # Replying to a snoozed or closed conversation brings it back, as in Intercom.
    reopened = reopen_on_message(lead, now_ms)
    await on_agent_reply(db, project.id, subscriber_id, now_ms)
    await db.commit()

    agent_profile = await _agent_profile_from_user(db, user)
    if auto_assigned:
        # The visitor's header switches to this teammate before their message arrives.
        await publish_inbox_event(
            project.id,
            subscriber_id,
            "lead.updated",
            {
                "stage": lead.stage,
                "assigned_to": sender,
                "assigned_agent": await _agent_profile_by_username(db, sender),
            },
        )
    await publish_inbox_event(
        project.id,
        subscriber_id,
        "message.created",
        {
            "role": "agent",
            "text": text,
            "mid": mid,
            "created_at_ms": now_ms,
            "agent": agent_profile,
            # The visitor's widget shows the attachment live (it reads "sources").
            "sources": [a for a in (attachment, article_card) if a],
        },
    )
    if reopened:
        await publish_status(lead)
    # If the visitor doesn't read it within a few minutes, they get it by email.
    pool = getattr(request.app.state, "arq", None)
    if pool is not None and lead.channel == "web" and lead.email and email_configured():
        await pool.enqueue_job(
            "email_missed_replies_job",
            project.id,
            subscriber_id,
            _defer_by=get_settings().REPLY_EMAIL_DELAY_SECONDS,
        )
    return {"status": "sent", "mid": mid}


async def _article_card(db: AsyncSession, project: Project, article_id: int) -> dict[str, Any]:
    from app.api.routes.widget_help import help_url
    from app.services import help_center as hc

    a = await db.scalar(
        select(HelpArticle).where(
            HelpArticle.id == article_id,
            HelpArticle.project_id == project.id,
            HelpArticle.internal.is_(False),
            HelpArticle.published_body_html.is_not(None),
        )
    )
    if a is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="That article isn't published"
        )
    return {
        "type": "article",
        "id": a.id,
        "title": a.published_title or "",
        "description": a.published_description or "",
        "url": hc.article_url(project, a) if help_url(project) else "",
    }


@router.get("/api/inbox/help-articles")
async def list_help_articles(
    q: str = "",
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    _user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    """Published articles a teammate can send in a reply (best matches first when searching)."""
    from app.services import help_site as site

    articles = await site.published_articles(db, project.id, signed_in=True)
    if q.strip():
        articles = [h.article for h in site.search(articles, q[:200], limit=20)]
    return [
        {
            "id": a.id,
            "title": a.published_title,
            "description": a.published_description or "",
            "signed_in": a.signed_in_only,
        }
        for a in articles[:50]
    ]


class BulkThreadRequest(BaseModel):
    subscriber_ids: list[str] = Field(min_length=1, max_length=100)
    action: Literal["close", "open", "assign", "unassign", "team"]
    assigned_to: str | None = Field(default=None, max_length=64)
    team_id: int | None = None  # for "team": the team to send the chats to (None: no team)


async def _notify_assigned(
    db: AsyncSession, project: Project, lead: Lead, assignee: str, user: dict[str, Any]
) -> None:
    """Bell entry for the teammate a chat was just given to (not when you take it yourself)."""
    if assignee == user.get("sub"):
        return
    actor = (await _agent_profile_from_user(db, user))["name"]
    await add_notifications(
        db,
        project.id,
        [assignee],
        "chat",
        lead.subscriber_id,
        f"{actor} assigned you a chat",
        contact_name(lead),
    )


async def _notify_team(
    db: AsyncSession, project: Project, lead: Lead, team: InboxTeam, user: dict[str, Any]
) -> None:
    """Bell entry for everyone in the team a chat was just sent to (except whoever sent it)."""
    members = [m for m in (team.members or []) if m != user.get("sub")]
    if not members:
        return
    actor = (await _agent_profile_from_user(db, user))["name"]
    await add_notifications(
        db,
        project.id,
        members,
        "chat",
        lead.subscriber_id,
        f"{actor} sent a chat to {team.name}",
        contact_name(lead),
    )


def _append_assign_event(
    meta: dict[str, Any],
    assignee_name: str | None,
    actor_name: str,
    actor_username: str,
    at_ms: int,
) -> None:
    notes = list(meta.get("notes") or [])
    notes.insert(
        0,
        {
            "id": uuid.uuid4().hex[:12],
            "kind": "system",
            "author": actor_name,
            "author_username": actor_username,
            "text": f"Assigned to {assignee_name}" if assignee_name else "Unassigned",
            "created_at_ms": at_ms,
        },
    )
    meta["notes"] = notes[:100]


@router.post("/api/inbox/threads/bulk")
async def bulk_update_threads(
    body: BulkThreadRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, int]:
    """Bulk close, reopen, assign, unassign, or send selected conversations to a team."""
    now_ms = int(time.time() * 1000)
    assignee: str | None = None
    team: InboxTeam | None = None
    if body.action == "team" and body.team_id is not None:
        team = next(
            (t for t in await project_teams(db, project.id) if t.id == body.team_id), None
        )
        if team is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="That team no longer exists"
            )
    assigned_agent: dict[str, Any] | None = None
    moved_tickets: list[Ticket] = []
    if body.action == "assign":
        assignee = (body.assigned_to or "").strip() or None
        if not assignee:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Assignee is required"
            )
        if assignee != get_settings().ADMIN_USERNAME:
            member_id = await db.scalar(
                select(TeamUser.id)
                .join(ProjectMember, ProjectMember.user_id == TeamUser.id)
                .where(
                    TeamUser.username == assignee,
                    TeamUser.is_active.is_(True),
                    ProjectMember.project_id == project.id,
                )
            )
            if member_id is None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Unknown or unassigned teammate",
                )
        assigned_agent = await _agent_profile_by_username(db, assignee)

    leads = list(
        (
            await db.scalars(
                select(Lead).where(
                    Lead.project_id == project.id,
                    Lead.subscriber_id.in_(body.subscriber_ids),
                    *visible_clause(project),
                )
            )
        ).all()
    )
    status_events: list[Lead] = []
    assign_events: list[str] = []
    team_events: list[str] = []
    for lead in leads:
        if body.action == "close":
            await lock_lead(db, lead)  # don't put back an older copy of its details
            apply_status(lead, "closed", now_ms)
            status_events.append(lead)
        elif body.action == "open":
            await lock_lead(db, lead)
            apply_status(lead, "open", now_ms)
            status_events.append(lead)
        elif body.action in ("assign", "unassign"):
            await lock_lead(db, lead)
            meta = dict(lead.metadata_json or {})
            previous = meta.get("assigned_to")
            next_assignee = assignee if body.action == "assign" else None
            meta["assigned_to"] = next_assignee
            if previous != next_assignee:
                actor = (await _agent_profile_from_user(db, user))["name"]
                target_name = assigned_agent["name"] if assigned_agent and next_assignee else None
                _append_assign_event(meta, target_name, actor, str(user.get("sub") or ""), now_ms)
            lead.metadata_json = meta
            assign_events.append(lead.subscriber_id)
            if assignee and body.action == "assign" and previous != assignee:
                await _notify_assigned(db, project, lead, assignee, user)
        elif body.action == "team":
            await lock_lead(db, lead)
            meta = dict(lead.metadata_json or {})
            if team is None:
                meta.pop("team_id", None)
            else:
                if meta.get("team_id") != team.id:
                    await _notify_team(db, project, lead, team, user)
                meta["team_id"] = team.id
            lead.metadata_json = meta
            team_events.append(lead.subscriber_id)
            moved = await ticket_svc.follow_chat_team(
                db, project.id, lead.subscriber_id, team.id if team else None,
                f"agent:{user.get('sub', 'team')}", now_ms,
            )
            if moved is not None:
                moved_tickets.append(moved)

    await db.commit()
    for moved in moved_tickets:
        await ticket_svc.publish(moved)
    for lead in status_events:
        await publish_status(lead)
    for sid in assign_events:
        await publish_inbox_event(
            project.id,
            sid,
            "lead.updated",
            {"assigned_to": assignee, "assigned_agent": assigned_agent},
        )
    for sid in team_events:
        await publish_inbox_event(
            project.id, sid, "lead.updated", {"team_id": team.id if team else None}
        )
    return {"updated": len(leads)}


@router.post("/api/inbox/threads/{subscriber_id}/status")
async def set_conversation_status(
    subscriber_id: str,
    body: StatusRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, Any]:
    """Open, snooze (until a time) or close a conversation; the visitor's widget updates live."""
    if body.status not in STATUSES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown status")
    now_ms = int(time.time() * 1000)
    if body.status == SNOOZED and not (
        body.snoozed_until and now_ms < body.snoozed_until <= now_ms + MAX_SNOOZE_MS
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Choose a snooze time in the future (up to 90 days).",
        )
    lead = await _get_lead(db, project, subscriber_id)
    # Lock: an assignment or note saved at the same moment must not be erased by this write.
    await lock_lead(db, lead)
    apply_status(lead, body.status, now_ms, body.snoozed_until)
    await db.commit()
    await publish_status(lead)
    return {"conversation_status": lead.conversation_status, "snoozed_until": lead.snoozed_until}


@router.post("/api/inbox/threads/{subscriber_id}/toggle-pause")
async def toggle_pause(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, str]:
    """Pause or resume automated flows on a lead thread."""
    lead = await _get_lead(db, project, subscriber_id)
    if lead.status == BLOCKED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Unblock this contact first"
        )
    lead.status = "paused" if lead.status == "active" else "active"
    await db.commit()
    return {"status": lead.status}


@router.post("/api/inbox/threads/{subscriber_id}/resume-bot")
async def resume_bot(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, str]:
    """End the 24-hour bot pause that a teammate's reply started."""
    lead = await _get_lead(db, project, subscriber_id)
    await lock_lead(db, lead)
    lead.bot_paused_at = None
    lead.needs_human = False
    # Whose chat it was: the website visitor sees the bot again, also after a refresh, until a
    # person writes or the chat goes to someone else (see the widget's session).
    meta = dict(lead.metadata_json or {})
    meta["bot_took_over_from"] = meta.get("assigned_to") or ""
    lead.metadata_json = meta
    await db.commit()
    await publish_inbox_event(project.id, subscriber_id, "bot.resumed", {})
    return {"status": "resumed"}


@router.post("/api/inbox/threads/{subscriber_id}/block")
async def block_contact(
    subscriber_id: str,
    body: BlockRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, str]:
    """Block (spam): no bot or flow replies, hidden from Open. Unblocking makes them active."""
    lead = await _get_lead(db, project, subscriber_id)
    lead.status = BLOCKED if body.blocked else "active"
    if body.blocked:
        lead.needs_human = False
    await db.commit()
    await publish_status(lead)
    return {"status": lead.status}


@router.delete(
    "/api/inbox/threads/{subscriber_id}", status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(audited("Deleted a chat"))],
)
async def delete_thread(
    subscriber_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> Response:
    """Permanently delete a conversation (contact, messages, tags) and its files. Admins and
    the project's manager only: it can't be undone."""
    if not viewer_manages(project):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only an admin or this project's manager can delete a conversation. "
            "Close or block it instead.",
        )
    await _get_lead(db, project, subscriber_id)
    await db.execute(
        delete(Notification).where(
            Notification.project_id == project.id, Notification.subscriber_id == subscriber_id
        )
    )
    tell_after_commit(db, "bell.read")
    media = await delete_conversation(db, project.id, subscriber_id)
    await schedule_media_cleanup(getattr(request.app.state, "arq", None), media)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/api/inbox/threads/{subscriber_id}/tags")
async def add_tag(
    subscriber_id: str,
    body: TagRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, str]:
    """Assign a tag to a contact."""
    await _get_lead(db, project, subscriber_id)
    tag = body.tag.strip()
    existing = await db.scalar(
        select(LeadTag).where(
            LeadTag.project_id == project.id,
            LeadTag.subscriber_id == subscriber_id,
            LeadTag.tag == tag,
        )
    )
    if existing is None and tag:
        db.add(LeadTag(project_id=project.id, subscriber_id=subscriber_id, tag=tag))
        await db.commit()
    return {"status": "ok"}


@router.delete("/api/inbox/threads/{subscriber_id}/tags/{tag}")
async def remove_tag(
    subscriber_id: str,
    tag: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, str]:
    """Remove a tag from a contact."""
    await _get_lead(db, project, subscriber_id)
    await db.execute(
        delete(LeadTag).where(
            LeadTag.project_id == project.id,
            LeadTag.subscriber_id == subscriber_id,
            LeadTag.tag == tag,
        )
    )
    await db.commit()
    return {"status": "ok"}


@router.patch("/api/inbox/threads/{subscriber_id}")
async def update_lead_details(
    subscriber_id: str,
    body: UpdateLeadRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Update editable contact details (name, email, phone), stage, and teammate assignment."""
    lead = await _get_lead(db, project, subscriber_id)
    if body.first_name is not None:
        lead.first_name = body.first_name.strip() or None
    if body.email is not None:
        lead.email = body.email.strip() or None
    if body.stage is not None and body.stage.strip():
        lead.stage = body.stage.strip()[:64]
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    meta_changed = False
    if body.phone is not None:
        cleaned = body.phone.strip()
        if cleaned:
            meta["phone"] = cleaned
        else:
            meta.pop("phone", None)
        meta_changed = True
    if "assigned_to" in body.model_fields_set:
        assignee = (body.assigned_to or "").strip()
        previous = meta.get("assigned_to")
        if not assignee:
            meta.pop("assigned_to", None)
            if previous:
                actor = (await _agent_profile_from_user(db, user))["name"]
                _append_assign_event(
                    meta, None, actor, str(user.get("sub") or ""), int(time.time() * 1000)
                )
        else:
            if assignee != get_settings().ADMIN_USERNAME:
                member_id = await db.scalar(
                    select(TeamUser.id)
                    .join(ProjectMember, ProjectMember.user_id == TeamUser.id)
                    .where(
                        TeamUser.username == assignee,
                        TeamUser.is_active.is_(True),
                        ProjectMember.project_id == project.id,
                    )
                )
                if member_id is None:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Unknown or unassigned teammate",
                    )
            if previous != assignee:
                await _notify_assigned(db, project, lead, assignee, user)
                actor = (await _agent_profile_from_user(db, user))["name"]
                target_name = (await _agent_profile_by_username(db, assignee))["name"]
                _append_assign_event(
                    meta, target_name, actor, str(user.get("sub") or ""), int(time.time() * 1000)
                )
            meta["assigned_to"] = assignee
        meta_changed = True
    if "team_id" in body.model_fields_set:
        if body.team_id is None:
            meta.pop("team_id", None)
        else:
            team = next(
                (t for t in await project_teams(db, project.id) if t.id == body.team_id), None
            )
            if team is None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST, detail="That team no longer exists"
                )
            if meta.get("team_id") != team.id:
                await _notify_team(db, project, lead, team, user)
            meta["team_id"] = team.id
        meta_changed = True
    if body.priority is not None:
        if body.priority:
            meta["priority"] = True
        else:
            meta.pop("priority", None)
        meta_changed = True
    moved = None
    if meta_changed:
        lead.metadata_json = meta
        if "team_id" in body.model_fields_set:
            moved = await ticket_svc.follow_chat_team(
                db, project.id, subscriber_id, meta.get("team_id"),
                f"agent:{user.get('sub', 'team')}", int(time.time() * 1000),
            )
    await db.commit()
    if moved is not None:
        await ticket_svc.publish(moved)
    assigned_to = (lead.metadata_json or {}).get("assigned_to")
    assigned_agent = await _agent_profile_by_username(db, assigned_to)
    await publish_inbox_event(
        project.id,
        subscriber_id,
        "lead.updated",
        {
            "stage": lead.stage,
            "assigned_to": assigned_to,
            "assigned_agent": assigned_agent,
            "team_id": (lead.metadata_json or {}).get("team_id"),
            "priority": bool((lead.metadata_json or {}).get("priority")),
        },
    )
    return {
        "status": "ok",
        "priority": bool((lead.metadata_json or {}).get("priority")),
        "stage": lead.stage,
        "assigned_to": assigned_to,
        "team_id": (lead.metadata_json or {}).get("team_id"),
    }


@router.post("/api/inbox/threads/{subscriber_id}/notes")
async def add_note(
    subscriber_id: str,
    body: NoteRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Add a private internal note to a conversation."""
    lead = await _get_lead(db, project, subscriber_id)
    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Note cannot be empty")
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    notes = list(meta.get("notes") or [])
    author = (await _agent_profile_from_user(db, user))["name"]
    mentions = await _mentioned_usernames(db, project, text, exclude=str(user.get("sub") or ""))
    note = {
        "id": uuid.uuid4().hex[:12],
        "author": author,
        "author_username": str(user.get("sub") or ""),
        "text": text,
        "mentions": mentions,
        "created_at_ms": int(time.time() * 1000),
    }
    notes.insert(0, note)
    meta["notes"] = notes[:100]
    if mentions:
        meta["unread_mentions"] = sorted({*(meta.get("unread_mentions") or []), *mentions})
        await add_notifications(
            db,
            project.id,
            mentions,
            "mention",
            subscriber_id,
            f"{author} mentioned you · {contact_name(lead)}",
            text,
        )
    lead.metadata_json = meta
    await db.commit()
    if mentions:
        await publish_inbox_event(
            project.id,
            subscriber_id,
            "note.mention",
            {"note_id": note["id"], "author": author, "text": text, "mentions": mentions},
        )
        task = asyncio.create_task(
            send_mention_push(project.id, subscriber_id, mentions, author, text)
        )
        task.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)
    return note


_MENTION_RE = re.compile(r"(?<![\w@])@([A-Za-z0-9_.\-]+)")


async def _mentioned_usernames(
    db: AsyncSession, project: Project, text: str, exclude: str
) -> list[str]:
    """Usernames @mentioned in the text who can see this project's Inbox (not the author)."""
    wanted = {m.rstrip(".-").lower() for m in _MENTION_RE.findall(text)}
    if not wanted:
        return []
    eligible = await project_usernames(db, project.id)
    found: list[str] = []
    for uname in eligible:
        if uname.lower() in wanted and uname.lower() != exclude.lower() and uname not in found:
            found.append(uname)
    return found


@router.patch("/api/inbox/threads/{subscriber_id}/notes/{note_id}")
async def edit_note(
    subscriber_id: str,
    note_id: str,
    body: NoteRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Fix a note's text. Only its writer can (like Intercom); it's marked as edited, and
    anyone newly @mentioned is told."""
    lead = await _get_lead(db, project, subscriber_id)
    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Note cannot be empty")
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    notes = [dict(n) for n in (meta.get("notes") or [])]
    target = next((n for n in notes if n.get("id") == note_id), None)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found")
    me = str(user.get("sub") or "")
    if not me or target.get("author_username") != me:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the person who wrote this note can edit it.",
        )
    if text == target.get("text"):
        return target
    mentions = await _mentioned_usernames(db, project, text, exclude=me)
    new_mentions = [u for u in mentions if u not in (target.get("mentions") or [])]
    target["text"] = text
    target["mentions"] = mentions
    target["edited_at_ms"] = int(time.time() * 1000)
    meta["notes"] = notes
    author = str(target.get("author") or me)
    if new_mentions:
        meta["unread_mentions"] = sorted({*(meta.get("unread_mentions") or []), *new_mentions})
        await add_notifications(
            db, project.id, new_mentions, "mention", subscriber_id,
            f"{author} mentioned you · {contact_name(lead)}", text,
        )
    lead.metadata_json = meta
    await db.commit()
    await publish_inbox_event(project.id, subscriber_id, "note.updated", {"note_id": note_id})
    if new_mentions:
        await publish_inbox_event(
            project.id, subscriber_id, "note.mention",
            {"note_id": note_id, "author": author, "text": text, "mentions": new_mentions},
        )
        task = asyncio.create_task(
            send_mention_push(project.id, subscriber_id, new_mentions, author, text)
        )
        task.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)
    return target


@router.delete("/api/inbox/threads/{subscriber_id}/notes/{note_id}")
async def delete_note(
    subscriber_id: str,
    note_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    """Delete a private internal note: its author or an admin. (Notes from before authors
    were recorded can be deleted by an admin only.)"""
    lead = await _get_lead(db, project, subscriber_id)
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    target = next((n for n in (meta.get("notes") or []) if n.get("id") == note_id), None)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found")
    mine = target.get("author_username") == str(user.get("sub") or "")
    if not mine and not viewer_manages(project):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the person who wrote this note (or an admin) can delete it.",
        )
    notes = [n for n in (meta.get("notes") or []) if n.get("id") != note_id]
    meta["notes"] = notes
    lead.metadata_json = meta
    await db.commit()
    return {"status": "ok"}


SUMMARIES_PER_MINUTE = 10


@router.post("/api/inbox/threads/{subscriber_id}/summary")
async def summarize_thread(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """AI summary of this chat for a teammate taking it over (nothing is stored or sent)."""
    lead = await _get_lead(db, project, subscriber_id)
    r = get_redis()
    key = f"instaflow:summary:{user['sub']}:{int(time.time() // 60)}"
    count = int(await r.incr(key))
    if count == 1:
        await r.expire(key, 60)
    if count > SUMMARIES_PER_MINUTE:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many summaries. Try again in a minute.",
        )
    return await summarize_chat(db, lead)


async def _ai_rate_limit(user: dict[str, Any], what: str, per_minute: int) -> None:
    r = get_redis()
    key = f"instaflow:{what}:{user['sub']}:{int(time.time() // 60)}"
    count = int(await r.incr(key))
    if count == 1:
        await r.expire(key, 60)
    if count > per_minute:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many AI requests. Try again in a minute.",
        )


class RewriteRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    style: Literal["friendly", "shorter", "formal", "fix"]


@router.post("/api/inbox/rewrite")
async def rewrite_draft(
    body: RewriteRequest,
    _project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Rewrite the agent's draft reply in another tone (nothing is stored or sent)."""
    await _ai_rate_limit(user, "rewrite", 20)
    return await rewrite_reply(body.text, body.style)


@router.post("/api/inbox/threads/{subscriber_id}/mentions/seen")
async def mark_mentions_seen(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    """The teammate opened this chat: clear their yellow dot and its bell entries."""
    lead = await _get_lead(db, project, subscriber_id)
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    pending = [u for u in (meta.get("unread_mentions") or []) if u != user["sub"]]
    if pending != (meta.get("unread_mentions") or []):
        meta["unread_mentions"] = pending
        lead.metadata_json = meta
    seen = await db.execute(
        update(Notification)
        .where(
            Notification.username == str(user["sub"]),
            Notification.project_id == project.id,
            Notification.subscriber_id == subscriber_id,
            Notification.is_read.is_(False),
        )
        .values(is_read=True)
    )
    if seen.rowcount:
        tell_after_commit(db, "bell.read", [str(user["sub"])])
    await db.commit()
    return {"status": "ok"}


class UnreadRequest(BaseModel):
    unread: bool


@router.post("/api/inbox/threads/{subscriber_id}/unread")
async def set_unread(
    subscriber_id: str,
    body: UnreadRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, int]:
    """Mark a chat read or unread for this teammate only; the visitor isn't told anything."""
    await _get_lead(db, project, subscriber_id)
    username = str(user.get("sub") or "")
    await _mark_read(db, project.id, subscriber_id, username, int(time.time() * 1000))
    if body.unread:
        # Back to just before the customer's last message, so that one counts as new.
        last = await db.scalar(
            select(func.max(Message.created_at_ms)).where(
                Message.project_id == project.id,
                Message.subscriber_id == subscriber_id,
                Message.role == "lead",
            )
        )
        await db.flush()
        row = await db.get(InboxRead, (project.id, subscriber_id, username))
        if row is not None and last:
            row.read_at_ms = last - 1
    await db.commit()
    counts = await _unread_counts(db, project.id, [subscriber_id], username)
    return {"unread_count": min(counts.get(subscriber_id, 0), 99)}


@router.post("/api/inbox/threads/{subscriber_id}/seen")
async def mark_agent_seen(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Record that a teammate has read the visitor's latest messages."""
    lead = await _get_lead(db, project, subscriber_id)
    now_ms = int(time.time() * 1000)
    await _mark_read(db, project.id, subscriber_id, str(user.get("sub") or ""), now_ms)
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    meta["agent_seen_at_ms"] = now_ms
    lead.metadata_json = meta
    await db.commit()
    await publish_inbox_event(project.id, subscriber_id, "agent.seen", {"at_ms": now_ms})
    return {"at_ms": now_ms}


class ViewingRequest(BaseModel):
    """Teammate presence heartbeat for collision detection in a thread."""

    viewing: bool = True


def _teammate_label(profile_name: str, username: str) -> str:
    if profile_name and profile_name != "Team":
        return profile_name
    if username.lower() == "admin":
        return "Admin"
    return username or "Team"


@router.post("/api/inbox/threads/{subscriber_id}/viewing")
async def notify_agent_viewing(
    subscriber_id: str,
    body: ViewingRequest | None = None,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    """Broadcast that a teammate is currently viewing (or left) a thread."""
    await _get_lead(db, project, subscriber_id)  # a real chat this teammate may see
    profile = await _agent_profile_from_user(db, user)
    username = str(user["sub"])
    viewing = True if body is None else body.viewing
    await publish_inbox_event(
        project.id,
        subscriber_id,
        "agent.viewing",
        {
            "username": username,
            "name": _teammate_label(profile["name"], username),
            "avatar_url": profile["avatar_url"],
            "viewing": viewing,
        },
    )
    return {"status": "ok"}


@router.post("/api/inbox/threads/{subscriber_id}/typing")
async def notify_agent_typing(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    """Broadcast a live human typing indicator to the visitor's widget."""
    await _get_lead(db, project, subscriber_id)  # a real chat this teammate may see
    profile = await _agent_profile_from_user(db, user)
    username = str(user["sub"])
    typing_name = "Someone from the team" if profile["name"] == "Team" else profile["name"]
    await publish_inbox_event(
        project.id,
        subscriber_id,
        "agent.typing",
        {
            "username": username,
            "name": typing_name,
            "team_name": _teammate_label(profile["name"], username),
            "avatar_url": profile["avatar_url"],
        },
    )
    return {"status": "ok"}


async def _agent_may_see(project_id: int, username: str, event: dict[str, Any]) -> bool:
    """Live updates for a team-only teammate skip chats outside their teams."""
    sid = event.get("subscriber_id")
    async with AsyncSessionLocal() as db:
        scope = await scope_for(db, project_id, username)
        if scope is None:
            return True
        if not isinstance(sid, str):
            return False
        lead = await db.scalar(
            select(Lead).where(Lead.project_id == project_id, Lead.subscriber_id == sid)
        )
        return scope.allows(lead)


async def _ws_access(session: str, pid: int) -> int | None:
    """None if this session may stream project `pid`'s Inbox, else a close code. The same
    checks as every request: signature, password not changed, account active, project access."""
    async with AsyncSessionLocal() as db:
        try:
            payload = await get_current_user(instaflow_session=session, db=db)
        except HTTPException:
            return 4401
        if await db.scalar(select(Project.id).where(Project.id == pid)) is None:
            return 4404
        if payload.get("role") != "admin":
            member = await db.scalar(
                select(ProjectMember.project_id).where(
                    ProjectMember.user_id == payload.get("uid"), ProjectMember.project_id == pid
                )
            )
            if member is None:
                return 4403
    return None


@router.websocket("/ws/inbox")
async def inbox_websocket(websocket: WebSocket) -> None:
    """Real-time stream of one project's inbox events, for logged-in admins or assigned agents."""
    if not same_site(websocket.headers.get("origin"), websocket.headers.get("host")):
        await websocket.close(code=4403)  # another website trying to use this browser's sign-in
        return
    session = websocket.cookies.get(SESSION_COOKIE_NAME)
    project_id = websocket.query_params.get("project_id", "")
    if not session or not project_id.isdigit():
        await websocket.close(code=4401)
        return
    pid = int(project_id)
    code = await _ws_access(session, pid)
    if code:
        await websocket.close(code=code)
        return
    payload = verify_session_token(session) or {}

    await websocket.accept()

    agent_name = str(payload.get("sub") or "") if payload.get("role") == "agent" else None

    async def forward(event: dict[str, Any]) -> None:
        if agent_name and not await _agent_may_see(pid, agent_name, event):
            return
        await websocket.send_text(json.dumps(event))

    # While a teammate has the Inbox open, website visitors see the team as online.
    # "username|random": the widget can show who is online, one entry per open tab.
    connection_id = f"{str(payload.get('sub') or '')[:64]}|{uuid.uuid4().hex}"

    # The dashboard's background notification listener passes presence=0: only an open
    # Inbox makes the team "online" for website visitors. The team sees both as online.
    counts_as_online = websocket.query_params.get("presence") != "0"

    async def heartbeat() -> None:
        while True:
            await mark_app_open(connection_id)
            if counts_as_online:
                await mark_online(pid, connection_id)
            await asyncio.sleep(30)

    async def recheck() -> None:
        # A password change, a disabled account or a removed project ends the stream.
        while True:
            await asyncio.sleep(60)
            gone = await _ws_access(session, pid)
            if gone:
                with contextlib.suppress(Exception):
                    await websocket.close(code=gone)
                return

    beat = asyncio.create_task(heartbeat())
    check = asyncio.create_task(recheck())
    try:
        await relay_channel(websocket, inbox_project_channel(pid), forward)
    finally:
        check.cancel()
        beat.cancel()
        with contextlib.suppress(Exception):
            await mark_app_closed(connection_id)
            if counts_as_online:
                await mark_offline(pid, connection_id)
