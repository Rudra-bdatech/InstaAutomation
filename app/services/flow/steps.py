"""What each automation step does, apart from sending messages: tags, assigning, tickets,
notes, bells, contact details, handing over to a person, and the yes/no checks."""

import re
import uuid
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import publish_inbox_event
from app.models.flow import Flow, FlowSend, FlowStart
from app.models.inbox_team import InboxTeam
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services import custom_fields as cf
from app.services.conversations import lock_lead

# Steps that do one thing and go straight on to the next step.
SIMPLE_STEPS = frozenset({"action", "assign", "ticket", "note", "notify", "contact", "handoff"})
BOT_PAUSE_MS = 24 * 60 * 60 * 1000

# Names we made up for people who never gave one: greet them with "there" instead.
_PLACEHOLDER_NAME = re.compile(
    r"^(website visitor\b|whatsapp contact$|telegram contact$|\+\d|@)", re.IGNORECASE
)
_VARIABLE = re.compile(r"\{\{\s*([^{}]{1,60}?)\s*\}\}")


def duration(seconds: int) -> str:
    for size, word in ((86400, "day"), (3600, "hour"), (60, "minute"), (1, "second")):
        if seconds % size == 0:
            n = seconds // size
            return f"{n} {word}{'' if n == 1 else 's'}"
    return f"{seconds} seconds"


def teammate_is_chatting(lead: Lead, now_ms: int) -> bool:
    """A person on the team replied in the last 24 hours: automations stay quiet."""
    return bool(lead.bot_paused_at and now_ms - lead.bot_paused_at < BOT_PAUSE_MS)


def render(text: str, lead: Lead, extra: dict[str, str] | None = None) -> str:
    """Fill in {{first_name}}, {{email}}, {{ticket}}, {{Order ID}}... Unknown names stay."""
    name = lead.first_name or lead.username or ""
    if not name or _PLACEHOLDER_NAME.match(name):
        name = "there"
    values = {
        "first_name": name,
        "name": name,
        "username": f"@{lead.username}" if lead.username else name,
        "email": lead.email or "",
        "phone": str((lead.metadata_json or {}).get("phone") or ""),
        **(extra or {}),
    }
    return _VARIABLE.sub(
        lambda m: values.get(m.group(1).strip().lower(), m.group(0)), text
    )


_SUBJECT_LINE = re.compile(r"^Subject: [^\n]*\n\n(?=\S)")


def _said(text: str | None, lead: Lead) -> str:
    """What they wrote. The inbox shows an email's subject above its text: leave it out."""
    return _SUBJECT_LINE.sub("", text or "") if lead.channel == "email" else text or ""


async def variables(
    db: AsyncSession, project: Project | None, lead: Lead, flow: Flow | None = None
) -> dict[str, str]:
    """The values that need a lookup: the last message, the message that started this
    automation, the ticket number and custom fields."""
    from app.services.tickets import active_ticket, display_id

    last = await db.scalar(
        select(Message.text)
        .where(
            Message.project_id == lead.project_id,
            Message.subscriber_id == lead.subscriber_id,
            Message.role == "lead",
        )
        .order_by(Message.id.desc())
        .limit(1)
    )
    first = None
    if flow is not None:
        started = select(FlowStart.created_at_ms).where(
            FlowStart.flow_id == flow.id, FlowStart.subscriber_id == lead.subscriber_id
        )
        first = await db.scalar(
            select(Message.text)
            .where(
                Message.project_id == lead.project_id,
                Message.subscriber_id == lead.subscriber_id,
                Message.role == "lead",
                Message.created_at_ms <= started.scalar_subquery(),
            )
            .order_by(Message.id.desc())
            .limit(1)
        )
    ticket = await active_ticket(db, lead.project_id, lead.subscriber_id)
    out = {
        "message": _said(last, lead),
        "question": _said(first or last, lead),
        "ticket": f"#{display_id(ticket)}" if ticket else "",
    }
    if project is not None:
        stored = (lead.metadata_json or {}).get("fields") or {}
        for field in cf.definitions(project.custom_fields, "chat"):
            value = stored.get(field["id"])
            out[str(field["label"]).lower()] = "" if value is None else cf.display(field, value)
    return out


