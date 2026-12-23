"""Chatbot & Live Inbox automation rules: auto-tagging, assignment, handoff and auto-reply."""

from __future__ import annotations

import re
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import publish_inbox_event
from app.models.chatbot_rule_stat import ChatbotRuleStat
from app.models.inbox_team import InboxTeam
from app.models.lead import Lead, LeadTag
from app.models.project import Project
from app.services.bot.respond import BOT_PAUSE_MS, deliver_bot_message
from app.services.conversations import lock_lead
from app.services.notifications import add_notifications, contact_name

_TRIGGERS = {"message_contains", "first_message", "ticket_raised"}
_MATCH_MODES = {"any", "all"}
# Which conversations a rule runs on: "both" (website chat and email), or just one.
_CHANNELS = {"both", "web", "email"}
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
        channel = str(item.get("channel") or "both").strip()
        if channel not in _CHANNELS:
            channel = "both"
        add_tag = str(item.get("add_tag") or "").strip()[:48]
        assign_to = str(item.get("assign_to") or "").strip()[:64]
        try:
            assign_team = int(item.get("assign_team") or 0) or None
        except (TypeError, ValueError):
            assign_team = None
        auto_reply = str(item.get("auto_reply") or "").strip()[:500]
        internal_note = str(item.get("internal_note") or "").strip()[:300]
        hand_off = bool(item.get("hand_off"))
        if not any([add_tag, assign_to, assign_team, auto_reply, internal_note, hand_off]):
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
                "channel": channel,
                "add_tag": add_tag,
                "assign_to": assign_to,
                "assign_team": assign_team,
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


DAY_MS = 24 * 60 * 60 * 1000
STATS_DAYS = 30


async def _count_fires(db: AsyncSession, project_id: int, rule_ids: list[str], now_ms: int) -> None:
    """Add one to today's count for each rule that just fired."""
    day = now_ms // DAY_MS
    for rule_id in rule_ids:
        stmt = pg_insert(ChatbotRuleStat).values(
            project_id=project_id, rule_id=rule_id, day=day, fires=1, last_at_ms=now_ms
        )
        await db.execute(
            stmt.on_conflict_do_update(
                index_elements=["project_id", "rule_id", "day"],
                set_={
                    "fires": ChatbotRuleStat.fires + 1,
                    "last_at_ms": stmt.excluded.last_at_ms,
                },
            )
        )


async def rule_stats(db: AsyncSession, project_id: int, now_ms: int) -> dict[str, dict[str, Any]]:
    """Per rule: times fired in the last 30 days and when it last fired (any time)."""
    since_day = now_ms // DAY_MS - (STATS_DAYS - 1)
    stat = ChatbotRuleStat
    rows = (
        await db.execute(
            select(stat.rule_id, stat.day, stat.fires, stat.last_at_ms).where(
                stat.project_id == project_id
            )
        )
    ).all()
    out: dict[str, dict[str, Any]] = {}
    for rule_id, day, fires, last_at in rows:
        s = out.setdefault(rule_id, {"fires_30d": 0, "last_at_ms": 0})
        if day >= since_day:
            s["fires_30d"] += int(fires)
        s["last_at_ms"] = max(s["last_at_ms"], int(last_at))
    return out


async def apply_chatbot_rules(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    *,
    trigger: str,
    text: str,
    now_ms: int,
    new_topic: bool = False,
) -> dict[str, Any]:
    """Run the visual automations, then the simple rules, for a message or ticket. When an
    automation answered, the rules still tag and assign but don't send a second reply."""
    from app.services.flow.chat import run_chat_flows

    answered = await run_chat_flows(
        db, project, lead, trigger=trigger, text=text, now_ms=now_ms, new_topic=new_topic
    )
    result = await _apply_rules(
        db, project, lead, trigger=trigger, text=text, now_ms=now_ms, answered=answered
    )
    return {**result, "skip_ai": result["skip_ai"] or answered}


async def _apply_rules(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    *,
    trigger: str,
    text: str,
    now_ms: int,
    answered: bool,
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
    team_ids = {
        t
        for t in (
            await db.scalars(select(InboxTeam.id).where(InboxTeam.project_id == project.id))
        ).all()
    }
    team_given: tuple[int, str] | None = None  # (team id, rule name)
    added_tags: list[str] = []
    new_notes: list[dict[str, Any]] = []
    reply_texts: list[str] = []

    for rule in rules:
        if not rule.get("enabled"):
            continue
        if rule["trigger"] != trigger:
            continue
        if rule["channel"] != "both" and rule["channel"] != lead.channel:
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
        if rule["assign_team"] in team_ids and not meta.get("team_id"):
            # Like a person: only a chat with no team yet is given to one.
            meta["team_id"] = rule["assign_team"]
            team_given = (rule["assign_team"], rule["name"])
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
        if rule["auto_reply"] and not human_handling and not answered:
            reply_texts.append(rule["auto_reply"])
            skip_ai = True

    if not matched_ids:
        await db.commit()  # release the lock
        return {"matched": [], "skip_ai": False}

    moved = None
    if meta_changed:
        meta[FIRED_KEY] = fired[-100:]
        lead.metadata_json = meta
    if team_given is not None:
        from app.services.tickets import follow_chat_team

        moved = await follow_chat_team(
            db, project.id, lead.subscriber_id, team_given[0], "bot", now_ms
        )
    await _count_fires(db, project.id, matched_ids, now_ms)
    await db.commit()
    if moved is not None:
        from app.services.tickets import publish as publish_ticket

        await publish_ticket(moved)

    if team_given is not None:
        # A bell for everyone in the team, like when a teammate sends a chat there.
        team = await db.get(InboxTeam, team_given[0])
        if team is not None and team.members:
            await add_notifications(
                db,
                project.id,
                list(team.members),
                "chat",
                lead.subscriber_id,
                f"Rule “{team_given[1]}” sent a chat to {team.name}",
                contact_name(lead),
            )
            await db.commit()

    for reply in reply_texts:
        await deliver_bot_message(db, project, lead, reply, now_ms)

    event_payload: dict[str, Any] = {
        "needs_human": lead.needs_human,
        "assigned_to": (lead.metadata_json or {}).get("assigned_to"),
    }
    if team_given is not None:
        event_payload["team_id"] = team_given[0]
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
