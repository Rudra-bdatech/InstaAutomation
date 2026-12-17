"""Schedule send: email replies written now that go out later, through the normal send path."""

import time
from typing import Any
from unittest.mock import AsyncMock, patch

import fakeredis.aioredis
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.inbox_scheduled import send_due_replies
from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.scheduled_reply import FAILED, ScheduledReply
from app.services import email_channel as mail
from app.services import email_inbox
from tests.test_email_channel import _project, _raw

THREAD = "/api/inbox/threads/email:asha@gmail.com"


async def _setup(api_client: AsyncClient, db: AsyncSession) -> Any:
    p = await _project(db)
    parsed = mail.parse_email(_raw())
    assert parsed is not None
    await email_inbox.import_email(db, p, parsed, bot_on=False)
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(p.id)
    return p


def _soon(minutes: int = 5) -> int:
    return int(time.time() * 1000) + minutes * 60_000


async def test_scheduled_reply_waits_then_goes_out_like_a_normal_reply(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    await _setup(api_client, db_session)
    r = await api_client.post(
        f"{THREAD}/scheduled",
        json={"text": "Your refund is on its way.", "send_at_ms": _soon(), "bcc": ["Boss@Shop.in"]},
    )
    assert r.status_code == 200, r.text
    thread = (await api_client.get(THREAD)).json()
    assert [s["text"] for s in thread["scheduled"]] == ["Your refund is on its way."]
    assert thread["scheduled"][0]["bcc"] == ["boss@shop.in"]

    sent: list[Any] = []
    with patch.object(mail, "send", new=AsyncMock(side_effect=lambda cfg, msg: sent.append(msg))):
        # Not yet due: nothing is sent.
        assert await send_due_replies(db_session, int(time.time() * 1000)) == 0
        assert await send_due_replies(db_session, _soon(6)) == 1
        # Already sent: a second run does nothing.
        assert await send_due_replies(db_session, _soon(7)) == 0
    assert len(sent) == 1 and sent[0]["Bcc"] == "boss@shop.in"
    assert "Your refund is on its way." in sent[0].get_body(("plain",)).get_content()
    msgs = (await db_session.scalars(select(Message).where(Message.role == "agent"))).all()
    assert [m.text for m in msgs] == ["Your refund is on its way."]
    lead = await db_session.scalar(select(Lead).where(Lead.channel == "email"))
    assert lead is not None and lead.bot_paused_at  # same as a normal reply
    assert (await api_client.get(THREAD)).json()["scheduled"] == []


async def test_cancel_send_now_and_failures(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    await _setup(api_client, db_session)
    # Bad times and bad addresses are refused.
    for body in (
        {"text": "x", "send_at_ms": int(time.time() * 1000)},
        {"text": "x", "send_at_ms": _soon(60 * 24 * 400)},
        {"text": "x", "send_at_ms": _soon(), "cc": ["nope"]},
    ):
        assert (await api_client.post(f"{THREAD}/scheduled", json=body)).status_code == 400

    a = (
        await api_client.post(f"{THREAD}/scheduled", json={"text": "A", "send_at_ms": _soon()})
    ).json()
    b = (
        await api_client.post(f"{THREAD}/scheduled", json={"text": "B", "send_at_ms": _soon()})
    ).json()
    assert (await api_client.delete(f"/api/inbox/scheduled/{a['id']}")).status_code == 200

    # The mailbox rejects it: the reply stays, marked as failed, and can be retried.
    with patch.object(mail, "send", new=AsyncMock(side_effect=mail.MailboxError("Reconnect"))):
        r = await api_client.post(f"/api/inbox/scheduled/{b['id']}/send")
    assert r.status_code == 502 and "Reconnect" in r.text
    row = await db_session.get(ScheduledReply, b["id"])
    assert row is not None
    await db_session.refresh(row)
    assert row.status == FAILED and "Reconnect" in (row.error or "")
    with patch.object(mail, "send", new=AsyncMock()):
        r = await api_client.post(f"/api/inbox/scheduled/{b['id']}/send")
    assert r.status_code == 200, r.text
    assert (await api_client.get(THREAD)).json()["scheduled"] == []


async def test_only_email_conversations_and_own_project(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _setup(api_client, db_session)
    db_session.add(Lead(project_id=p.id, subscriber_id="web:abc", channel="web"))
    await db_session.commit()
    r = await api_client.post(
        "/api/inbox/threads/web:abc/scheduled", json={"text": "x", "send_at_ms": _soon()}
    )
    assert r.status_code == 400
    assert (await api_client.delete("/api/inbox/scheduled/999")).status_code == 404