async def _publish_tags(db: AsyncSession, lead: Lead) -> None:
    tags = (
        await db.scalars(
            select(LeadTag.tag).where(
                LeadTag.project_id == lead.project_id, LeadTag.subscriber_id == lead.subscriber_id
            )
        )
    ).all()
    await publish_inbox_event(
        lead.project_id, lead.subscriber_id, "lead.updated", {"tags": list(tags)}
    )


async def _tag_or_stage(db: AsyncSession, lead: Lead, data: dict[str, Any]) -> None:
    kind = data.get("action")
    value = str(data.get("value") or "").strip()
    if not value:
        return
    mine = (
        LeadTag.project_id == lead.project_id,
        LeadTag.subscriber_id == lead.subscriber_id,
        LeadTag.tag == value,
    )
    if kind == "add_tag":
        if await db.scalar(select(LeadTag.tag).where(*mine)) is None:
            db.add(
                LeadTag(
                    project_id=lead.project_id, subscriber_id=lead.subscriber_id, tag=value[:128]
                )
            )
    elif kind == "remove_tag":
        await db.execute(delete(LeadTag).where(*mine))
    elif kind == "set_stage":
        lead.stage = value[:64]
    await db.commit()
    if kind == "set_stage":
        await publish_inbox_event(
            lead.project_id, lead.subscriber_id, "lead.updated", {"stage": lead.stage}
        )
    else:
        await _publish_tags(db, lead)


async def _team(db: AsyncSession, project_id: int, team_id: Any) -> InboxTeam | None:
    try:
        wanted = int(team_id or 0)
    except (TypeError, ValueError):
        return None
    if not wanted:
        return None
    return await db.scalar(
        select(InboxTeam).where(InboxTeam.id == wanted, InboxTeam.project_id == project_id)
    )


async def _assign(
    db: AsyncSession, project: Project, lead: Lead, flow: Flow, data: dict[str, Any], now_ms: int
) -> None:
    from app.services.notifications import add_notifications, contact_name, project_usernames
    from app.services.tickets import follow_chat_team
    from app.services.tickets import publish as publish_ticket

    person = str(data.get("assign_to") or "").strip()
    if person and person not in await project_usernames(db, project.id):
        person = ""  # they left the team or lost access
    team = await _team(db, project.id, data.get("team_id"))
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    # Like the simple rules: never take a chat away from a teammate or a team.
    given_person = bool(person) and not meta.get("assigned_to")
    given_team = team if team is not None and not meta.get("team_id") else None
    moved = None
    if given_person:
        meta["assigned_to"] = person
    if given_team is not None:
        meta["team_id"] = given_team.id
    lead.metadata_json = meta
    if given_team is not None:
        moved = await follow_chat_team(
            db, project.id, lead.subscriber_id, given_team.id, "bot", now_ms
        )
    await db.commit()
    if moved is not None:
        await publish_ticket(moved)
    if given_person:
        await add_notifications(
            db, project.id, [person], "chat", lead.subscriber_id,
            f"“{flow.name}” assigned you a chat", contact_name(lead),
        )
    if given_team is not None and given_team.members:
        await add_notifications(
            db, project.id, list(given_team.members), "chat", lead.subscriber_id,
            f"“{flow.name}” sent a chat to {given_team.name}", contact_name(lead),
        )
    await db.commit()
    await publish_inbox_event(
        project.id,
        lead.subscriber_id,
        "lead.updated",
        {"assigned_to": meta.get("assigned_to"), "team_id": meta.get("team_id")},
    )


