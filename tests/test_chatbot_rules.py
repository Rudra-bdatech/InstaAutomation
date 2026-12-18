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


async def test_rule_gives_the_chat_to_a_team(db_session: AsyncSession, fake_redis: Any) -> None:
    from app.models.inbox_team import InboxTeam
    from app.models.notification import Notification
    from app.models.team import ProjectMember, TeamUser
    from app.services.chatbot_rules import clean_chatbot_rules

    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    # Bells only go to people who can open the project.
    for name in ("priya", "udayan"):
        person = TeamUser(username=name, display_name=name.title(), password_hash="x")
        db_session.add(person)
        await db_session.flush()
        db_session.add(ProjectMember(project_id=project.id, user_id=person.id))
    billing = InboxTeam(
        project_id=project.id, name="Billing", members=["priya", "udayan"], created_at_ms=NOW
    )
    db_session.add(billing)
    await db_session.flush()
    only_team = {"assign_to": "", "hand_off": False, "auto_reply": "", "internal_note": ""}
    project.widget_settings = {
        "chatbot_rules": clean_chatbot_rules([_rule(assign_team=billing.id, **only_team)])
    }
    lead = Lead(project_id=project.id, subscriber_id="web:1", channel="web")
    other = Lead(
        project_id=project.id,
        subscriber_id="web:2",
        channel="web",
        metadata_json={"team_id": 999},  # already with another team
    )
    db_session.add_all([lead, other])
    await db_session.commit()
    assert project.widget_settings["chatbot_rules"][0]["assign_team"] == billing.id

    await apply_chatbot_rules(
        db_session, project, lead, trigger="message_contains", text="refund", now_ms=NOW
    )
    assert lead.metadata_json["team_id"] == billing.id
    bells = (await db_session.scalars(select(Notification))).all()
    assert sorted(b.username for b in bells) == ["priya", "udayan"]
    assert bells[0].title == "Rule “Refund requests” sent a chat to Billing"

    # A chat that already has a team keeps it.
    await apply_chatbot_rules(
        db_session, project, other, trigger="message_contains", text="refund", now_ms=NOW
    )
    assert other.metadata_json["team_id"] == 999


def test_a_deleted_or_bad_team_is_ignored() -> None:
    from app.services.chatbot_rules import clean_chatbot_rules

    only_team = {"assign_to": "", "hand_off": False, "auto_reply": "", "internal_note": ""}
    assert clean_chatbot_rules([_rule(assign_team="abc", **only_team)]) == []
    kept = clean_chatbot_rules([_rule(assign_team=None)])
    assert kept[0]["assign_team"] is None


async def test_rule_runs_only_on_its_channel(db_session: AsyncSession, fake_redis: Any) -> None:
    from app.services.chatbot_rules import clean_chatbot_rules

    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    note_only = {"assign_to": "", "hand_off": False, "auto_reply": ""}
    project.widget_settings = {
        "chatbot_rules": clean_chatbot_rules(
            [
                _rule(id="webonly", name="Chat refunds", channel="web", **note_only),
                _rule(id="emailonly", name="Email refunds", channel="email", **note_only),
                _rule(id="both", name="All refunds", **note_only),
            ]
        )
    }
    web = Lead(project_id=project.id, subscriber_id="web:1", channel="web")
    mail = Lead(project_id=project.id, subscriber_id="email:a@b.c", channel="email")
    db_session.add_all([web, mail])
    await db_session.commit()

    on_web = await apply_chatbot_rules(
        db_session, project, web, trigger="message_contains", text="refund", now_ms=NOW
    )
    on_email = await apply_chatbot_rules(
        db_session, project, mail, trigger="message_contains", text="refund", now_ms=NOW
    )
    assert on_web["matched"] == ["webonly", "both"]
    assert on_email["matched"] == ["emailonly", "both"]


def test_channel_defaults_to_both() -> None:
    from app.services.chatbot_rules import clean_chatbot_rules

    assert clean_chatbot_rules([_rule()])[0]["channel"] == "both"
    assert clean_chatbot_rules([_rule(channel="instagram")])[0]["channel"] == "both"
    assert clean_chatbot_rules([_rule(channel="email")])[0]["channel"] == "email"


