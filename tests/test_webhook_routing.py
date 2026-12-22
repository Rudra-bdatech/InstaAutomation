"""Webhook events are routed to the project whose Instagram account received them."""

import time
from contextlib import asynccontextmanager
from typing import Any

import fakeredis.aioredis
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.flow import Flow
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.workers import tasks

GRAPH = {
    "nodes": [
        {"id": "t", "type": "trigger", "data": {}},
        {"id": "m", "type": "message", "data": {"text": "price list"}},
    ],
    "edges": [{"source": "t", "target": "m"}],
}


def dm(account_id: str, sender: str, text: str, mid: str) -> dict[str, Any]:
    return {
        "id": account_id,
        "messaging": [
            {
                "sender": {"id": sender},
                "recipient": {"id": account_id},
                "timestamp": int(time.time() * 1000),
                "message": {"mid": mid, "text": text},
            }
        ],
    }


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch, db_session: AsyncSession) -> list[tuple[str, str]]:
    """Use the test DB session and record (token, recipient) of every DM sent."""
    calls: list[tuple[str, str]] = []

    async def fake_send_dm(token: str, ig_user_id: str, recipient_id: str, text: str, **_: Any):
        calls.append((token, recipient_id))
        return f"mid-out-{len(calls)}"

    async def no_profile(token: str, user_id: str) -> None:
        return None

    @asynccontextmanager
    async def session():  # type: ignore[no-untyped-def]
        yield db_session

    monkeypatch.setattr("app.services.flow.engine.send_dm", fake_send_dm)
    monkeypatch.setattr(tasks, "fetch_profile", no_profile)
    monkeypatch.setattr(tasks, "AsyncSessionLocal", session)
    return calls


async def _projects(db: AsyncSession) -> tuple[Project, Project]:
    a = Project(name="A", ig_token="tokA", ig_user_id="acctA")
    b = Project(name="B", ig_token="tokB", ig_user_id="acctB", ig_page_id="pageB")
    db.add_all([a, b])
    await db.flush()
    for p in (a, b):
        db.add(
            Flow(
                project_id=p.id,
                name=f"{p.name} prices",
                trigger_type="dm_keyword",
                keyword="price",
                status="published",
                enabled=True,
                draft_graph=GRAPH,
                published_graph=GRAPH,
            )
        )
    await db.commit()
    return a, b


async def test_dm_runs_only_the_receiving_projects_flow(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, sent: list[Any]
) -> None:
    a, b = await _projects(db_session)

    payload = {"object": "instagram", "entry": [dm("acctB", "fan1", "price?", "m1")]}
    await tasks.process_webhook_payload({}, payload, int(time.time() * 1000))

    assert sent == [("tokB", "fan1")]
    leads = list(await db_session.scalars(select(Lead)))
    assert [(lead.project_id, lead.subscriber_id) for lead in leads] == [(b.id, "fan1")]
    roles = [(m.project_id, m.role) for m in await db_session.scalars(select(Message))]
    assert roles == [(b.id, "lead"), (b.id, "bot")]


async def test_same_person_messaging_two_projects_gets_two_contacts(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, sent: list[Any]
) -> None:
    a, b = await _projects(db_session)

    payload = {
        "object": "instagram",
        "entry": [dm("acctA", "fan1", "price", "m1"), dm("pageB", "fan1", "price", "m1")],
    }
    await tasks.process_webhook_payload({}, payload, int(time.time() * 1000))

    assert sent == [("tokA", "fan1"), ("tokB", "fan1")]
    leads = await db_session.scalars(select(Lead))
    assert {(lead.project_id, lead.subscriber_id) for lead in leads} == {
        (a.id, "fan1"),
        (b.id, "fan1"),
    }


async def test_unknown_account_is_logged_and_skipped(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, sent: list[Any]
) -> None:
    await _projects(db_session)

    payload = {"object": "instagram", "entry": [dm("stranger", "fan1", "price", "m1")]}
    await tasks.process_webhook_payload({}, payload, int(time.time() * 1000))

    assert sent == []
    assert list(await db_session.scalars(select(Lead))) == []
    errors = list(await db_session.scalars(select(ErrorLog)))
    assert [(e.kind, e.ref) for e in errors] == [("unknown_account", "stranger")]


async def test_button_payload_cannot_start_another_projects_flow(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, sent: list[Any]
) -> None:
    a, b = await _projects(db_session)
    flow_a = await db_session.scalar(select(Flow).where(Flow.project_id == a.id))
    assert flow_a is not None
    db_session.add(
        Lead(project_id=b.id, subscriber_id="fan1", last_inbound_at=int(time.time() * 1000))
    )
    await db_session.commit()

    postback = {
        "id": "acctB",
        "messaging": [
            {
                "sender": {"id": "fan1"},
                "recipient": {"id": "acctB"},
                "timestamp": int(time.time() * 1000),
                "postback": {"payload": f"FLOW:{flow_a.id}:t:next", "title": "Go"},
            }
        ],
    }
    await tasks.process_webhook_payload(
        {}, {"object": "instagram", "entry": [postback]}, int(time.time() * 1000)
    )

    assert sent == []


async def test_instagram_read_receipt_turns_the_ticks_blue(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, sent: list[Any]
) -> None:
    a, b = await _projects(db_session)
    now = int(time.time() * 1000)
    await tasks.process_webhook_payload(
        {}, {"object": "instagram", "entry": [dm("acctB", "fan1", "price?", "m1")]}, now
    )
    reply = await db_session.scalar(select(Message).where(Message.role == "bot"))
    assert reply is not None and reply.mid == "mid-out-1"

    def read(account: str, mid: str) -> dict[str, Any]:
        event = {
            "sender": {"id": "fan1"},
            "recipient": {"id": account},
            "timestamp": now + 5000,
            "read": {"mid": mid},
        }
        return {"object": "instagram", "entry": [{"id": account, "messaging": [event]}]}

    async def marks() -> dict[str, Any]:
        lead = await db_session.scalar(select(Lead).where(Lead.project_id == b.id))
        assert lead is not None
        await db_session.refresh(lead)
        meta = lead.metadata_json or {}
        return {k: meta.get(k) for k in ("visitor_delivered_at_ms", "visitor_seen_at_ms")}

    # Fan read the bot's reply: seen (and so delivered) up to that reply.
    await tasks.process_webhook_payload({}, read("acctB", "mid-out-1"), now)
    at = reply.created_at_ms
    assert await marks() == {"visitor_delivered_at_ms": at, "visitor_seen_at_ms": at}
    # The same read sent to another project's account changes nothing there or here.
    await tasks.process_webhook_payload({}, read("acctA", "mid-out-1"), now)
    assert await db_session.scalar(select(Lead).where(Lead.project_id == a.id)) is None
    assert await marks() == {"visitor_delivered_at_ms": at, "visitor_seen_at_ms": at}
