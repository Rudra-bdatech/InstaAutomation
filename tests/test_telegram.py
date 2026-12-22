"""Telegram linked like Telegram Desktop: events, bot gating, replies and routes."""

import time
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
pytestmark = pytest.mark.skip(reason="Telegram is switched off for now (routes not included in app/main.py)")
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.services import telegram as tg

SECRET = "test-tg-secret"
EVENT = "/api/internal/telegram/event"
H = {"x-telegram-secret": SECRET}


@pytest.fixture(autouse=True)
def tg_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "TELEGRAM_SERVICE_SECRET", SECRET)


@pytest.fixture
async def tg_project(db_session: AsyncSession) -> Project:
    p = Project(
        name="Shop",
        telegram_settings={"status": "linked", "self_number": "919800000000"},
    )
    db_session.add(p)
    await db_session.commit()
    return p


@pytest.fixture
def arq_pool(api_client: AsyncClient) -> MagicMock:
    pool = MagicMock()
    pool.enqueue_job = AsyncMock()
    transport: Any = api_client._transport
    transport.app.state.arq = pool
    return pool


def _msg(p: Project, **over: Any) -> dict[str, Any]:
    body = {
        "type": "message",
        "project_id": p.id,
        "id": "tg555_1",
        "chat": "555",
        "name": "Asha Rao",
        "username": "asha",
        "number": "",
        "text": "What are your prices?",
        "from_me": False,
    }
    body.update(over)
    return body


async def _login(client: AsyncClient, p: Project) -> None:
    s = get_settings()
    await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    client.headers["X-Project-Id"] = str(p.id)


async def test_event_needs_the_shared_secret(api_client: AsyncClient, tg_project: Project) -> None:
    assert (await api_client.post(EVENT, json=_msg(tg_project))).status_code == 401
    bad = {"x-telegram-secret": "nope"}
    assert (await api_client.post(EVENT, json=_msg(tg_project), headers=bad)).status_code == 401


async def test_incoming_message_opens_a_chat_and_asks_the_bot(
    api_client: AsyncClient, db_session: AsyncSession, tg_project: Project, arq_pool: MagicMock
) -> None:
    assert (await api_client.post(EVENT, json=_msg(tg_project), headers=H)).status_code == 200
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "tg:555"))
    assert lead is not None
    assert (lead.channel, lead.first_name, lead.username) == ("telegram", "Asha Rao", "asha")
    assert lead.metadata_json["tg_chat"] == "555"
    assert arq_pool.enqueue_job.await_args.args[:4] == (
        "widget_bot_reply", tg_project.id, "tg:555", "What are your prices?"
    )
    # Delivered twice (a reconnect): stored once.
    await api_client.post(EVENT, json=_msg(tg_project), headers=H)
    rows = (await db_session.scalars(select(Message).where(Message.mid == "tg555_1"))).all()
    assert len(rows) == 1


async def test_known_chats_paused_and_media_never_get_the_bot(
    api_client: AsyncClient, db_session: AsyncSession, tg_project: Project, arq_pool: MagicMock
) -> None:
    r = await api_client.post(
        EVENT, json={"type": "contacts", "project_id": tg_project.id, "ids": ["555"]}, headers=H
    )
    assert r.status_code == 200
    await api_client.post(EVENT, json=_msg(tg_project), headers=H)
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "tg:555"))
    assert lead is not None and lead.metadata_json.get("tg_known") is True
    photo = "(Sent a photo on Telegram. Open Telegram to see it.)"
    await api_client.post(
        EVENT, json=_msg(tg_project, id="tg777_1", chat="777", text=photo), headers=H
    )
    await db_session.refresh(tg_project)
    tg_project.telegram_settings = {**tg_project.telegram_settings, "paused": True}
    await db_session.commit()
    await api_client.post(EVENT, json=_msg(tg_project, id="tg888_1", chat="888"), headers=H)
    arq_pool.enqueue_job.assert_not_awaited()
    assert await db_session.scalar(select(Message.id).where(Message.mid == "tg888_1"))