async def test_rule_stats_count_each_firing(db_session: AsyncSession, fake_redis: Any) -> None:
    from app.services.chatbot_rules import DAY_MS, rule_stats

    project, lead = await _setup(db_session)
    await apply_chatbot_rules(
        db_session, project, lead, trigger="message_contains", text="refund", now_ms=NOW
    )
    other = Lead(project_id=project.id, subscriber_id="web:2", channel="web")
    old = Lead(project_id=project.id, subscriber_id="web:3", channel="web")
    db_session.add_all([other, old])
    await db_session.commit()
    later = NOW + 60_000
    await apply_chatbot_rules(
        db_session, project, other, trigger="message_contains", text="refund", now_ms=later
    )
    # A firing 40 days ago counts for "last fired" history but not the 30-day total.
    await apply_chatbot_rules(
        db_session,
        project,
        old,
        trigger="message_contains",
        text="refund",
        now_ms=NOW - 40 * DAY_MS,
    )
    stats = await rule_stats(db_session, project.id, later)
    assert stats == {"refund1": {"fires_30d": 2, "last_at_ms": later}}
    # A message that doesn't match doesn't count.
    await apply_chatbot_rules(
        db_session, project, lead, trigger="message_contains", text="hello", now_ms=later
    )
    assert (await rule_stats(db_session, project.id, later))["refund1"]["fires_30d"] == 2


async def test_stats_endpoint_is_for_admins(api_client: Any, db_session: AsyncSession) -> None:
    from app.core.config import get_settings

    project = Project(name="Shop")
    db_session.add(project)
    await db_session.commit()
    assert (
        await api_client.get(f"/api/projects/{project.id}/chatbot-rule-stats")
    ).status_code == 401
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    res = await api_client.get(f"/api/projects/{project.id}/chatbot-rule-stats")
    assert res.status_code == 200 and res.json() == {}


async def test_chatbot_rules_api_roundtrip_and_drops_actionless(
    api_client: Any, db_session: AsyncSession
) -> None:
    from app.core.config import get_settings

    project = Project(name="Shop")
    db_session.add(project)
    await db_session.commit()
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    res = await api_client.patch(
        f"/api/projects/{project.id}",
        json={
            "widget_settings": {
                "chatbot_rules": [
                    _rule(id="keep1"),
                    _rule(
                        id="drop_no_action",
                        add_tag="",
                        assign_to="",
                        assign_team=None,
                        auto_reply="",
                        internal_note="",
                        hand_off=False,
                    ),
                    _rule(id="drop_no_kw", keywords=""),
                ]
            }
        },
    )
    assert res.status_code == 200
    saved_rules = res.json()["widget_settings"]["chatbot_rules"]
    assert [r["id"] for r in saved_rules] == ["keep1"]


async def test_first_message_and_ticket_raised_triggers(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    project = Project(
        name="Shop",
        widget_settings={
            "chatbot_rules": [
                _rule(
                    id="first1",
                    trigger="first_message",
                    keywords="",
                    add_tag="new-visitor",
                    assign_to="",
                    hand_off=False,
                    auto_reply="",
                    internal_note="",
                ),
                _rule(
                    id="ticket1",
                    trigger="ticket_raised",
                    keywords="",
                    add_tag="ticket",
                    assign_to="",
                    hand_off=False,
                    auto_reply="",
                    internal_note="Ticket created",
                ),
            ]
        },
    )
    db_session.add(project)
    await db_session.flush()
    lead = Lead(project_id=project.id, subscriber_id="web:1", channel="web")
    db_session.add(lead)
    await db_session.commit()

    r1 = await apply_chatbot_rules(
        db_session, project, lead, trigger="first_message", text="hi", now_ms=NOW
    )
    assert r1 == {"matched": ["first1"], "skip_ai": False}
    r2 = await apply_chatbot_rules(
        db_session, project, lead, trigger="ticket_raised", text="", now_ms=NOW + 1
    )
    assert r2 == {"matched": ["ticket1"], "skip_ai": False}
    assert len(lead.metadata_json["notes"]) == 1
