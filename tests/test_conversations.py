"""Conversation status: open, snoozed, closed, and what reopens a conversation."""

import json
import time
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import fakeredis.aioredis
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import inbox_lead_channel
from app.models.lead import Lead
from app.models.project import Project
from app.services.conversations import wake_snoozed

SITE = "https://shop.example.com"


@pytest.fixture
async def setup(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> tuple[AsyncClient, Project, Lead]:
    project = Project(name="Shop", widget_key="key123", widget_origins=[SITE])
    db_session.add(project)
    await db_session.flush()
    lead = Lead(
        project_id=project.id,
        subscriber_id="web:v1",
        channel="web",
        needs_human=True,
        last_inbound_at=int(time.time() * 1000),
    )
    db_session.add(lead)
    await db_session.commit()

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    pool = MagicMock()
    pool.enqueue_job = AsyncMock()
    transport: Any = api_client._transport
    transport.app.state.arq = pool
    return api_client, project, lead


async def _status(client: AsyncClient, status: str, until: int | None = None) -> Any:
    return await client.post(
        "/api/inbox/threads/web:v1/status", json={"status": status, "snoozed_until": until}
    )


async def test_close_then_visitor_message_reopens(
    setup: tuple[AsyncClient, Project, Lead], db_session: AsyncSession
) -> None:
    client, project, lead = setup

    resp = await _status(client, "closed")
    assert resp.json()["conversation_status"] == "closed"
    await db_session.refresh(lead)
    assert lead.conversation_status == "closed" and lead.closed_at and lead.needs_human is False

    threads = (await client.get("/api/inbox/threads")).json()
    assert threads[0]["conversation_status"] == "closed"

    # The widget learns the conversation is closed when it loads.
    from app.core.security import WidgetVisitor, create_widget_token

    token = create_widget_token(WidgetVisitor(project.id, "v1"))
    session = await client.post(
        "/api/widget/key123/session", json={"token": token}, headers={"Origin": SITE}
    )
    assert session.json()["conversation_status"] == "closed"

    # The visitor writes again: the conversation is open again.
    sent = await client.post(
        "/api/widget/messages",
        json={"token": token, "text": "one more question"},
        headers={"Origin": SITE},
    )
    assert sent.status_code == 200
    await db_session.refresh(lead)
    assert lead.conversation_status == "open" and lead.closed_at is None


async def test_snooze_needs_a_future_time_and_wakes_up(
    setup: tuple[AsyncClient, Project, Lead], db_session: AsyncSession
) -> None:
    client, _, lead = setup
    now = int(time.time() * 1000)

    assert (await _status(client, "snoozed")).status_code == 400
    assert (await _status(client, "snoozed", now - 1000)).status_code == 400
    assert (await _status(client, "snoozed", now + 200 * 24 * 3600 * 1000)).status_code == 400
    assert (await _status(client, "nonsense")).status_code == 400

    resp = await _status(client, "snoozed", now + 3600 * 1000)
    assert resp.json() == {"conversation_status": "snoozed", "snoozed_until": now + 3600 * 1000}

    # Not due yet: stays snoozed. Due: back to open.
    assert await wake_snoozed(db_session, now) == 0
    assert await wake_snoozed(db_session, now + 3600 * 1000) == 1
    await db_session.refresh(lead)
    assert lead.conversation_status == "open" and lead.snoozed_until is None


async def test_agent_reply_reopens_a_closed_conversation(
    setup: tuple[AsyncClient, Project, Lead], db_session: AsyncSession
) -> None:
    client, _, lead = setup
    await _status(client, "closed")

    resp = await client.post("/api/inbox/threads/web:v1/reply", json={"text": "Following up!"})

    assert resp.status_code == 200
    await db_session.refresh(lead)
    assert lead.conversation_status == "open"


async def test_status_change_reaches_the_visitors_widget(
    setup: tuple[AsyncClient, Project, Lead], fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    client, project, _ = setup
    pubsub = fake_redis.pubsub()
    await pubsub.subscribe(inbox_lead_channel(project.id, "web:v1"))
    await pubsub.get_message(timeout=1)  # subscription confirmation

    await _status(client, "closed")

    message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1)
    assert message is not None
    event = json.loads(message["data"])
    assert event["type"] == "conversation.status" and event["data"]["status"] == "closed"
    await pubsub.aclose()


async def test_delete_conversation_removes_it_and_tells_the_widget(
    setup: tuple[AsyncClient, Project, Lead],
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    from sqlalchemy import select

    from app.models.message import Message

    client, project, _ = setup
    db_session.add(
        Message(
            project_id=project.id, subscriber_id="web:v1", role="lead", text="hi", created_at_ms=1
        )
    )
    await db_session.commit()
    pubsub = fake_redis.pubsub()
    await pubsub.subscribe(inbox_lead_channel(project.id, "web:v1"))
    await pubsub.get_message(timeout=1)

    resp = await client.delete("/api/inbox/threads/web:v1")

    assert resp.status_code == 204
    db_session.expire_all()
    assert list(await db_session.scalars(select(Lead))) == []
    assert list(await db_session.scalars(select(Message))) == []
    event = json.loads(
        (await pubsub.get_message(ignore_subscribe_messages=True, timeout=1))["data"]
    )
    assert event["type"] == "conversation.deleted"
    assert (await client.delete("/api/inbox/threads/web:v1")).status_code == 404
    await pubsub.aclose()


async def test_blocked_contact_gets_no_bot_and_stays_out_of_open(
    setup: tuple[AsyncClient, Project, Lead], db_session: AsyncSession
) -> None:
    from app.core.security import WidgetVisitor, create_widget_token

    client, project, lead = setup
    await _status(client, "closed")
    resp = await client.post("/api/inbox/threads/web:v1/block", json={"blocked": True})
    assert resp.json() == {"status": "blocked"}
    assert (await client.post("/api/inbox/threads/web:v1/toggle-pause")).status_code == 400

    token = create_widget_token(WidgetVisitor(project.id, "v1"))
    transport: Any = client._transport
    pool = transport.app.state.arq
    pool.enqueue_job.reset_mock()
    await client.post(
        "/api/widget/messages", json={"token": token, "text": "spam spam"}, headers={"Origin": SITE}
    )

    pool.enqueue_job.assert_not_called()  # no bot reply
    await db_session.refresh(lead)
    assert lead.conversation_status == "closed"  # a blocked contact doesn't reopen

    resp = await client.post("/api/inbox/threads/web:v1/block", json={"blocked": False})
    assert resp.json() == {"status": "active"}


async def test_bot_pause_after_teammate_reply_is_shown_and_can_be_ended(
    setup: tuple[AsyncClient, Project, Lead], db_session: AsyncSession
) -> None:
    client, _, lead = setup
    before = (await client.get("/api/inbox/threads/web:v1")).json()["lead"]
    assert before["bot_paused_until"] is None

    await client.post(
        "/api/inbox/threads/web:v1/reply", json={"text": "Hi, I'm Asha from the team"}
    )
    paused = (await client.get("/api/inbox/threads/web:v1")).json()["lead"]["bot_paused_until"]
    assert paused and paused > int(time.time() * 1000) + 23 * 3600 * 1000

    assert (await client.post("/api/inbox/threads/web:v1/resume-bot")).status_code == 200
    assert (await client.get("/api/inbox/threads/web:v1")).json()["lead"][
        "bot_paused_until"
    ] is None
    await db_session.refresh(lead)
    assert lead.bot_paused_at is None