async def test_reply_typed_in_telegram_pauses_the_bot_only_for_existing_chats(
    api_client: AsyncClient, db_session: AsyncSession, tg_project: Project, arq_pool: MagicMock
) -> None:
    # Owner writing to a friend first: not saved.
    await api_client.post(
        EVENT, json=_msg(tg_project, id="tg999_2", chat="999", from_me=True), headers=H
    )
    assert await db_session.scalar(select(Lead).where(Lead.subscriber_id == "tg:999")) is None
    await api_client.post(EVENT, json=_msg(tg_project), headers=H)
    await api_client.post(
        EVENT, json=_msg(tg_project, id="tg555_2", text="Sure!", from_me=True), headers=H
    )
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "tg:555"))
    assert lead is not None
    await db_session.refresh(lead)
    assert lead.bot_paused_at is not None
    assert await db_session.scalar(select(Message.role).where(Message.mid == "tg555_2")) == "agent"


async def test_agent_reply_goes_out_on_telegram(
    api_client: AsyncClient, db_session: AsyncSession, tg_project: Project, arq_pool: MagicMock
) -> None:
    await api_client.post(EVENT, json=_msg(tg_project), headers=H)
    await _login(api_client, tg_project)
    call = AsyncMock(return_value={"ok": True, "id": "tg555_50"})
    with patch.object(tg, "_call", call):
        r = await api_client.post("/api/inbox/threads/tg:555/reply", json={"text": "From 999."})
    assert r.status_code == 200, r.text
    method, path, body = call.await_args.args
    assert (method, path, body) == (
        "POST", f"/sessions/{tg_project.id}/send", {"chat": "555", "text": "From 999."}
    )
    assert await db_session.scalar(select(Message.role).where(Message.mid == "tg555_50")) == "agent"


async def test_send_refuses_when_not_linked(db_session: AsyncSession) -> None:
    p = Project(name="Off", telegram_settings={"status": "off"})
    db_session.add(p)
    await db_session.commit()
    lead = Lead(project_id=p.id, subscriber_id="tg:1", channel="telegram",
                metadata_json={"tg_chat": "1"})
    with pytest.raises(tg.TelegramError, match="not connected"):
        await tg.send_text(p, lead, "hi")


async def test_login_routes(
    api_client: AsyncClient, db_session: AsyncSession, tg_project: Project
) -> None:
    await _login(api_client, tg_project)
    r = await api_client.post("/api/telegram/connect", json={"mode": "code", "phone": "12"})
    assert r.status_code == 422
    call = AsyncMock(return_value={"ready": True, "status": "code", "qr": None})
    with patch.object(tg, "_call", call):
        r = await api_client.post(
            "/api/telegram/connect", json={"mode": "code", "phone": "+91 98111 12222"}
        )
        assert r.json()["status"] == "code"
        assert call.await_args.args[2]["phone"] == "919811112222"
        call.return_value = {"ready": True, "status": "password"}
        r = await api_client.post("/api/telegram/code", json={"code": "12345"})
        assert r.json()["status"] == "password"
        call.return_value = {"ready": True, "status": "linked", "self_name": "Shop"}
        r = await api_client.post("/api/telegram/password", json={"password": "pw"})
        assert r.json()["status"] == "linked"
    r = await api_client.patch("/api/telegram/settings", json={"paused": True})
    assert r.json()["paused"] is True
    # Service without its Telegram app keys: shown as not set up.
    with patch.object(tg, "_call", AsyncMock(return_value={"ready": False, "status": "off"})):
        assert (await api_client.get("/api/telegram")).json()["configured"] is False


async def test_status_event_saves_the_account(
    api_client: AsyncClient, db_session: AsyncSession, tg_project: Project
) -> None:
    r = await api_client.post(
        EVENT,
        json={"type": "status", "project_id": tg_project.id, "status": "linked",
              "self_number": "15550001", "self_name": "Shop Support"},
        headers=H,
    )
    assert r.status_code == 200
    await db_session.refresh(tg_project)
    s = tg_project.telegram_settings
    assert (s["status"], s["self_name"]) == ("linked", "Shop Support")
    assert s["linked_at_ms"] <= int(time.time() * 1000)