async def _ticket(
    db: AsyncSession, project: Project, lead: Lead, data: dict[str, Any], text: str, now_ms: int
) -> None:
    from app.services.tickets import TicketExists, create_ticket

    try:
        await create_ticket(
            db,
            project,
            lead,
            subject=text or "Support request",
            category=str(data.get("category") or "other"),
            source="customer",
            actor="bot",
            at_ms=now_ms,
        )
    except TicketExists:
        return  # one active ticket per chat: carry on with that one


async def _note(db: AsyncSession, lead: Lead, flow: Flow, text: str, now_ms: int) -> None:
    if not text:
        return
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    note = {
        "id": uuid.uuid4().hex[:12],
        "author": f"Automation · {flow.name}"[:120],
        "text": text[:2000],
        "created_at_ms": now_ms,
    }
    meta["notes"] = [note, *(meta.get("notes") or [])][:100]
    lead.metadata_json = meta
    await db.commit()
    await publish_inbox_event(lead.project_id, lead.subscriber_id, "lead.updated", {})


async def _notify(
    db: AsyncSession, project: Project, lead: Lead, flow: Flow, data: dict[str, Any], text: str
) -> None:
    from app.services.notifications import add_notifications, contact_name, project_usernames

    target = str(data.get("to") or "everyone")
    if target.startswith("team:"):
        team = await _team(db, project.id, target[5:])
        people = list(team.members or []) if team is not None else []
    elif target.startswith("user:"):
        people = [target[5:]]
    else:
        people = await project_usernames(db, project.id)
    if not people:
        return
    await add_notifications(
        db, project.id, people, "chat", lead.subscriber_id,
        text[:200] or f"“{flow.name}” needs your attention", contact_name(lead),
    )
    await db.commit()


def set_contact(project: Project, lead: Lead, field: str, value: str) -> None:
    """Put one detail on the contact. Raises ValueError when the value doesn't fit."""
    from app.services.tickets import clean_email, clean_phone

    meta = dict(lead.metadata_json or {})
    if field == "first_name" and value:
        lead.first_name = value[:256]
    elif field == "email":
        email = clean_email(value)
        if email is None:
            raise ValueError(f"“{value[:80]}” isn't an email address")
        lead.email = email
    elif field == "phone":
        phone = clean_phone(value)
        if phone is None:
            raise ValueError(f"“{value[:80]}” isn't a phone number")
        meta["phone"] = phone
    elif field.startswith("field:"):
        chat_fields = cf.definitions(project.custom_fields, "chat")
        meta["fields"] = cf.set_values(meta.get("fields"), chat_fields, {field[6:]: value})
    lead.metadata_json = meta


async def save_contact(
    db: AsyncSession, project: Project, lead: Lead, field: str, value: str
) -> None:
    """Save one detail on the contact. Raises ValueError when the value doesn't fit."""
    await lock_lead(db, lead)
    set_contact(project, lead, field, value)
    await db.commit()
    await publish_inbox_event(project.id, lead.subscriber_id, "lead.updated", {})


async def _handoff(db: AsyncSession, lead: Lead, now_ms: int) -> None:
    lead.needs_human = True
    lead.bot_paused_at = now_ms
    await db.commit()
    await publish_inbox_event(
        lead.project_id, lead.subscriber_id, "lead.updated", {"needs_human": True}
    )


