"""WhatsApp (linked like WhatsApp Web): talk to the WhatsApp service and keep chats in the inbox.

The `whatsapp` container holds the linked phone sessions. It tells us about status changes
and new messages (`/api/internal/whatsapp/event`), and we ask it for QR codes and to send
replies. Only this module calls it.

Safety: this is not WhatsApp's official API, so numbers that look like spam can be banned. We
only ever answer people who wrote first (no new chats can be started from here), cap replies
per day with a slow warm-up for newly linked numbers, and the service types for a moment and
spaces messages out before each send.
"""

from __future__ import annotations

import logging
import time
from datetime import UTC, datetime
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import get_redis, publish_inbox_event
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.services import tickets as ticket_svc
from app.services.conversations import (
    lock_lead,
    mark_receipt,
    publish_status,
    reopen_on_message,
)
from app.services.media import contact_photo

logger = logging.getLogger(__name__)

SUBSCRIBER_PREFIX = "wa:"
DAY_MS = 86_400_000

# Warm-up: a freshly linked number may send WARMUP_START replies a day, WARMUP_STEP more each
# day after, up to DAILY_MAX. Real conversations rarely need more; spam-like bursts get banned.
WARMUP_START = 40
WARMUP_STEP = 20
DAILY_MAX = 250


class WhatsAppError(Exception):
    """The WhatsApp service is unreachable or refused (message is safe to show to the team)."""


# --- Settings stored on the project -------------------------------------------------------------


def wa_settings(project: Project) -> dict[str, Any]:
    return dict(project.whatsapp_settings or {})


def is_linked(project: Project) -> bool:
    return wa_settings(project).get("status") == "linked"


def bot_enabled(project: Project) -> bool:
    s = wa_settings(project)
    return bool(s.get("bot_enabled", True)) and not s.get("paused")


