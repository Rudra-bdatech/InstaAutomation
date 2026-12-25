"""Downloads: contacts and chats as CSV (open in Excel), and one chat's transcript as text."""

import csv
import io
import time
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from sqlalchemy import desc, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_inbox_project, get_project
from app.api.routes.inbox_teams import project_teams
from app.core.database import get_db
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.project import Project
from app.services import custom_fields as cf
from app.services.audit import audited
from app.services.chat_access import lead_visible
from app.services.chat_rounds import period_start_ms
from app.services.tickets import lead_phone

router = APIRouter(prefix="/api/exports", tags=["exports"])

MAX_CONTACTS = 50_000
MAX_REPORT_MESSAGES = 200_000
MAX_TRANSCRIPT_MESSAGES = 5_000
WHO = {"lead": "Customer", "bot": "Bot", "agent": "Team"}
CHANNEL = {"web": "Chatbot", "instagram": "Instagram", "email": "Email", "whatsapp": "WhatsApp", "telegram": "Telegram"}


def _cell(value: Any) -> str:
    """Excel-safe text: a leading = + - @ would otherwise run as a formula."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def _csv(header: list[str], rows: list[list[Any]], filename: str) -> Response:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(header)
    writer.writerows([[_cell(v) for v in row] for row in rows])
    # The BOM makes Excel read names in Hindi, Bengali, emoji etc. correctly.
    return Response(
        content="﻿" + out.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _ts_ms(dt: datetime) -> int:
    aware = dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt
    return int(aware.timestamp() * 1000)


def _local(ms: int | None, tz_offset_min: int) -> str:
    if not ms:
        return ""
    at = datetime.fromtimestamp(ms / 1000, UTC) + timedelta(minutes=tz_offset_min)
    return at.strftime("%Y-%m-%d %H:%M")


def _name(lead: Lead) -> str:
    return lead.first_name or (f"@{lead.username}" if lead.username else "") or "Visitor"


def _slug(project: Project) -> str:
    return _ascii_slug(project.name.lower()) or "project"


def _ascii_slug(text: str) -> str:
    """Letters and digits only: download file names must be plain ASCII."""
    return "".join(c if c.isascii() and c.isalnum() else "-" for c in text).strip("-")


async def _tags(db: AsyncSession, project_id: int) -> dict[str, list[str]]:
    rows = (
        await db.execute(
            select(LeadTag.subscriber_id, LeadTag.tag).where(LeadTag.project_id == project_id)
        )
    ).all()
    tags: dict[str, list[str]] = defaultdict(list)
    for sid, tag in rows:
        tags[sid].append(tag)
    return tags


def _rating(lead: Lead) -> tuple[Any, Any]:
    cr = (lead.metadata_json or {}).get("conversation_rating")
    if isinstance(cr, dict) and isinstance(cr.get("rating"), int):
        return cr["rating"], cr.get("comment") or ""
    return "", ""


@router.get(
    "/contacts.csv",
    dependencies=[Depends(audited("Downloaded contacts"))],
)
async def export_contacts(
    q: str = "",
    channel: Literal["all", "web", "instagram", "email", "whatsapp", "telegram"] = "all",
    tag: str = "",
    tz_offset_min: int = Query(default=330, ge=-720, le=840),
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> Response:
    """Every contact matching the Contacts page's search, channel and tag."""
    stmt = select(Lead).where(Lead.project_id == project.id)
    if q.strip():
        pattern = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                Lead.username.ilike(pattern),
                Lead.first_name.ilike(pattern),
                Lead.email.ilike(pattern),
            )
        )
    if channel == "web":  # anything unknown counts as a website chat, as on the page
        stmt = stmt.where(Lead.channel.not_in(["instagram", "email", "whatsapp", "telegram"]))
    elif channel != "all":
        stmt = stmt.where(Lead.channel == channel)
    if tag:
        stmt = stmt.where(
            Lead.subscriber_id.in_(
                select(LeadTag.subscriber_id).where(
                    LeadTag.project_id == project.id, LeadTag.tag == tag
                )
            )
        )
    leads = (await db.scalars(stmt.order_by(desc(Lead.created_at)).limit(MAX_CONTACTS))).all()
    tags = await _tags(db, project.id)
    rows = [
        [
            lead.first_name or "",
            lead.username or "",
            lead.email or "",
            lead_phone(lead) or "",
            CHANNEL.get(lead.channel, lead.channel),
            ", ".join(sorted(tags.get(lead.subscriber_id, []))),
            "Blocked" if lead.status == "blocked" else lead.conversation_status.title(),
            _local(_ts_ms(lead.created_at), tz_offset_min),
            _local(lead.last_inbound_at, tz_offset_min),
        ]
        for lead in leads
    ]
    header = [
        "Name", "Username", "Email", "Phone", "Channel", "Tags", "Chat status",
        "First seen", "Last message",
    ]
    return _csv(header, rows, f"{_slug(project)}-contacts.csv")


