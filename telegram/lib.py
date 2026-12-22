"""Small pure helpers for the Telegram service (tested without Telegram)."""

from __future__ import annotations

from typing import Any

# What the inbox shows for a message with no text. The api treats "(Sent ... to see it.)" as
# media-only: the bot can't see it, so a person answers.
_KINDS = {
    "photo": "a photo",
    "video": "a video",
    "voice": "a voice message",
    "audio": "an audio file",
    "sticker": "a sticker",
    "gif": "a GIF",
    "document": "a file",
    "contact": "a contact",
    "geo": "a location",
    "poll": "a poll",
}


def media_kind(msg: Any) -> str:
    if getattr(msg, "photo", None):
        return "photo"
    if getattr(msg, "voice", None):
        return "voice"
    if getattr(msg, "video_note", None) or getattr(msg, "video", None):
        return "video"
    if getattr(msg, "sticker", None):
        return "sticker"
    if getattr(msg, "gif", None):
        return "gif"
    if getattr(msg, "audio", None):
        return "audio"
    if getattr(msg, "contact", None):
        return "contact"
    if getattr(msg, "geo", None):
        return "geo"
    if getattr(msg, "poll", None):
        return "poll"
    if getattr(msg, "document", None):
        return "document"
    return ""


def media_placeholder(msg: Any) -> str:
    kind = media_kind(msg)
    if not kind:
        return ""
    return f"(Sent {_KINDS[kind]} on Telegram. Open Telegram to see it.)"


def person_name(user: Any) -> str:
    first = (getattr(user, "first_name", "") or "").strip()
    last = (getattr(user, "last_name", "") or "").strip()
    name = f"{first} {last}".strip()
    if not name and getattr(user, "username", None):
        name = f"@{user.username}"
    return name[:200]


def safe_phone(phone: str) -> str:
    """Digits only (Telegram gives phones without "+"; hidden numbers come back empty)."""
    return "".join(ch for ch in (phone or "") if ch.isdigit())[:20]
