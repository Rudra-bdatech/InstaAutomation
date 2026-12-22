"""Ticks for email replies: a tiny image shows "opened", tracked links show "clicked".

Off unless the project turns on "Track opens and clicks" in its email settings. When on,
each reply carries:

- a 1x1 image (`/e/o/<token>.gif`): loading it means the email reached a mailbox (grey double
  tick), and, when a person's mail app loaded it, that they opened it (blue double tick);
- its links routed through `/e/c/<token>`: a click is the surest sign they read it.

Machines also load images and follow links: Apple Mail fetches every image as soon as the
email arrives (Mail Privacy Protection), and company mail filters open links to scan them.
Those count as "delivered", never as "opened" or "clicked".
"""

from __future__ import annotations

import re
import time
from typing import Any

from itsdangerous import BadSignature, URLSafeSerializer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import publish_inbox_event
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.services.conversations import lock_lead, mark_receipt

# A fetch this soon after sending is a mail filter scanning the email, not a person.
SCANNER_WINDOW_MS = 5_000
_MACHINE_UA = re.compile(
    r"bot|crawl|spider|scan|python|curl|wget|httpclient|go-http|okhttp|java/|barracuda|"
    r"mimecast|proofpoint|symantec|trendmicro|sophos|fortinet",
    re.I,
)

GIF = (
    b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00"
    b"\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
)


def _serializer() -> URLSafeSerializer:
    return URLSafeSerializer(get_settings().SESSION_SECRET, salt="instaflow-email-track")


def tracking_on(project: Project) -> bool:
    return bool((project.email_settings or {}).get("track_opens"))


def _base() -> str:
    return get_settings().BASE_URL.rstrip("/")


def open_url(project_id: int, message_id: str) -> str:
    return f"{_base()}/e/o/{_serializer().dumps([project_id, message_id])}.gif"


def click_url(project_id: int, message_id: str, url: str) -> str:
    return f"{_base()}/e/c/{_serializer().dumps([project_id, message_id, url])}"


def read_token(token: str) -> list[Any] | None:
    try:
        data = _serializer().loads(token)
    except BadSignature:
        return None
    if not isinstance(data, list) or len(data) not in (2, 3):
        return None
    if not isinstance(data[0], int) or not isinstance(data[1], str):
        return None
    if len(data) == 3 and not (isinstance(data[2], str) and re.match(r"^https?://", data[2], re.I)):
        return None
    return data


def is_machine(user_agent: str, sent_at_ms: int, now_ms: int) -> bool:
    """Apple's privacy proxy, a mail filter or a script: proof of delivery, not of reading."""
    ua = " ".join(user_agent.split())
    if ua in ("", "Mozilla/5.0"):  # Apple Mail Privacy Protection sends exactly this
        return True
    if _MACHINE_UA.search(ua):
        return True
    return 0 <= now_ms - sent_at_ms < SCANNER_WINDOW_MS


async def record(
    db: AsyncSession,
    project_id: int,
    message_id: str,
    *,
    clicked: bool,
    user_agent: str,
    now_ms: int | None = None,
) -> str:
    """Note an open or a click. Returns "delivered", "opened", "clicked" or "ignored"."""
    now_ms = now_ms or int(time.time() * 1000)
    msg = await db.scalar(
        select(Message).where(Message.project_id == project_id, Message.mid == message_id)
    )
    if msg is None or msg.role == "lead":
        return "ignored"
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project_id, Lead.subscriber_id == msg.subscriber_id)
    )
    if lead is None:
        return "ignored"
    at = int(msg.created_at_ms)
    if is_machine(user_agent, at, now_ms):
        await mark_receipt(db, project_id, lead, at, seen=False)
        return "delivered"
    if clicked:
        await lock_lead(db, lead)
        meta = dict(lead.metadata_json or {})
        if at > int(meta.get("email_clicked_at_ms") or 0):
            meta["email_clicked_at_ms"] = at
            lead.metadata_json = meta
            await db.commit()
            await publish_inbox_event(
                project_id, lead.subscriber_id, "email.clicked", {"at_ms": at}
            )
    await mark_receipt(db, project_id, lead, at, seen=True)
    return "clicked" if clicked else "opened"
