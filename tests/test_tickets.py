"""Tickets: the chatbot flow (solved? / raise a ticket), statuses, team presence, and the API."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.knowledge import BotMiss
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket
from app.services import tickets as svc
from app.services.bot import ticket_flow
from app.services.bot.engine import BotReply
from app.services.bot.respond import run_bot

SITE = "https://shop.example.com"
NOW = 1_800_000_000_000  # Friday 08:00 UTC = 13:30 IST


@pytest.fixture
async def shop(db_session: AsyncSession) -> Project:
    project = Project(name="Shop", widget_key="key123", widget_origins=[SITE], ai_enabled=True)
    db_session.add(project)
    await db_session.commit()
    return project


@pytest.fixture
def arq_pool(api_client: AsyncClient) -> MagicMock:
    pool = MagicMock()
    pool.enqueue_job = AsyncMock()
    transport: Any = api_client._transport
    transport.app.state.arq = pool
    return pool


async def _visitor(client: AsyncClient, text: str = "my order is late") -> str:
    session = await client.post(
        "/api/widget/key123/session", json={"token": None}, headers={"Origin": SITE}
    )
    token = str(session.json()["token"])
    resp = await client.post(
        "/api/widget/messages", json={"token": token, "text": text}, headers={"Origin": SITE}
    )
    assert resp.status_code == 200
    return token


async def _post(client: AsyncClient, path: str, body: dict[str, Any]) -> Any:
    return await client.post(path, json=body, headers={"Origin": SITE})


async def _bot_texts(db: AsyncSession) -> list[str]:
    rows = await db.scalars(select(Message).where(Message.role == "bot").order_by(Message.id))
    return [m.text for m in rows]


async def _lead(db: AsyncSession) -> Lead:
    lead = await db.scalar(select(Lead))
    assert lead is not None
    return lead


# --- chatbot flow ------------------------------------------------------------------------


async def test_web_answers_ask_if_solved_and_handoff_depends_on_team(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    lead = Lead(project_id=shop.id, subscriber_id="web:v1", channel="web")
    db_session.add(lead)
    await db_session.commit()
    answer = BotReply("answer", "We deliver in 3 days.", 0.9, "qa")
    handoff = BotReply("handoff", shop.handoff_message, 0.1, "handoff")

    with patch("app.services.bot.respond.answer", new=AsyncMock(return_value=answer)):
        await run_bot(db_session, shop, lead, "delivery time?", NOW)
    msg = await db_session.scalar(select(Message).order_by(Message.id.desc()))
    assert msg is not None and {"type": "actions", "kind": "solved"} in msg.attachments

    # Nobody has the Inbox open: offer a ticket (and keep offering it).
    with patch("app.services.bot.respond.answer", new=AsyncMock(return_value=handoff)):
        await run_bot(db_session, shop, lead, "refund for order 55?", NOW)
        await run_bot(db_session, shop, lead, "hello??", NOW)
    texts = await _bot_texts(db_session)
    assert texts[-2:] == [ticket_flow.AWAY_REPLY, ticket_flow.AWAY_REPLY]
    msg = await db_session.scalar(select(Message).order_by(Message.id.desc()))
    assert msg is not None and msg.attachments == [ticket_flow.RAISE_BUTTONS]

    # A teammate is online: hand over to live chat once.
    await svc.mark_online(shop.id, "conn1")
    lead.needs_human = False
    await db_session.commit()
    with patch("app.services.bot.respond.answer", new=AsyncMock(return_value=handoff)):
        await run_bot(db_session, shop, lead, "anyone?", NOW)
        await run_bot(db_session, shop, lead, "still there?", NOW)
    # The holding message once, then a short follow-up instead of silence (QA I-04).
    texts = await _bot_texts(db_session)
    assert texts[-2:] == [shop.handoff_message, ticket_flow.FOLLOWUP_REPLY]
    assert texts.count(shop.handoff_message) == 1


async def test_buttons_are_recorded_and_not_solved_offers_a_ticket(
    api_client: AsyncClient, db_session: AsyncSession, shop: Project, arq_pool: MagicMock
) -> None:
    token = await _visitor(api_client, "where is my refund")

    assert (
        await _post(api_client, "/api/widget/action", {"token": token, "action": "solved"})
    ).status_code == 200
    resp = await _post(api_client, "/api/widget/action", {"token": token, "action": "not_solved"})
    assert resp.status_code == 200

    texts = await _bot_texts(db_session)
    assert texts == [ticket_flow.SOLVED_REPLY, ticket_flow.AWAY_REPLY]
    leads_said = [
        m.text for m in await db_session.scalars(select(Message).where(Message.role == "lead"))
    ]
    assert leads_said == ["where is my refund", "Yes, that solved it", "No, I still need help"]
    misses = [m.question for m in await db_session.scalars(select(BotMiss))]
    assert misses == ["where is my refund"]  # the real question, not the button label
    assert (await _lead(db_session)).needs_human is True


async def test_raise_ticket_needs_email_and_phone_then_saves_them(
    api_client: AsyncClient, db_session: AsyncSession, shop: Project, arq_pool: MagicMock
) -> None:
    token = await _visitor(api_client, "my order 55 arrived broken")

    missing = await _post(api_client, "/api/widget/ticket", {"token": token, "email": "a@b.co"})
    assert missing.status_code == 400 and "phone" in missing.json()["detail"]
    bad = await _post(
        api_client,
        "/api/widget/ticket",
        {"token": token, "email": "a@b.co", "phone": "123", "video_url": None},
    )
    assert bad.status_code == 400
    bad_video = await _post(
        api_client,
        "/api/widget/ticket",
        {
            "token": token,
            "email": "a@b.co",
            "phone": "+91 98765 43210",
            "video_url": "javascript:x",
        },
    )
    assert bad_video.status_code == 400

    ok = await _post(
        api_client,
        "/api/widget/ticket",
        {
            "token": token,
            "email": "Asha@Example.com",
            "phone": "+91 98765-43210",
            "video_url": "https://www.loom.com/share/abc",
        },
    )
    assert ok.status_code == 200
    number = ok.json()["ticket"]["number"]
    ticket = await db_session.scalar(select(Ticket))
    assert ticket is not None and number == f"TKT-{ticket.id}"
    assert (ticket.subject, ticket.status, ticket.source) == (
        "my order 55 arrived broken",
        "open",
        "customer",
    )
    assert (ticket.contact_email, ticket.contact_phone) == ("asha@example.com", "+919876543210")
    assert ticket.video_url == "https://www.loom.com/share/abc"
    assert ticket.due_at_ms - ticket.created_at_ms == 24 * svc.HOUR_MS
    lead = await _lead(db_session)
    assert lead.email == "asha@example.com" and lead.metadata_json["phone"] == "+919876543210"
    assert (await _bot_texts(db_session))[-1] == (
        f"Ticket #{number} raised. Our team will reply within 24 hours."
    )

    # Known details aren't asked again, and a second ticket isn't opened.
    session = await _post(api_client, "/api/widget/key123/session", {"token": token})
    data = session.json()
    assert (data["known_email"], data["known_phone"], data["ticket"]["number"]) == (
        True,
        True,
        number,
    )
    again = await _post(api_client, "/api/widget/ticket", {"token": token})
    assert again.json()["existing"] is True
    assert len(list(await db_session.scalars(select(Ticket)))) == 1


# --- statuses ------------------------------------------------------------------------------


async def _ticket(db: AsyncSession, project: Project, sub: str = "web:x") -> Ticket:
    lead = Lead(project_id=project.id, subscriber_id=sub, channel="web", email="c@d.co")
    db.add(lead)
    await db.commit()
    return await svc.create_ticket(
        db, project, lead, subject="late order", source="agent", actor="agent:admin", at_ms=NOW
    )


async def test_status_rules_reopen_and_auto_close(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    ticket = await _ticket(db_session, shop)

    await svc.set_status(db_session, ticket, svc.PENDING, "agent:admin", NOW + 1)
    changed = await svc.on_customer_message(db_session, shop.id, "web:x", NOW + 2)
    assert changed is ticket and ticket.status == svc.OPEN

    await svc.set_status(db_session, ticket, svc.RESOLVED, "agent:admin", NOW + 3)
    lead = await _lead(db_session)
    assert lead.conversation_status == "closed"  # resolving closes the chat

    await svc.on_customer_message(db_session, shop.id, "web:x", NOW + 4)
    await db_session.commit()
    assert (ticket.status, ticket.reopened_count) == (svc.OPEN, 1)

    await svc.set_status(db_session, ticket, svc.RESOLVED, "agent:admin", NOW + 5)
    assert await svc.close_resolved(db_session, NOW + 5 + 2 * svc.DAY_MS) == 0
    assert await svc.close_resolved(db_session, NOW + 5 + 3 * svc.DAY_MS) == 1
    assert ticket.status == svc.CLOSED_TICKET
    # After Closed, a new message doesn't reopen it; the bot can raise a new ticket.
    assert await svc.on_customer_message(db_session, shop.id, "web:x", NOW + 9 * svc.DAY_MS) is None


async def test_first_response_and_working_hours(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    ticket = await _ticket(db_session, shop)
    await svc.on_agent_reply(db_session, shop.id, "web:x", NOW + 60_000)
    assert ticket.first_response_at_ms == NOW + 60_000

    await svc.mark_online(shop.id, "c1")
    assert await svc.team_live(shop, NOW) is True
    shop.ticket_settings = svc.clean_settings(
        {"hours_enabled": True, "days": [0, 1, 2, 3, 4], "start": "10:00", "end": "12:00"}
    )
    assert svc.within_working_hours(shop, NOW) is False  # 13:00 IST, after hours
    assert await svc.team_live(shop, NOW) is False
    shop.ticket_settings = {**shop.ticket_settings, "end": "19:00"}
    assert await svc.team_live(shop, NOW) is True
    await svc.mark_offline(shop.id, "c1")
    assert await svc.team_live(shop, NOW) is False
    with pytest.raises(ValueError):
        svc.clean_settings({"start": "19:00", "end": "10:00"})


# --- team API ------------------------------------------------------------------------------


@pytest.fixture
async def admin(api_client: AsyncClient, shop: Project) -> AsyncClient:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(shop.id)
    return api_client


async def test_team_api_create_list_resolve_and_isolation(
    admin: AsyncClient, db_session: AsyncSession, shop: Project
) -> None:
    db_session.add(
        Lead(project_id=shop.id, subscriber_id="web:z", channel="web", first_name="Ravi")
    )
    await db_session.commit()

    created = await admin.post(
        "/api/tickets", json={"subscriber_id": "web:z", "subject": "Payment failed"}
    )
    assert created.status_code == 201
    tid = created.json()["id"]
    dup = await admin.post("/api/tickets", json={"subscriber_id": "web:z", "subject": "again"})
    assert dup.status_code == 409

    found = (await admin.get("/api/tickets", params={"q": f"#TKT-{tid}"})).json()
    assert [t["id"] for t in found] == [tid] and found[0]["contact"]["name"] == "Ravi"
    assert (await admin.get("/api/tickets", params={"q": "ravi"})).json()[0]["id"] == tid

    assert (
        await admin.patch(f"/api/tickets/{tid}", json={"category": "payment"})
    ).status_code == 200
    resolved = await admin.patch(f"/api/tickets/{tid}", json={"status": "resolved"})
    assert resolved.json()["status"] == "resolved"
    await admin.post(f"/api/tickets/{tid}/notes", json={"text": "Refunded via UPI"})
    detail = (await admin.get(f"/api/tickets/{tid}")).json()
    assert [e["kind"] for e in detail["events"]] == ["created", "category", "status", "note"]
    assert (await admin.get("/api/tickets", params={"status": "active"})).json() == []

    other = Project(name="Other", widget_key="k2")
    db_session.add(other)
    await db_session.commit()
    admin.headers["X-Project-Id"] = str(other.id)
    assert (await admin.get(f"/api/tickets/{tid}")).status_code == 404
    assert (await admin.get("/api/tickets")).json() == []


async def test_solved_answers_feed_the_health_card(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    from app.models.knowledge import BotReplyLog
    from app.services.bot.health import bot_health

    lead = Lead(project_id=shop.id, subscriber_id="web:h", channel="web")
    db_session.add(lead)
    await db_session.commit()
    answer = BotReply("answer", "We deliver in 3 days.", 0.9, "qa")
    with patch("app.services.bot.respond.answer", new=AsyncMock(return_value=answer)):
        await run_bot(db_session, shop, lead, "delivery time?", NOW)
        await ticket_flow.handle_action(db_session, shop, lead, "solved", NOW)
        await ticket_flow.handle_action(db_session, shop, lead, "not_solved", NOW)  # same answer
        await run_bot(db_session, shop, lead, "cod available?", NOW)
        await ticket_flow.handle_action(db_session, shop, lead, "not_solved", NOW)
        await run_bot(db_session, shop, lead, "returns?", NOW)  # no button pressed

    logs = (await db_session.scalars(select(BotReplyLog).order_by(BotReplyLog.id))).all()
    assert [log.feedback for log in logs] == ["solved", "not_solved", None]
    h = await bot_health(db_session, shop, NOW + 1)
    assert (h["solved"], h["not_solved"], h["solved_rate"]) == (1, 1, 50)


async def test_teammate_ticket_runs_ticket_raised_rules(
    admin: AsyncClient, db_session: AsyncSession, shop: Project
) -> None:
    from app.models.lead import LeadTag
    from app.services.chatbot_rules import clean_chatbot_rules

    shop.widget_settings = {
        "chatbot_rules": clean_chatbot_rules(
            [
                {
                    "id": "onticket",
                    "name": "Ticket follow-up",
                    "trigger": "ticket_raised",
                    "add_tag": "ticket",
                    "internal_note": "Check the order history",
                }
            ]
        )
    }
    db_session.add(Lead(project_id=shop.id, subscriber_id="web:t", channel="web"))
    await db_session.commit()

    created = await admin.post(
        "/api/tickets", json={"subscriber_id": "web:t", "subject": "Refund follow-up"}
    )
    assert created.status_code == 201

    shop_id = shop.id
    db_session.expire_all()
    lead = await db_session.get(Lead, (shop_id, "web:t"))
    assert lead is not None
    notes = [n["text"] for n in (lead.metadata_json or {}).get("notes", [])]
    assert notes == ["Check the order history"]
    tags = (
        await db_session.scalars(select(LeadTag.tag).where(LeadTag.subscriber_id == "web:t"))
    ).all()
    assert list(tags) == ["ticket"]


async def test_closed_team_says_when_it_is_back(
    api_client: AsyncClient, shop: Project, db_session: AsyncSession
) -> None:
    hour = 3_600_000
    day = 24 * hour
    midnight = NOW - 13 * hour - hour // 2  # Friday 00:00 in India

    def back(at: int, **hours: Any) -> int | None:
        shop.ticket_settings = {
            "hours_enabled": True, "days": [0, 1, 2, 3, 4], "start": "10:00", "end": "19:00",
            "tz_offset_minutes": 330, **hours,
        }  # fmt: skip
        return svc.next_open_ms(shop, at)

    assert back(midnight + 9 * hour) == midnight + 10 * hour  # early: today
    assert back(midnight + 10 * hour) is None  # just opened
    assert back(midnight + 19 * hour) == midnight + 3 * day + 10 * hour  # Friday evening: Monday
    assert back(midnight + 19 * hour, days=[4, 5]) == midnight + day + 10 * hour  # tomorrow
    assert back(midnight + 19 * hour, days=[4]) == midnight + 7 * day + 10 * hour  # next Friday
    assert back(midnight + 20 * hour, start="09:30") == midnight + 3 * day + 9 * hour + hour // 2
    # The team's own days count, not UTC's: 02:00 Saturday in India is still Friday in UTC.
    assert back(midnight + 26 * hour, days=[5]) == midnight + day + 10 * hour
    assert back(midnight, days=[]) is None  # never open: nothing to promise
    assert back(midnight, hours_enabled=False) is None

    # The chatbot is told; a team that already wrote its own away text keeps it until it switches.
    headers = {"Origin": SITE}

    async def config() -> dict[str, Any]:
        return dict((await api_client.get("/api/widget/key123/config", headers=headers)).json())

    shop.ticket_settings = {**svc.DEFAULT_SETTINGS, "hours_enabled": True, "days": []}
    shop.widget_settings = {}
    await db_session.commit()
    assert (await config())["back_time"] is True
    assert (await config())["back_at_ms"] is None
    shop.widget_settings = {"away_text": "Call us on Monday"}
    await db_session.commit()
    assert (await config())["back_time"] is False
    shop.widget_settings = {"away_text": "Call us on Monday", "back_time": True}
    await db_session.commit()
    assert (await config())["back_time"] is True
    with patch("app.services.tickets.within_working_hours", return_value=False):
        shop.ticket_settings = {**svc.DEFAULT_SETTINGS, "hours_enabled": True}
        await db_session.commit()
        presence = (await api_client.get("/api/widget/key123/presence", headers=headers)).json()
    assert presence["team_live"] is False
    assert presence["back_at_ms"] > 0
