"""Strongly-typed Meta Webhook payload parser and normalizer."""

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class ParsedComment:
    """Normalized Instagram comment webhook event."""

    comment_id: str
    subscriber_id: str
    username: str | None
    media_id: str | None
    text: str
    created_at_ms: int


@dataclass(frozen=True)
class ParsedMessage:
    """Normalized Instagram DM / echo / story reply / mention event."""

    lead_id: str
    mid: str
    text: str
    kind: str  # inbound | echo
    at_ms: int
    is_story_reply: bool = False
    is_story_mention: bool = False
    story_url: str | None = None
    attachments: list[dict[str, Any]] = field(default_factory=list)
    reply_to_mid: str | None = None
    quick_reply_payload: str | None = None


@dataclass(frozen=True)
class ParsedPostback:
    """Normalized button tap / postback event."""

    lead_id: str
    payload: str
    title: str | None
    mid: str | None
    at_ms: int


@dataclass(frozen=True)
class ParsedRead:
    """Normalized read receipt event: the contact read our messages.

    Instagram names the last message read (`mid`); Messenger gives a time (`watermark_ms`)
    up to which everything was read. `at_ms` is when the read happened.
    """

    lead_id: str
    watermark_ms: int
    mid: str = ""
    at_ms: int = 0


@dataclass(frozen=True)
class ParsedReaction:
    """Normalized message reaction event."""

    lead_id: str
    mid: str
    emoji: str | None
    action: str  # react | unreact
    at_ms: int


def parse_comments(payload: dict[str, Any], now_ms: int) -> list[ParsedComment]:
    """Extract comment events from Meta webhook entry changes."""
    results: list[ParsedComment] = []
    for entry in payload.get("entry", []):
        entry_id = str(entry.get("id", ""))
        for change in entry.get("changes", []):
            if change.get("field") not in ("comments", "live_comments"):
                continue
            val = change.get("value") or {}
            comment_id = str(val.get("id") or "")
            from_obj = val.get("from") or {}
            sender_id = str(from_obj.get("id") or "")
            text = str(val.get("text") or "").strip()
            # Ignore comments made by our own account or empty comments
            if not comment_id or not sender_id or sender_id == entry_id or not text:
                continue
            media = val.get("media") or {}
            media_id = str(media["id"]) if media.get("id") else None
            username = str(from_obj["username"]) if from_obj.get("username") else None
            results.append(
                ParsedComment(
                    comment_id=comment_id,
                    subscriber_id=sender_id,
                    username=username,
                    media_id=media_id,
                    text=text,
                    created_at_ms=now_ms,
                )
            )
    return results


def parse_messages(payload: dict[str, Any], now_ms: int) -> list[ParsedMessage]:
    """Extract inbound DMs, story replies, story mentions, and echoes."""
    results: list[ParsedMessage] = []
    for entry in payload.get("entry", []):
        entry_id = str(entry.get("id", ""))
        for msg_event in entry.get("messaging", []):
            msg = msg_event.get("message")
            if not isinstance(msg, dict):
                continue
            if msg.get("is_deleted") or msg.get("is_unsupported"):
                continue

            sender_id = str((msg_event.get("sender") or {}).get("id") or "")
            recipient_id = str((msg_event.get("recipient") or {}).get("id") or "")
            is_echo = bool(msg.get("is_echo")) or (sender_id == entry_id)
            lead_id = recipient_id if is_echo else sender_id
            if not lead_id:
                continue

            mid = str(msg.get("mid") or "")
            if not mid:
                continue

            ts = int(msg_event.get("timestamp") or now_ms)
            if ts < 1_000_000_000_000:
                ts *= 1000

            text = str(msg.get("text") or "")
            attachments = list(msg.get("attachments") or [])
            reply_to = (msg.get("reply_to") or {}).get("mid")
            story_info = (msg.get("reply_to") or {}).get("story") or {}
            is_story_reply = bool(story_info)
            story_url = str(story_info["url"]) if story_info.get("url") else None

            is_story_mention = any(
                att.get("type") == "story_mention" for att in attachments if isinstance(att, dict)
            )
            if is_story_mention and not story_url:
                for att in attachments:
                    if isinstance(att, dict) and att.get("type") == "story_mention":
                        story_url = (att.get("payload") or {}).get("url")
                        break

            quick_reply_payload = (msg.get("quick_reply") or {}).get("payload")

            results.append(
                ParsedMessage(
                    lead_id=lead_id,
                    mid=mid,
                    text=text,
                    kind="echo" if is_echo else "inbound",
                    at_ms=ts,
                    is_story_reply=is_story_reply,
                    is_story_mention=is_story_mention,
                    story_url=story_url,
                    attachments=attachments,
                    reply_to_mid=str(reply_to) if reply_to else None,
                    quick_reply_payload=str(quick_reply_payload) if quick_reply_payload else None,
                )
            )
    return results


def parse_postbacks(payload: dict[str, Any], now_ms: int) -> list[ParsedPostback]:
    """Extract button postbacks from Meta webhook payload."""
    results: list[ParsedPostback] = []
    for entry in payload.get("entry", []):
        for msg_event in entry.get("messaging", []):
            pb = msg_event.get("postback")
            if not isinstance(pb, dict):
                continue
            lead_id = str((msg_event.get("sender") or {}).get("id") or "")
            pb_payload = str(pb.get("payload") or "")
            if not lead_id or not pb_payload:
                continue
            ts = int(msg_event.get("timestamp") or now_ms)
            if ts < 1_000_000_000_000:
                ts *= 1000
            results.append(
                ParsedPostback(
                    lead_id=lead_id,
                    payload=pb_payload,
                    title=str(pb["title"]) if pb.get("title") else None,
                    mid=str(pb["mid"]) if pb.get("mid") else None,
                    at_ms=ts,
                )
            )
    return results


def parse_reads(payload: dict[str, Any]) -> list[ParsedRead]:
    """Extract read receipts from Meta webhook payload."""
    results: list[ParsedRead] = []
    for entry in payload.get("entry", []):
        for msg_event in entry.get("messaging", []):
            read = msg_event.get("read")
            if not isinstance(read, dict):
                continue
            lead_id = str((msg_event.get("sender") or {}).get("id") or "")
            watermark = int(read.get("watermark") or 0)
            mid = str(read.get("mid") or "")
            if not lead_id or not (watermark or mid):
                continue
            if watermark and watermark < 1_000_000_000_000:
                watermark *= 1000
            at = int(msg_event.get("timestamp") or 0)
            if at and at < 1_000_000_000_000:
                at *= 1000
            results.append(ParsedRead(lead_id=lead_id, watermark_ms=watermark, mid=mid, at_ms=at))
    return results


def parse_reactions(payload: dict[str, Any], now_ms: int) -> list[ParsedReaction]:
    """Extract message reaction events from Meta webhook payload."""
    results: list[ParsedReaction] = []
    for entry in payload.get("entry", []):
        for msg_event in entry.get("messaging", []):
            rx = msg_event.get("reaction")
            if not isinstance(rx, dict):
                continue
            lead_id = str((msg_event.get("sender") or {}).get("id") or "")
            mid = str(rx.get("mid") or "")
            if not lead_id or not mid:
                continue
            ts = int(msg_event.get("timestamp") or now_ms)
            if ts < 1_000_000_000_000:
                ts *= 1000
            results.append(
                ParsedReaction(
                    lead_id=lead_id,
                    mid=mid,
                    emoji=str(rx["emoji"]) if rx.get("emoji") else None,
                    action=str(rx.get("action") or "react"),
                    at_ms=ts,
                )
            )
    return results
