"""Chatbot & Live Inbox automation rules: auto-tagging, assignment, handoff, auto-reply, and SLA alerts."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import publish_inbox_event
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.project import Project
from app.services.bot.respond import deliver_bot_message

_TRIGGERS = {"message_contains", "first_message", "ticket_raised"}
_MATCH_MODES = {"any", "all"}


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


def clean_sla_settings(raw: Any) -> dict[str, Any]:
    """Sanitize per-project SLA unanswered conversation alert settings."""
    if not isinstance(raw, dict):
        return {"enabled": False, "minutes": 120, "add_tag": "sla-overdue", "notify_team": True}
    try:
        minutes = max(1, min(10080, int(raw.get("minutes") or 120)))
    except (TypeError, ValueError):
        minutes = 120
    add_tag = str(raw.get("add_tag") or "").strip()[:48]
    return {
        "enabled": bool(raw.get("enabled")),
        "minutes": minutes,
        "add_tag": add_tag,
        "notify_team": True if raw.get("notify_team") is None else bool(raw.get("notify_team")),
    }


def _matches_keywords(text: str, keywords_raw: str, match_mode: str) -> bool:
    terms = [t.strip().lower() for t in keywords_raw.split(",") if t.strip()]
    if not terms:
        return False
    lower = text.lower()
    if match_mode == "all":
        return all(term in lower for term in terms)
    return any(term in lower for term in terms)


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

    matched_ids: list[str] = []
    skip_ai = False
    meta = dict(lead.metadata_json or {})
    meta_changed = False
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

        matched_ids.append(rule["id"])
        if rule["add_tag"]:
            if await _ensure_tag(db, project.id, lead.subscriber_id, rule["add_tag"]):
                added_tags.append(rule["add_tag"])
        if rule["assign_to"]:
            meta["assigned_to"] = rule["assign_to"]
            meta_changed = True
        if rule["hand_off"]:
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
        if rule["auto_reply"]:
            reply_texts.append(rule["auto_reply"])
            skip_ai = True

    if not matched_ids:
        return {"matched": [], "skip_ai": False}

    if meta_changed:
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


async def run_sla_checks(db: AsyncSession, now_ms: int) -> int:
    """Cron: tag and notify Inbox on open website conversations unanswered past SLA threshold."""
    projects = (await db.scalars(select(Project))).all()
    alerted = 0
    for project in projects:
        sla = clean_sla_settings((project.widget_settings or {}).get("sla_settings"))
        if not sla["enabled"]:
            continue
        cutoff_ms = now_ms - sla["minutes"] * 60 * 1000
        leads = (
            await db.scalars(
                select(Lead).where(
                    Lead.project_id == project.id,
                    Lead.channel == "website",
                    Lead.conversation_status == "open",
                    Lead.last_inbound_at.is_not(None),
                    Lead.last_inbound_at <= cutoff_ms,
                )
            )
        ).all()
        for lead in leads:
            meta = dict(lead.metadata_json or {})
            if meta.get("sla_alerted_at") == lead.last_inbound_at:
                continue
            # Only breach if no human/agent reply happened after the visitor's last message.
            last_agent_ms = await db.scalar(
                select(func.max(Message.created_at_ms)).where(
                    Message.project_id == project.id,
                    Message.subscriber_id == lead.subscriber_id,
                    Message.role == "agent",
                )
            )
            if last_agent_ms is not None and lead.last_inbound_at is not None and last_agent_ms >= lead.last_inbound_at:
                continue

            if sla["add_tag"]:
                await _ensure_tag(db, project.id, lead.subscriber_id, sla["add_tag"])
            lead.needs_human = True
            if sla["notify_team"]:
                notes = list(meta.get("notes") or [])
                notes.insert(
                    0,
                    {
                        "id": uuid.uuid4().hex[:12],
                        "author": "SLA Alert",
                        "text": f"Unanswered for over {sla['minutes']} min.",
                        "created_at_ms": now_ms,
                    },
                )
                meta["notes"] = notes[:100]
            meta["sla_alerted_at"] = lead.last_inbound_at
            lead.metadata_json = meta
            await db.commit()

            tags = (
                await db.scalars(
                    select(LeadTag.tag).where(
                        LeadTag.project_id == project.id, LeadTag.subscriber_id == lead.subscriber_id
                    )
                )
            ).all()
            await publish_inbox_event(
                project.id,
                lead.subscriber_id,
                "lead.updated",
                {"needs_human": True, "tags": list(tags)},
            )
            alerted += 1
    return alerted
