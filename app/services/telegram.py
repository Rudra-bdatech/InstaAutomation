"""Telegram (linked like Telegram Desktop): talk to the Telegram service, keep chats in the inbox.

The `telegram` container holds each project's logged-in account. It tells us about status
changes and new private messages (`/api/internal/telegram/event`), and we ask it for login
codes, QR codes and to send replies. Only this module calls it.

Safety: the bot only ever answers people who wrote first (no new chats are started from here),
never groups or channels, and never people who were already in the account's chats when
"Import existing chats" was on.
"""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import publish_inbox_event
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.services import tickets as ticket_svc
from app.services.conversations import lock_lead, publish_status, reopen_on_message

logger = logging.getLogger(__name__)

SUBSCRIBER_PREFIX = "tg:"
MAX_KNOWN = 5000


class TelegramError(Exception):
    """The Telegram service is unreachable or refused (message is safe to show to the team)."""


# --- Settings stored on the project -------------------------------------------------------------


def tg_settings(project: Project) -> dict[str, Any]:
    return dict(project.telegram_settings or {})


def is_linked(project: Project) -> bool:
    return tg_settings(project).get("status") == "linked"


def bot_enabled(project: Project) -> bool:
    s = tg_settings(project)
    return bool(s.get("bot_enabled", True)) and not s.get("paused")


# --- The service --------------------------------------------------------------------------------


def service_configured() -> bool:
    return bool(get_settings().TELEGRAM_SERVICE_SECRET)


async def _call(method: str, path: str, json: dict[str, Any] | None = None) -> dict[str, Any]:
    s = get_settings()
    if not service_configured():
        raise TelegramError("Telegram isn't set up on this server yet (TELEGRAM_SERVICE_SECRET).")
    try:
        async with httpx.AsyncClient(
            base_url=s.TELEGRAM_SERVICE_URL.rstrip("/"),
            headers={"x-telegram-secret": s.TELEGRAM_SERVICE_SECRET},
            timeout=30,
        ) as client:
            res = await client.request(method, path, json=json)
    except httpx.HTTPError as exc:
        raise TelegramError("The Telegram service isn't reachable right now. Try again.") from exc
    if res.status_code != 200:
        raise TelegramError(f"The Telegram service answered {res.status_code}.")
    data: dict[str, Any] = res.json()
    return data


async def service_status(project_id: int) -> dict[str, Any]:
    return await _call("GET", f"/sessions/{project_id}")


async def service_start(
    project_id: int, mode: str, phone: str, import_contacts: bool, restart: bool
) -> dict[str, Any]:
    return await _call(
        "POST",
        f"/sessions/{project_id}/start",
        {"mode": mode, "phone": phone, "import_contacts": import_contacts, "restart": restart},
    )


async def service_code(project_id: int, code: str) -> dict[str, Any]:
    return await _call("POST", f"/sessions/{project_id}/code", {"code": code})


async def service_password(project_id: int, password: str) -> dict[str, Any]:
    return await _call("POST", f"/sessions/{project_id}/password", {"password": password})


async def service_logout(project_id: int) -> dict[str, Any]:
    return await _call("POST", f"/sessions/{project_id}/logout")


async def send_text(project: Project, lead: Lead, text: str) -> str | None:
    """Send a reply to this chat. Returns the message id. Raises TelegramError."""
    chat = str((lead.metadata_json or {}).get("tg_chat") or "")
    if not chat:
        raise TelegramError("This contact has no Telegram chat to reply to.")
    if not is_linked(project):
        raise TelegramError("Telegram is not connected. Connect it in Settings → Channels.")
    data = await _call("POST", f"/sessions/{project.id}/send", {"chat": chat, "text": text[:4096]})
    if not data.get("ok"):
        raise TelegramError(str(data.get("reason") or "Telegram didn't send the message."))
    return str(data.get("id") or "") or None


# --- Events from the service ----------------------------------------------------------------


async def apply_status(db: AsyncSession, project: Project, event: dict[str, Any]) -> None:
    s = tg_settings(project)
    status = str(event.get("status") or "off")
    now_ms = int(time.time() * 1000)
    if status == "linked":
        number = str(event.get("self_number") or "")
        if s.get("self_number") != number or not s.get("linked_at_ms"):
            s["linked_at_ms"] = now_ms
        s["self_number"] = number
        s["self_name"] = str(event.get("self_name") or "")[:120]
        s["error"] = ""
    elif status == "off":
        for key in ("self_number", "self_name", "linked_at_ms", "known_ids"):
            s.pop(key, None)  # another account has its own chats
    if status in ("linked", "off", "error"):
        s["status"] = status
        if event.get("error") is not None:
            s["error"] = str(event.get("error") or "")[:300]
    s["checked_at_ms"] = now_ms
    project.telegram_settings = s
    await db.commit()


async def save_known_chats(db: AsyncSession, project: Project, ids: list[str]) -> int:
    """"Import existing chats": people already in the account's chats; the bot never answers."""
    clean = sorted({"".join(ch for ch in i if ch.isdigit())[:20] for i in ids} - {""})
    s = tg_settings(project)
    s["known_ids"] = clean[:MAX_KNOWN]
    project.telegram_settings = s
    await db.commit()
    return len(s["known_ids"])


def subscriber_id_for(chat: str) -> str:
    return f"{SUBSCRIBER_PREFIX}{chat}"[:128]


async def import_message(
    db: AsyncSession, project: Project, event: dict[str, Any]
) -> tuple[Lead, str] | None:
    """Save one Telegram message. Returns (lead, text) when the bot may answer it."""
    mid = str(event.get("id") or "")[:256] or None
    if mid:
        dup = await db.scalar(
            select(Message.id).where(Message.project_id == project.id, Message.mid == mid)
        )
        if dup is not None:
            return None
    chat = "".join(ch for ch in str(event.get("chat") or "") if ch.isdigit())[:20]
    text = str(event.get("text") or "").strip()[:4000]
    if not chat or not text:
        return None
    now_ms = int(time.time() * 1000)
    subscriber_id = subscriber_id_for(chat)
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if event.get("from_me"):
        # Typed in the Telegram app itself. Only kept for chats a customer started here, and it
        # pauses the bot like any team reply.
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
    username = str(event.get("username") or "").strip().lstrip("@")[:64]
    number = "".join(ch for ch in str(event.get("number") or "") if ch.isdigit())[:20]
    is_new = lead is None
    if lead is None:
        lead = Lead(
            project_id=project.id,
            subscriber_id=subscriber_id,
            channel="telegram",
            first_name=name or (f"@{username}" if username else "Telegram contact"),
            username=username or None,
        )
        db.add(lead)
    elif name and (not lead.first_name or lead.first_name.startswith("@")):
        lead.first_name = name
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    meta["tg_chat"] = chat
    if number:
        meta["phone"] = f"+{number}"
    meta.setdefault("entry_source", "Telegram")
    if is_new and chat in set(tg_settings(project).get("known_ids") or []):
        meta["tg_known"] = True  # already in the account's chats: the bot stays quiet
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
        lead.needs_human = True  # the bot can't see photos or voice messages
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
    if is_media_only or lead.status != "active" or meta.get("tg_known"):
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
