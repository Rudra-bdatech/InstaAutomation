"""Tickets Phase B: the customer hears about resolves, rates, reopens, and asks for status."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket, TicketEvent
from app.services import tickets as svc
from app.services.bot import ticket_flow
from app.services.bot.respond import run_bot

SITE = "https://shop.example.com"
NOW = 1_800_000_000_000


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


@pytest.fixture
async def admin(api_client: AsyncClient, shop: Project) -> AsyncClient:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(shop.id)
    return api_client


async def _post(client: AsyncClient, path: str, body: dict[str, Any]) -> Any:
    return await client.post(path, json=body, headers={"Origin": SITE})


async def _visitor_with_ticket(client: AsyncClient, db: AsyncSession) -> tuple[str, Ticket]:
    session = await _post(client, "/api/widget/key123/session", {"token": None})
    token = str(session.json()["token"])
    await _post(client, "/api/widget/messages", {"token": token, "text": "my parcel is damaged"})
    resp = await _post(
        client,
        "/api/widget/ticket",
        {"token": token, "email": "v@example.com", "phone": "+919876543210"},
    )
    assert resp.status_code == 200
    ticket = await db.scalar(select(Ticket).order_by(Ticket.id.desc()))
    assert ticket is not None
    return token, ticket


async def _bot_texts(db: AsyncSession) -> list[str]:
    rows = await db.scalars(select(Message).where(Message.role == "bot").order_by(Message.id))
    return [m.text for m in rows]


async def test_resolve_tells_customer_rate_and_reopen(
    admin: AsyncClient, db_session: AsyncSession, arq_pool: MagicMock
) -> None:
    token, ticket = await _visitor_with_ticket(admin, db_session)
    number = svc.display_id(ticket)

    # Can't rate before it's resolved.
    early = await _post(admin, "/api/widget/rate", {"token": token, "ticket": number, "rating": 5})
    assert early.status_code == 400

    await admin.patch(f"/api/tickets/{ticket.id}", json={"status": "resolved"})
    resolved_msg = await db_session.scalar(select(Message).order_by(Message.id.desc()))
    assert resolved_msg is not None and resolved_msg.text == ticket_flow.resolved_reply(ticket)
    assert {"type": "actions", "kind": "rate", "ticket": number} in resolved_msg.attachments

    session = (await _post(admin, "/api/widget/key123/session", {"token": token})).json()
    assert session["last_ticket"]["can_reopen"] is True
    assert session["conversation_status"] == "closed"

    rated = await _post(
        admin,
        "/api/widget/rate",
        {"token": token, "ticket": number, "rating": 4, "comment": "Quick fix, thanks"},
    )
    assert rated.status_code == 200
    await db_session.refresh(ticket)
    assert (ticket.rating, ticket.rating_comment) == (4, "Quick fix, thanks")
    texts = await _bot_texts(db_session)
    assert texts[-1] == "Thanks for your feedback! 🙏"
    said = await db_session.scalar(
        select(Message.text).where(Message.role == "lead").order_by(Message.id.desc())
    )
    assert said == "Rated ⭐⭐⭐⭐ (4/5): Quick fix, thanks"

    # Someone else's token can't touch this ticket.
    other = (await _post(admin, "/api/widget/key123/session", {"token": None})).json()["token"]
    await _post(admin, "/api/widget/messages", {"token": other, "text": "hi"})
    stranger = await _post(admin, "/api/widget/reopen", {"token": other, "ticket": number})
    assert stranger.status_code == 400

    reopened = await _post(admin, "/api/widget/reopen", {"token": token, "ticket": number})
    assert reopened.status_code == 200
    await db_session.refresh(ticket)
    assert (ticket.status, ticket.reopened_count) == ("open", 1)
    assert ticket.first_response_at_ms is None and ticket.resolved_at_ms is None
    assert (await _bot_texts(db_session))[-1] == ticket_flow.reopened_reply(ticket)
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == ticket.subscriber_id))
    assert lead is not None and lead.conversation_status == "open"


async def test_reopen_only_within_three_days(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    lead = Lead(project_id=shop.id, subscriber_id="web:r", channel="web", email="r@x.co")
    db_session.add(lead)
    await db_session.commit()
    ticket = await svc.create_ticket(
        db_session, shop, lead, subject="late", source="agent", actor="agent:a", at_ms=NOW
    )
    await svc.set_status(db_session, ticket, svc.RESOLVED, "agent:a", NOW)
    with pytest.raises(ticket_flow.TicketFormError):
        await ticket_flow.reopen_by_customer(
            db_session, shop, lead, svc.display_id(ticket), NOW + 3 * svc.DAY_MS
        )


async def test_bot_answers_ticket_status_from_the_database(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    lead = Lead(project_id=shop.id, subscriber_id="web:s", channel="web", email="s@x.co")
    db_session.add(lead)
    await db_session.commit()

    with patch("app.services.bot.respond.answer", new=AsyncMock(return_value=None)) as engine:
        await run_bot(db_session, shop, lead, "what's the status of my ticket?", NOW)
        ticket = await svc.create_ticket(
            db_session, shop, lead, subject="late", source="agent", actor="agent:a", at_ms=NOW
        )
        await run_bot(db_session, shop, lead, "where is my ticket", NOW + 1000)
        await run_bot(db_session, shop, lead, f"any update on TKT-{ticket.id}?", NOW + 2000)
        await run_bot(db_session, shop, lead, "TKT-999999 status", NOW + 3000)
        engine.assert_not_awaited()  # all answered without the AI

    texts = await _bot_texts(db_session)
    assert texts[0].startswith("You don't have any tickets")
    due = svc.local_time(shop, ticket.due_at_ms)
    assert texts[1] == f"Ticket #TKT-{ticket.id} is open. Our team will reply by {due}."
    assert texts[2] == texts[1]
    assert texts[3].startswith("I couldn't find ticket #TKT-999999")
    assert svc.local_time(shop, NOW) == "Fri 1:30 PM"


async def test_your_tickets_lists_all_of_a_visitors_chats(
    api_client: AsyncClient, db_session: AsyncSession, shop: Project, arq_pool: MagicMock
) -> None:
    token1, t1 = await _visitor_with_ticket(api_client, db_session)
    token2, t2 = await _visitor_with_ticket(api_client, db_session)
    resp = await _post(api_client, "/api/widget/tickets", {"tokens": [token1, token2, "forged"]})
    tickets = resp.json()["tickets"]
    assert [(t["number"], t["token"]) for t in tickets] == [
        (svc.display_id(t2), token2),
        (svc.display_id(t1), token1),
    ]
    assert tickets[0]["subject"] == "my parcel is damaged"


async def test_instagram_resolve_outside_24h_is_logged_not_sent(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    shop.ig_token, shop.ig_user_id = "tok", "me"
    lead = Lead(project_id=shop.id, subscriber_id="ig1", channel="instagram", last_inbound_at=NOW)
    db_session.add(lead)
    await db_session.commit()
    ticket = await svc.create_ticket(
        db_session, shop, lead, subject="refund", source="agent", actor="agent:a", at_ms=NOW
    )
    later = NOW + 2 * svc.DAY_MS
    await svc.set_status(db_session, ticket, svc.RESOLVED, "agent:a", later)
    with patch("app.services.bot.respond.send_dm", new=AsyncMock()) as send:
        await ticket_flow.notify_status(db_session, shop, ticket, svc.OPEN, later)
        send.assert_not_awaited()
    kinds = [e.kind for e in await db_session.scalars(select(TicketEvent))]
    assert "not_sent" in kinds