@router.get(
    "/chats.csv",
    dependencies=[Depends(audited("Downloaded chats"))],
)
async def export_chats(
    days: int = Query(default=30, ge=1, le=365),
    tz_offset_min: int = Query(default=330, ge=-720, le=840),
    team: str | None = Query(default=None, pattern=r"^(none|\d{1,9})$"),
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> Response:
    """One row per chat with any message in the last `days` days (for the Reports page)."""
    since_ms = period_start_ms(int(time.time() * 1000), days, tz_offset_min)
    msgs = (
        await db.execute(
            select(Message.subscriber_id, Message.role, Message.created_at_ms)
            .where(Message.project_id == project.id, Message.created_at_ms >= since_ms)
            .order_by(Message.created_at_ms)
            .limit(MAX_REPORT_MESSAGES)
        )
    ).all()
    per_chat: dict[str, dict[str, Any]] = {}
    for sid, role, at in msgs:
        c = per_chat.setdefault(
            sid, {"first": at, "last": at, "total": 0, "customer": 0, "asked": None, "reply": None}
        )
        c["last"] = at
        c["total"] += 1
        if role == "lead":
            c["customer"] += 1
            if c["asked"] is None:
                c["asked"] = at
        elif role == "agent" and c["asked"] is not None and c["reply"] is None:
            c["reply"] = at  # the team's first reply after the customer first wrote
    lead_rows = list(
        (
            await db.scalars(
                select(Lead).where(
                    Lead.project_id == project.id,
                    Lead.subscriber_id.in_(list(per_chat)),
                    Lead.is_test.is_(False),
                )
            )
        ).all()
    ) if per_chat else []
    if team is not None and lead_rows:
        team_ids = {t.id for t in await project_teams(db, project.id)}
        wanted = None if team == "none" else int(team)
        lead_rows = [
            ld
            for ld in lead_rows
            if (
                (ld.metadata_json or {}).get("team_id")
                if (ld.metadata_json or {}).get("team_id") in team_ids
                else None
            )
            == wanted
        ]
    leads = {lead.subscriber_id: lead for lead in lead_rows}
    tags = await _tags(db, project.id)
    chat_fields = cf.definitions(project.custom_fields, "chat")
    rows: list[list[Any]] = []
    for sid, c in sorted(per_chat.items(), key=lambda kv: -kv[1]["last"]):
        lead = leads.get(sid)
        if lead is None:
            continue
        rating, comment = _rating(lead)
        first_reply = (
            round((c["reply"] - c["asked"]) / 60000, 1) if c["reply"] and c["asked"] else ""
        )
        rows.append(
            [
                _name(lead),
                lead.username or "",
                lead.email or "",
                CHANNEL.get(lead.channel, lead.channel),
                "Blocked" if lead.status == "blocked" else lead.conversation_status.title(),
                (lead.metadata_json or {}).get("assigned_to") or "",
                ", ".join(sorted(tags.get(sid, []))),
                _local(c["first"], tz_offset_min),
                _local(c["last"], tz_offset_min),
                first_reply,
                c["total"],
                c["customer"],
                rating,
                comment,
                *[
                    cf.display(f, ((lead.metadata_json or {}).get("fields") or {}).get(f["id"]))
                    for f in chat_fields
                ],
            ]
        )
    header = [
        "Contact", "Username", "Email", "Channel", "Status", "Assigned to", "Tags",
        "First message", "Last message", "First reply (minutes)", "Messages",
        "Customer messages", "Rating (1-5)", "Rating comment",
        *[f["label"] for f in chat_fields],
    ]
    return _csv(header, rows, f"{_slug(project)}-chats-last-{days}-days.csv")


@router.get(
    "/transcript/{subscriber_id}.txt",
    dependencies=[Depends(audited("Downloaded transcript"))],
)
async def export_transcript(
    subscriber_id: str,
    tz_offset_min: int = Query(default=330, ge=-720, le=840),
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> Response:
    """One chat as readable text. Internal notes are left out (they're for the team only)."""
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is None or not lead_visible(project, lead):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found")
    msgs = (
        await db.scalars(
            select(Message)
            .where(Message.project_id == project.id, Message.subscriber_id == subscriber_id)
            .order_by(Message.id)
            .limit(MAX_TRANSCRIPT_MESSAGES)
        )
    ).all()
    customer = _name(lead)
    sign = "+" if tz_offset_min >= 0 else "-"
    tz = f"UTC{sign}{abs(tz_offset_min) // 60:02d}:{abs(tz_offset_min) % 60:02d}"
    lines = [
        f"Chat with {customer} ({CHANNEL.get(lead.channel, lead.channel)}) - {project.name}",
        *([f"Email: {lead.email}"] if lead.email else []),
        f"Exported {_local(int(time.time() * 1000), tz_offset_min)} ({tz})",
        "",
    ]
    for m in msgs:
        who = customer if m.role == "lead" else (m.author or WHO.get(m.role, m.role))
        if m.role == "bot":
            who = "Bot"
        body = m.text or ""
        for a in m.attachments or []:
            if isinstance(a, dict) and a.get("url"):
                body += f"{chr(10) if body else ''}[{a.get('type') or 'file'}] {a['url']}"
        lines.append(f"[{_local(m.created_at_ms, tz_offset_min)}] {who}: {body}")
    safe = _ascii_slug(customer) or "visitor"
    filename = f"chat-{safe}.txt"
    return Response(
        content="\n".join(lines) + "\n",
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