async def run_step(
    db: AsyncSession, project: Project, lead: Lead, flow: Flow, node: dict[str, Any], now_ms: int
) -> str | None:
    """Do one simple step. A step that can't be done is logged and the automation goes on.
    Returns what went wrong, if anything."""
    kind = node.get("type")
    data: dict[str, Any] = node.get("data") or {}
    if kind == "action":
        await _tag_or_stage(db, lead, data)
        return None
    text = ""
    if kind in ("ticket", "note", "notify", "contact"):
        raw = str(data.get({"ticket": "subject", "contact": "value"}.get(kind, "text")) or "")
        text = render(raw, lead, await variables(db, project, lead, flow)).strip()
    if kind == "assign":
        await _assign(db, project, lead, flow, data, now_ms)
    elif kind == "ticket":
        await _ticket(db, project, lead, data, text, now_ms)
    elif kind == "note":
        await _note(db, lead, flow, text, now_ms)
    elif kind == "notify":
        await _notify(db, project, lead, flow, data, text)
    elif kind == "handoff":
        await _handoff(db, lead, now_ms)
    elif kind == "contact":
        try:
            await save_contact(db, project, lead, str(data.get("field") or ""), text)
        except (ValueError, cf.FieldError) as exc:
            db.add(
                ErrorLog(
                    project_id=project.id,
                    kind="flow_step",
                    ref=f"{flow.id}:{node.get('id')}"[:128],
                    detail=str(exc)[:500],
                    created_at_ms=now_ms,
                )
            )
            await db.commit()
            return str(exc)
    return None


async def _replied_since(db: AsyncSession, lead: Lead, flow: Flow) -> bool:
    """Did they write after this automation's last message (or since it started)?"""
    since = await db.scalar(
        select(FlowSend.created_at_ms)
        .where(FlowSend.flow_id == flow.id, FlowSend.subscriber_id == lead.subscriber_id)
        .order_by(FlowSend.created_at_ms.desc())
        .limit(1)
    )
    if since is None:
        since = await db.scalar(
            select(FlowStart.created_at_ms).where(
                FlowStart.flow_id == flow.id, FlowStart.subscriber_id == lead.subscriber_id
            )
        )
    return (lead.last_inbound_at or 0) > (since or 0)


async def check(
    db: AsyncSession, project: Project, lead: Lead, flow: Flow, data: dict[str, Any], now_ms: int
) -> bool:
    """The answer to a "Check" step for a real chat: looks up what the check needs."""
    kind = str(data.get("check") or "tag")
    tags: set[str] = set()
    said, replied = "", False
    if kind == "tag":
        rows = (
            await db.scalars(
                select(LeadTag.tag).where(
                    LeadTag.project_id == lead.project_id,
                    LeadTag.subscriber_id == lead.subscriber_id,
                )
            )
        ).all()
        tags = set(rows)
    elif kind == "message":
        said = (await variables(db, None, lead))["message"]
    elif kind == "replied":
        replied = await _replied_since(db, lead, flow)
    return decide(project, lead, data, now_ms, tags=tags, said=said, replied=replied)


def decide(
    project: Project,
    lead: Lead,
    data: dict[str, Any],
    now_ms: int,
    *,
    tags: set[str],
    said: str,
    replied: bool,
) -> bool:
    """Yes or no for a "Check" step. Older automations have no `check`: they look at a tag."""
    from app.services.flow.matcher import matches_keyword
    from app.services.tickets import within_working_hours

    kind = str(data.get("check") or "tag")
    meta = lead.metadata_json or {}
    if kind == "tag":
        wanted = str(data.get("tag") or "").strip().lower()
        return bool(wanted) and wanted in {t.lower() for t in tags}
    if kind == "channel":
        return lead.channel in (data.get("channels") or [])
    if kind == "message":
        return matches_keyword(said, str(data.get("words") or ""), plurals=True)
    if kind == "email":
        return bool(lead.email)
    if kind == "phone":
        return bool(meta.get("phone"))
    if kind == "assigned":
        return bool(meta.get("assigned_to") or meta.get("team_id"))
    if kind == "hours":
        return within_working_hours(project, now_ms)
    if kind == "replied":
        return replied
    if kind == "field":
        field_id = str(data.get("field") or "")
        field = next(
            (f for f in cf.definitions(project.custom_fields, "chat") if f["id"] == field_id), None
        )
        value = (meta.get("fields") or {}).get(field_id) if field else None
        if field is None or value is None:
            return False
        wanted = str(data.get("value") or "").strip().lower()
        # Nothing to compare with: "is it filled in?"
        return not wanted or cf.display(field, value).strip().lower() == wanted
    return False
