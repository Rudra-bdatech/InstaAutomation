"""Chatbot rules act once per conversation, respect teammates, and match whole words."""

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.services.chatbot_rules import _matches_keywords, apply_chatbot_rules
from app.services.conversations import CLOSED, OPEN, apply_status

NOW = 1_700_000_000_000


def _rule(**over: Any) -> dict[str, Any]:
    rule = {
        "id": "refund1",
        "name": "Refund requests",
        "enabled": True,
        "trigger": "message_contains",
        "keywords": "refund, money back",
        "match_mode": "any",
        "add_tag": "",
        "assign_to": "udayan",
        "hand_off": True,
        "auto_reply": "A teammate will look at your refund shortly.",
        "internal_note": "Check the order first.",
    }
    rule.update(over)
    return rule


async def _setup(db: AsyncSession, **rule_over: Any) -> tuple[Project, Lead]:
    project = Project(name="Shop", widget_settings={"chatbot_rules": [_rule(**rule_over)]})
    db.add(project)
    await db.flush()
    lead = Lead(project_id=project.id, subscriber_id="web:1", channel="web")
    db.add(lead)
    await db.commit()
    return project, lead


async def _bot_replies(db: AsyncSession) -> int:
    return len((await db.scalars(select(Message).where(Message.role == "bot"))).all())


def test_keywords_match_whole_words() -> None:
    assert _matches_keywords("I want a refund", "refund", "any")
    assert _matches_keywords("Two refunds please!", "refund", "any")  # plurals count
    assert _matches_keywords("Can I get my MONEY BACK?", "money back", "any")
    assert not _matches_keywords("This is priceless", "price", "any")
    assert not _matches_keywords("Nice costume", "cost", "any")
    assert _matches_keywords("price and cost", "price, cost", "all")
    assert not _matches_keywords("price only", "price, cost", "all")


async def test_rule_acts_once_per_conversation(db_session: AsyncSession, fake_redis: Any) -> None:
    project, lead = await _setup(db_session)
    first = await apply_chatbot_rules(
        db_session, project, lead, trigger="message_contains", text="refund please", now_ms=NOW
    )
    assert first == {"matched": ["refund1"], "skip_ai": True}
    assert await _bot_replies(db_session) == 1
    assert len(lead.metadata_json["notes"]) == 1
    assert lead.metadata_json["assigned_to"] == "udayan"

    # The customer says "refund" again: no second reply, note or hand-off.
    again = await apply_chatbot_rules(
        db_session, project, lead, trigger="message_contains", text="refund??", now_ms=NOW + 1
    )
    assert again == {"matched": [], "skip_ai": False}
    assert await _bot_replies(db_session) == 1
    assert len(lead.metadata_json["notes"]) == 1

    # Closing the chat starts a fresh conversation: the rule may fire again next time.
    apply_status(lead, CLOSED, NOW + 2)
    apply_status(lead, OPEN, NOW + 3)
    lead.bot_paused_at = None
    await db_session.commit()
    third = await apply_chatbot_rules(
        db_session, project, lead, trigger="message_contains", text="refund", now_ms=NOW + 4
    )
    assert third["matched"] == ["refund1"]
    assert await _bot_replies(db_session) == 2


async def test_rule_stays_quiet_while_a_teammate_chats(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    project, lead = await _setup(db_session)
    lead.bot_paused_at = NOW - 60_000  # a teammate replied a minute ago
    lead.metadata_json = {"assigned_to": "priya"}
    await db_session.commit()
    res = await apply_chatbot_rules(
        db_session, project, lead, trigger="message_contains", text="refund", now_ms=NOW
    )
    assert res["matched"] == ["refund1"]
    assert res["skip_ai"] is False  # nothing interrupts the human conversation
    assert await _bot_replies(db_session) == 0
    assert lead.metadata_json["assigned_to"] == "priya"  # never taken from a teammate
    assert len(lead.metadata_json["notes"]) == 1  # the private note is still added