def daily_limit(project: Project, now_ms: int) -> int:
    linked_at = int(wa_settings(project).get("linked_at_ms") or now_ms)
    days = max(0, (now_ms - linked_at) // DAY_MS)
    return min(DAILY_MAX, WARMUP_START + WARMUP_STEP * days)


def _day_key(project_id: int, now_ms: int) -> str:
    day = datetime.fromtimestamp(now_ms / 1000, tz=UTC).strftime("%Y%m%d")
    return f"instaflow:{project_id}:wa:sent:{day}"


async def sent_today(project_id: int, now_ms: int) -> int:
    return int(await get_redis().get(_day_key(project_id, now_ms)) or 0)


async def take_send_slot(project: Project, now_ms: int) -> bool:
    """Count one outgoing message; False once today's limit is reached."""
    key = _day_key(project.id, now_ms)
    count = int(await get_redis().incr(key))
    if count == 1:
        await get_redis().expire(key, 2 * 86_400)
    if count > daily_limit(project, now_ms):
        await get_redis().decr(key)
        return False
    return True


# --- The service --------------------------------------------------------------------------------


def _client() -> httpx.AsyncClient:
    s = get_settings()
    return httpx.AsyncClient(
        base_url=s.WHATSAPP_SERVICE_URL.rstrip("/"),
        headers={"x-whatsapp-secret": s.WHATSAPP_SERVICE_SECRET},
        timeout=30,
    )


def service_configured() -> bool:
    return bool(get_settings().WHATSAPP_SERVICE_SECRET)


async def _call(method: str, path: str, json: dict[str, Any] | None = None) -> dict[str, Any]:
    if not service_configured():
        raise WhatsAppError("WhatsApp isn't set up on this server yet (WHATSAPP_SERVICE_SECRET).")
    try:
        async with _client() as client:
            res = await client.request(method, path, json=json)
    except httpx.HTTPError as exc:
        raise WhatsAppError("The WhatsApp service isn't reachable right now. Try again.") from exc
    if res.status_code != 200:
        raise WhatsAppError(f"The WhatsApp service answered {res.status_code}.")
    data: dict[str, Any] = res.json()
    return data


async def service_status(project_id: int) -> dict[str, Any]:
    return await _call("GET", f"/sessions/{project_id}")


async def service_start(
    project_id: int,
    phone: str = "",
    restart: bool = False,
    mode: str = "qr",
    import_contacts: bool = False,
) -> dict[str, Any]:
    return await _call(
        "POST",
        f"/sessions/{project_id}/start",
        {"phone": phone, "restart": restart, "mode": mode, "import_contacts": import_contacts},
    )


async def service_logout(project_id: int) -> dict[str, Any]:
    return await _call("POST", f"/sessions/{project_id}/logout")


async def send_text(project: Project, lead: Lead, text: str, now_ms: int) -> str | None:
    """Send a reply to this chat. Returns WhatsApp's message id. Raises WhatsAppError."""
    chat = str((lead.metadata_json or {}).get("wa_chat") or "")
    if not chat:
        raise WhatsAppError("This contact has no WhatsApp chat to reply to.")
    if not is_linked(project):
        raise WhatsAppError("WhatsApp is not connected. Connect it in Settings → Channels.")
    if not await take_send_slot(project, now_ms):
        raise WhatsAppError(
            f"Today's WhatsApp limit ({daily_limit(project, now_ms)} messages) is reached. It "
            "protects your number from being flagged as spam. Reply from the phone, or wait "
            "until tomorrow."
        )
    data = await _call(
        "POST", f"/sessions/{project.id}/send", {"chat": chat, "text": text[:4000]}
    )
    if not data.get("ok"):
        await get_redis().decr(_day_key(project.id, now_ms))  # not sent: give the slot back
        raise WhatsAppError(str(data.get("reason") or "WhatsApp didn't send the message."))
    return str(data.get("id") or "") or None


# --- Events from the service ----------------------------------------------------------------


async def apply_status(db: AsyncSession, project: Project, event: dict[str, Any]) -> None:
    s = wa_settings(project)
    status = str(event.get("status") or "off")
    now_ms = int(time.time() * 1000)
    if status == "linked":
        number = str(event.get("self_number") or "")
        if s.get("self_number") != number or not s.get("linked_at_ms"):
            s["linked_at_ms"] = now_ms  # a new number starts its warm-up again
        s["self_number"] = number
        s["self_name"] = str(event.get("self_name") or "")[:120]
        s["error"] = ""
    elif status == "off":
        s.pop("self_number", None)
        s.pop("self_name", None)
        s.pop("linked_at_ms", None)
        s.pop("known_numbers", None)  # a new phone has its own contacts
    if status in ("linked", "off", "error", "connecting"):
        s["status"] = status
        if event.get("error") is not None:
            s["error"] = str(event.get("error") or "")[:300]
    s["checked_at_ms"] = now_ms
    project.whatsapp_settings = s
    await db.commit()


MAX_KNOWN = 5000


async def apply_ack(db: AsyncSession, project: Project, mid: str, ack: int) -> bool:
    """WhatsApp's ticks for one of our messages: move the chat's delivered / read marks.

    The marks are times (the message's own time), shared with website chats, so the Inbox
    shows a grey double tick once a reply reaches their phone and blue once they read it.
    Later marks also cover every earlier reply, as on WhatsApp. Returns True if a mark moved.
    """
    if ack < 2 or not mid:
        return False
    msg = await db.scalar(
        select(Message).where(Message.project_id == project.id, Message.mid == mid)
    )
    if msg is None or msg.role == "lead":
        return False
    lead = await db.scalar(
        select(Lead).where(
            Lead.project_id == project.id, Lead.subscriber_id == msg.subscriber_id
        )
    )
    if lead is None:
        return False
    return await mark_receipt(db, project.id, lead, int(msg.created_at_ms), seen=ack >= 3)


async def save_known_contacts(db: AsyncSession, project: Project, numbers: list[str]) -> int:
    """"Import existing contacts": people already on the phone, whom the bot never answers."""
    clean = sorted({"".join(ch for ch in n if ch.isdigit())[:20] for n in numbers} - {""})
    s = wa_settings(project)
    s["known_numbers"] = clean[:MAX_KNOWN]
    project.whatsapp_settings = s
    await db.commit()
    return len(s["known_numbers"])


def is_known_contact(project: Project, number: str) -> bool:
    return bool(number) and number in set(wa_settings(project).get("known_numbers") or [])


def subscriber_id_for(number: str, chat: str) -> str:
    key = number or chat.split("@", 1)[0]
    return f"{SUBSCRIBER_PREFIX}{key}"[:128]


# --- Profile photos -------------------------------------------------------------------------

PHOTO_BATCH = 50


async def save_photo(db: AsyncSession, project: Project, event: dict[str, Any]) -> bool:
    """A contact's WhatsApp photo arrived. Returns True if the chat's photo changed."""
    number = "".join(ch for ch in str(event.get("number") or "") if ch.isdigit())[:20]
    subscriber_id = subscriber_id_for(number, str(event.get("chat") or ""))
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is None:
        return False
    return await contact_photo.save_contact_photo(
        db, project.id, lead, str(event.get("url") or ""), contact_photo.WHATSAPP_HOSTS
    )


async def request_missing_photos(db: AsyncSession, project: Project) -> int:
    """Ask the service for photos of recent chats without a saved one (they arrive later)."""
    leads = await db.scalars(
        select(Lead)
        .where(Lead.project_id == project.id, Lead.channel == "whatsapp")
        .order_by(Lead.last_inbound_at.desc().nulls_last())
        .limit(500)
    )
    chats = [
        {
            "chat": (lead.metadata_json or {})["wa_chat"],
            "number": lead.subscriber_id.removeprefix(SUBSCRIBER_PREFIX),
        }
        for lead in leads
        if (lead.metadata_json or {}).get("wa_chat")
        and not contact_photo.has_copy(lead)
    ][:PHOTO_BATCH]
    if not chats:
        return 0
    try:
        await _call("POST", f"/sessions/{project.id}/photos", {"chats": chats})
    except WhatsAppError as exc:
        logger.info("Could not ask for WhatsApp photos: %s", exc)
        return 0
    return len(chats)


async def import_message(
    db: AsyncSession, project: Project, event: dict[str, Any]
) -> tuple[Lead, str] | None:
    """Save one WhatsApp message. Returns (lead, text) when the bot may answer it."""
    mid = str(event.get("id") or "")[:256] or None
    if mid:
        dup = await db.scalar(
            select(Message.id).where(Message.project_id == project.id, Message.mid == mid)
        )
        if dup is not None:
            return None
    chat = str(event.get("chat") or "")
    number = "".join(ch for ch in str(event.get("number") or "") if ch.isdigit())[:20]
    text = str(event.get("text") or "").strip()[:4000]
    if not chat or not text:
        return None
    from_me = bool(event.get("from_me"))
    now_ms = int(time.time() * 1000)
    subscriber_id = subscriber_id_for(number, chat)
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if from_me:
        # Typed on the phone itself. Only kept for chats a customer started here (never for
        # friends and family the owner messages first), and it pauses the bot like any reply.
        if lead is None:
            return None
        await lock_lead(db, lead)
        lead.bot_paused_at = now_ms
        lead.needs_human = False
        db.add(
            Message(
                project_id=project.id,
                subscriber_id=subscriber_id,
                role="agent",
                text=text,
                mid=mid,
                author=None,
                created_at_ms=now_ms,
            )
        )
        await db.commit()
        await publish_inbox_event(
            project.id,
            subscriber_id,
            "message.created",
            {"role": "agent", "text": text, "mid": mid, "created_at_ms": now_ms, "via": "phone"},
        )
        return None

    name = str(event.get("name") or "").strip()[:256]
    prior_lead_missing = lead is None
    if lead is None:
        lead = Lead(
            project_id=project.id,
            subscriber_id=subscriber_id,
            channel="whatsapp",
            first_name=name or (f"+{number}" if number else "WhatsApp contact"),
        )
        db.add(lead)
    elif name and (not lead.first_name or lead.first_name.startswith("+")):
        lead.first_name = name
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    meta["wa_chat"] = chat
    if number:
        meta["phone"] = f"+{number}"
    meta.setdefault("entry_source", "WhatsApp")
    if prior_lead_missing and is_known_contact(project, number):
        meta["wa_known"] = True  # was already in the phone's chats: the bot stays quiet
    lead.metadata_json = meta
    lead.last_inbound_at = now_ms
    reopened = reopen_on_message(lead, now_ms)
    ticket_changed = await ticket_svc.on_customer_message(db, project.id, subscriber_id, now_ms)
    prior = await db.scalar(
        select(Message.id).where(
            Message.project_id == project.id,
            Message.subscriber_id == subscriber_id,
            Message.role == "lead",
        )
    )
    db.add(
        Message(
            project_id=project.id,
            subscriber_id=subscriber_id,
            role="lead",
            text=text,
            mid=mid,
            created_at_ms=now_ms,
        )
    )
    is_media_only = text.startswith("(Sent ") and text.endswith("to see it.)")
    if is_media_only:
        lead.needs_human = True  # the bot can't see photos or voice notes
    await db.commit()
    await publish_inbox_event(
        project.id,
        subscriber_id,
        "message.created",
        {"role": "lead", "text": text, "created_at_ms": now_ms},
    )
    if reopened:
        await publish_status(lead)
    if ticket_changed is not None:
        await ticket_svc.publish(ticket_changed)
    if is_media_only or lead.status != "active" or meta.get("wa_known"):
        return None

    from app.services.chatbot_rules import apply_chatbot_rules

    skip_ai = False
    if prior is None:
        first = await apply_chatbot_rules(
            db, project, lead, trigger="first_message", text=text, now_ms=now_ms
        )
        skip_ai = bool(first.get("skip_ai"))
    kw = await apply_chatbot_rules(
        db, project, lead, trigger="message_contains", text=text, now_ms=now_ms
    )
    if skip_ai or kw.get("skip_ai"):
        return None
    return lead, text
