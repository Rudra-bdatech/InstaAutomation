"""Chatbot & Live Inbox automation rules: auto-tagging, assignment, handoff and auto-reply."""

from __future__ import annotations

import re
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import publish_inbox_event
from app.models.lead import Lead, LeadTag
from app.models.project import Project
from app.services.bot.respond import BOT_PAUSE_MS, deliver_bot_message
from app.services.conversations import lock_lead

_TRIGGERS = {"message_contains", "first_message", "ticket_raised"}
_MATCH_MODES = {"any", "all"}
# Rules that already fired in the current conversation (cleared when the chat is closed).
FIRED_KEY = "rules_fired"


def clean_chatbot_rules(raw: Any) -> list[dict[str, Any]]:
    """Sanitize a list of chatbot / Inbox automation rules."""
    if not isinstance(raw, list):
        return []
    cleaned: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()[:80]
        trigger = str(item.get("trigger") or "message_contains").strip()
        if trigger not in _TRIGGERS:
            trigger = "message_contains"
        keywords = str(item.get("keywords") or "").strip()[:240]
        if trigger == "message_contains" and not keywords:
            continue
        match_mode = str(item.get("match_mode") or "any").strip()
        if match_mode not in _MATCH_MODES:
            match_mode = "any"
        add_tag = str(item.get("add_tag") or "").strip()[:48]
        assign_to = str(item.get("assign_to") or "").strip()[:64]
        auto_reply = str(item.get("auto_reply") or "").strip()[:500]
        internal_note = str(item.get("internal_note") or "").strip()[:300]
        hand_off = bool(item.get("hand_off"))
        if not any([add_tag, assign_to, auto_reply, internal_note, hand_off]):
            continue
        rule_id = str(item.get("id") or "").strip()[:32] or uuid.uuid4().hex[:10]
        cleaned.append(
            {
                "id": rule_id,
                "name": name or "Untitled rule",
                "enabled": True if item.get("enabled") is None else bool(item.get("enabled")),
                "trigger": trigger,
                "keywords": keywords,
                "match_mode": match_mode,
                "add_tag": add_tag,
                "assign_to": assign_to,
                "hand_off": hand_off,
                "auto_reply": auto_reply,
                "internal_note": internal_note,
            }
        )
    return cleaned


def _has_word(text: str, term: str) -> bool:
    """Whole words only (plurals count): "refund" matches "refunds", "price" not "priceless"."""
    return re.search(rf"(?<!\w){re.escape(term)}(?:s|es)?(?!\w)", text) is not None


def _matches_keywords(text: str, keywords_raw: str, match_mode: str) -> bool:
    terms = [t.strip().lower() for t in keywords_raw.split(",") if t.strip()]
    if not terms:
        return False
    lower = text.lower()
    if match_mode == "all":
        return all(_has_word(lower, term) for term in terms)
    return any(_has_word(lower, term) for term in terms)


async def _ensure_tag(db: AsyncSession, project_id: int, subscriber_id: str, tag: str) -> bool:
    clean = tag.strip()[:48]
    if not clean:
        return False
    stmt = (
        pg_insert(LeadTag)
        .values(project_id=project_id, subscriber_id=subscriber_id, tag=clean)
        .on_conflict_do_nothing()
    )
    res = await db.execute(stmt)
    return bool(res.rowcount)


async def apply_chatbot_rules(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    *,
    trigger: str,
    text: str,
    now_ms: int,
) -> dict[str, Any]:
    """Evaluate and execute matching chatbot automation rules for a lead."""
    rules = clean_chatbot_rules((project.widget_settings or {}).get("chatbot_rules"))
    if not rules:
        return {"matched": [], "skip_ai": False}

    await lock_lead(db, lead)  # work on the latest details; others wait for our commit
    matched_ids: list[str] = []
    skip_ai = False
    meta = dict(lead.metadata_json or {})
    meta_changed = False
    # Each rule acts once per conversation, and stays quiet while a teammate is chatting.
    fired = [str(r) for r in (meta.get(FIRED_KEY) or []) if isinstance(r, str)]
    human_handling = bool(lead.bot_paused_at and now_ms - lead.bot_paused_at < BOT_PAUSE_MS)
    added_tags: list[str] = []
    new_notes: list[dict[str, Any]] = []
    reply_texts: list[str] = []

    for rule in rules:
        if not rule.get("enabled"):
            continue
        if rule["trigger"] != trigger:
            continue
        if trigger == "message_contains" and not _matches_keywords(text, rule["keywords"], rule["match_mode"]):
            continue
        if rule["id"] in fired:
            continue

        matched_ids.append(rule["id"])
        fired.append(rule["id"])
        meta_changed = True
        if rule["add_tag"]:
            if await _ensure_tag(db, project.id, lead.subscriber_id, rule["add_tag"]):
                added_tags.append(rule["add_tag"])
        if rule["assign_to"] and not meta.get("assigned_to"):
            # Only an unowned chat is assigned: a rule never takes a chat from a teammate.
            meta["assigned_to"] = rule["assign_to"]
        if rule["hand_off"] and not human_handling:
            lead.needs_human = True
            lead.bot_paused_at = now_ms
            skip_ai = True
        if rule["internal_note"]:
            notes = list(meta.get("notes") or [])
            note = {
                "id": uuid.uuid4().hex[:12],
                "author": f"Rule · {rule['name']}",
                "text": rule["internal_note"],
                "created_at_ms": now_ms,
            }
            notes.insert(0, note)
            meta["notes"] = notes[:100]
            new_notes.append(note)
            meta_changed = True
        if rule["auto_reply"] and not human_handling:
            reply_texts.append(rule["auto_reply"])
            skip_ai = True

    if not matched_ids:
        await db.commit()  # release the lock
        return {"matched": [], "skip_ai": False}

    if meta_changed:
        meta[FIRED_KEY] = fired[-100:]
        lead.metadata_json = meta
    await db.commit()

    for reply in reply_texts:
        await deliver_bot_message(db, project, lead, reply, now_ms)

    event_payload: dict[str, Any] = {
        "needs_human": lead.needs_human,
        "assigned_to": (lead.metadata_json or {}).get("assigned_to"),
    }
    if added_tags:
        tags = (
            await db.scalars(
                select(LeadTag.tag).where(
                    LeadTag.project_id == project.id, LeadTag.subscriber_id == lead.subscriber_id
                )
            )
        ).all()
        event_payload["tags"] = list(tags)
    await publish_inbox_event(project.id, lead.subscriber_id, "lead.updated", event_payload)

    return {"matched": matched_ids, "skip_ai": skip_ai}
