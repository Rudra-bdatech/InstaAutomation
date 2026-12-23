"""WhatsApp linked like WhatsApp Web: service events, inbox chats, replies and safety limits."""

import time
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
from app.services import whatsapp as wa
from app.services.media import contact_photo

SECRET = "test-wa-secret"
EVENT = "/api/internal/whatsapp/event"


@pytest.fixture(autouse=True)
def wa_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "WHATSAPP_SERVICE_SECRET", SECRET)


@pytest.fixture
async def wa_project(db_session: AsyncSession) -> Project:
    p = Project(
        name="Shop",
        whatsapp_settings={
            "status": "linked",
            "self_number": "919800000000",
            "linked_at_ms": int(time.time() * 1000),
        },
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
        "id": "wamid-1",
        "chat": "919811112222@c.us",
        "number": "919811112222",
        "name": "Asha",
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


async def test_event_needs_the_shared_secret(api_client: AsyncClient, wa_project: Project) -> None:
    r = await api_client.post(EVENT, json=_msg(wa_project))
    assert r.status_code == 401
    r = await api_client.post(EVENT, json=_msg(wa_project), headers={"x-whatsapp-secret": "nope"})
    assert r.status_code == 401


async def test_incoming_message_opens_a_chat_and_asks_the_bot(
    api_client: AsyncClient,
    db_session: AsyncSession,
    wa_project: Project,
    arq_pool: MagicMock,
) -> None:
    h = {"x-whatsapp-secret": SECRET}
    r = await api_client.post(EVENT, json=_msg(wa_project), headers=h)
    assert r.status_code == 200
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "wa:919811112222"))
    assert lead is not None
    assert lead.channel == "whatsapp"
    assert lead.first_name == "Asha"
    assert lead.metadata_json["wa_chat"] == "919811112222@c.us"
    assert lead.metadata_json["phone"] == "+919811112222"
    arq_pool.enqueue_job.assert_awaited_once()
    assert arq_pool.enqueue_job.await_args.args[:4] == (
        "widget_bot_reply",
        wa_project.id,
        "wa:919811112222",
        "What are your prices?",
    )
    # WhatsApp sends the same message again after a reconnect: stored once.
    await api_client.post(EVENT, json=_msg(wa_project), headers=h)
    count = len(
        (await db_session.scalars(select(Message).where(Message.mid == "wamid-1"))).all()
    )
    assert count == 1


async def test_paused_or_bot_off_keeps_chats_but_never_answers(
    api_client: AsyncClient,
    db_session: AsyncSession,
    wa_project: Project,
    arq_pool: MagicMock,
) -> None:
    wa_project.whatsapp_settings = {**wa_project.whatsapp_settings, "paused": True}
    await db_session.commit()
    r = await api_client.post(EVENT, json=_msg(wa_project), headers={"x-whatsapp-secret": SECRET})
    assert r.status_code == 200
    arq_pool.enqueue_job.assert_not_awaited()
    assert await db_session.scalar(select(Message.id).where(Message.mid == "wamid-1"))


async def test_photo_only_needs_a_person(
    api_client: AsyncClient,
    db_session: AsyncSession,
    wa_project: Project,
    arq_pool: MagicMock,
) -> None:
    text = "(Sent a photo on WhatsApp. Open WhatsApp on the phone to see it.)"
    await api_client.post(
        EVENT, json=_msg(wa_project, text=text), headers={"x-whatsapp-secret": SECRET}
    )
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "wa:919811112222"))
    assert lead is not None and lead.needs_human
    arq_pool.enqueue_job.assert_not_awaited()


async def test_phone_messages_only_join_existing_chats_and_pause_the_bot(
    api_client: AsyncClient,
    db_session: AsyncSession,
    wa_project: Project,
    arq_pool: MagicMock,
) -> None:
    h = {"x-whatsapp-secret": SECRET}
    # The owner texting a friend first: never becomes an inbox chat.
    await api_client.post(
        EVENT, json=_msg(wa_project, id="me-1", text="Dinner at 8?", from_me=True), headers=h
    )
    assert await db_session.scalar(select(Lead.subscriber_id)) is None
    # A customer chat: the owner's phone reply shows in the inbox and pauses the bot.
    await api_client.post(EVENT, json=_msg(wa_project), headers=h)
    await api_client.post(
        EVENT, json=_msg(wa_project, id="me-2", text="Sending details", from_me=True), headers=h
    )
    db_session.expire_all()
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "wa:919811112222"))
    assert lead is not None and lead.bot_paused_at
    role = await db_session.scalar(select(Message.role).where(Message.mid == "me-2"))
    assert role == "agent"


async def test_status_events_track_the_linked_number(
    api_client: AsyncClient, db_session: AsyncSession, wa_project: Project
) -> None:
    h = {"x-whatsapp-secret": SECRET}
    body = {"type": "status", "project_id": wa_project.id, "status": "linked",
            "self_number": "919877777777", "self_name": "Shop"}
    await api_client.post(EVENT, json=body, headers=h)
    await db_session.refresh(wa_project)
    s = wa_project.whatsapp_settings
    assert s["status"] == "linked" and s["self_number"] == "919877777777"
    await api_client.post(EVENT, json={**body, "status": "off"}, headers=h)
    await db_session.refresh(wa_project)
    assert wa_project.whatsapp_settings["status"] == "off"
    assert "self_number" not in wa_project.whatsapp_settings


async def _used_on(db: AsyncSession, p: Project, days_ago: list[int], role: str = "agent") -> None:
    now = int(time.time() * 1000)
    if await db.get(Lead, (p.id, "wa:1")) is None:
        db.add(Lead(project_id=p.id, subscriber_id="wa:1", channel="whatsapp"))
        await db.flush()
    for d in days_ago:
        db.add(
            Message(
                project_id=p.id, subscriber_id="wa:1", role=role, text="hi",
                created_at_ms=now - d * wa.DAY_MS,
            )
        )
    await db.commit()


async def test_daily_limit_grows_only_with_days_the_number_was_used(
    db_session: AsyncSession, wa_project: Project
) -> None:
    now = int(time.time() * 1000)
    assert await wa.daily_limit(db_session, wa_project, now) == wa.WARMUP_START
    wa_project.whatsapp_settings = {
        **wa_project.whatsapp_settings, "linked_at_ms": now - 30 * wa.DAY_MS,
    }
    # Linked a month ago but never used: still day 1. Customers writing doesn't count either.
    await _used_on(db_session, wa_project, [3, 4], role="lead")
    assert await wa.daily_limit(db_session, wa_project, now) == wa.WARMUP_START
    await _used_on(db_session, wa_project, [2, 2, 5, 9])  # three different days
    assert await wa.earned_day(db_session, wa_project, now) == 4
    assert await wa.daily_limit(db_session, wa_project, now) == wa.WARMUP_START + 3 * wa.WARMUP_STEP
    await _used_on(db_session, wa_project, [40])  # before this number was linked
    assert await wa.earned_day(db_session, wa_project, now) == 4
    await _used_on(db_session, wa_project, list(range(1, 25)))
    assert await wa.daily_limit(db_session, wa_project, now) == wa.DAILY_MAX


async def test_raising_the_limit_needs_the_risk_box(
    api_client: AsyncClient, db_session: AsyncSession, wa_project: Project
) -> None:
    await _login(api_client, wa_project)
    r = await api_client.post("/api/whatsapp/limit", json={"day": 6})
    assert r.status_code == 422 and "blocked" in r.json()["detail"]
    assert (await api_client.get("/api/whatsapp")).json()["warmup"]["day"] == 1
    r = await api_client.post("/api/whatsapp/limit", json={"day": 6, "accept_risk": True})
    assert r.json()["daily_limit"] == wa.limit_on_day(6)
    # Above the usual maximum only after the number finished its warm-up by itself.
    r = await api_client.post("/api/whatsapp/limit", json={"max_per_day": 400, "accept_risk": True})
    assert r.status_code == 422
    r = await api_client.post("/api/whatsapp/limit", json={"day": 1})  # lowering: no box
    assert r.status_code == 200 and r.json()["daily_limit"] == wa.WARMUP_START
    await db_session.refresh(wa_project)
    wa_project.whatsapp_settings = {
        **wa_project.whatsapp_settings, "warm_shift": 0,
        "linked_at_ms": int(time.time() * 1000) - 30 * wa.DAY_MS,
    }
    await _used_on(db_session, wa_project, list(range(1, 20)))
    r = await api_client.post("/api/whatsapp/limit", json={"max_per_day": 400, "accept_risk": True})
    assert r.json()["daily_limit"] == 400
    r = await api_client.post("/api/whatsapp/limit", json={"max_per_day": 501, "accept_risk": True})
    assert r.status_code == 422


async def test_an_old_error_is_gone_once_it_starts_again(
    api_client: AsyncClient,
    db_session: AsyncSession,
    wa_project: Project,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _login(api_client, wa_project)
    wa_project.whatsapp_settings = {"status": "error", "error": "Could not open WhatsApp Web."}
    await db_session.commit()
    live: dict[str, Any] = {"status": "qr", "qr": "data:x", "error": None}
    monkeypatch.setattr(wa, "service_configured", lambda: True)
    monkeypatch.setattr(wa, "service_status", AsyncMock(side_effect=lambda _pid: live))
    assert (await api_client.get("/api/whatsapp")).json()["error"] == ""
    live = {"status": "connecting", "error": "Trying again by itself…"}
    assert (await api_client.get("/api/whatsapp")).json()["error"] == "Trying again by itself…"
    live = {"status": "off", "error": None}  # the service forgot, we still know why
    assert "Could not open" in (await api_client.get("/api/whatsapp")).json()["error"]


async def test_one_follow_up_until_they_write_again(
    db_session: AsyncSession, wa_project: Project
) -> None:
    now = int(time.time() * 1000)
    lead = Lead(
        project_id=wa_project.id, subscriber_id="wa:7", channel="whatsapp",
        last_inbound_at=now - 3 * wa.DAY_MS,
    )
    db_session.add(lead)
    await db_session.commit()

    async def blocked() -> str | None:
        return await wa.followup_block(db_session, wa_project, lead, now)

    assert await blocked() is None
    db_session.add(
        Message(
            project_id=wa_project.id, subscriber_id="wa:7", role="bot", text="Still interested?",
            created_at_ms=now - wa.DAY_MS,
        )
    )
    await db_session.commit()
    assert "haven't answered" in str(await blocked())
    lead.last_inbound_at = now - 1000  # they wrote: ordinary replies are never held back
    assert await blocked() is None
    wa_project.whatsapp_settings = {**wa_project.whatsapp_settings, "followups": False}
    assert await blocked() is None
    lead.last_inbound_at = now - 2 * wa.DAY_MS
    assert "switched off" in str(await blocked())


async def test_only_chats_with_a_keyword_are_saved(
    api_client: AsyncClient, db_session: AsyncSession, wa_project: Project, arq_pool: MagicMock
) -> None:
    await _login(api_client, wa_project)
    r = await api_client.patch("/api/whatsapp/settings", json={"keyword_only": True})
    assert r.status_code == 422  # nobody new could ever get in
    r = await api_client.patch(
        "/api/whatsapp/settings", json={"keyword_only": True, "keywords": "price , demo,,"}
    )
    assert r.json()["keywords"] == "price, demo"
    h = {"x-whatsapp-secret": SECRET}
    private = _msg(wa_project, id="p1", number="91900", chat="91900@c.us", text="Dinner at 8?")
    await api_client.post(EVENT, json=private, headers=h)
    assert (await db_session.scalars(select(Lead))).all() == []
    assert (await db_session.scalars(select(Message))).all() == []
    await api_client.post(EVENT, json=_msg(wa_project), headers=h)  # "What are your prices?"
    await api_client.post(EVENT, json=_msg(wa_project, id="w2", text="Thanks!"), headers=h)
    texts = (await db_session.scalars(select(Message.text).order_by(Message.id))).all()
    assert texts == ["What are your prices?", "Thanks!"]  # once in, everything they write is kept


async def test_warnings_say_what_could_get_the_number_blocked(
    api_client: AsyncClient,
    db_session: AsyncSession,
    wa_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    await _login(api_client, wa_project)

    async def titles() -> list[str]:
        return [w["title"] for w in (await api_client.get("/api/whatsapp")).json()["warnings"]]

    now = int(time.time() * 1000)
    assert await titles() == []
    for i in range(5):
        db_session.add(
            Lead(project_id=wa_project.id, subscriber_id=f"wa:{i}", channel="whatsapp")
        )
        await db_session.flush()
        db_session.add(
            Message(
                project_id=wa_project.id, subscriber_id=f"wa:{i}", role="agent",
                text="Big sale today, 50% off everything!", created_at_ms=now,
            )
        )
    await db_session.commit()
    assert await titles() == ["The same message went to 5 people"]
    await fake_redis.set(wa._day_key(wa_project.id, now), wa.WARMUP_START - 3)
    assert (await titles())[0] == "Only 3 messages left today"
    await fake_redis.set(wa._day_key(wa_project.id, now), wa.WARMUP_START)
    assert (await titles())[0] == "Today's limit is reached"
    await db_session.refresh(wa_project)
    wa_project.whatsapp_settings = {"status": "off", "error": "Unlinked from the phone."}
    await db_session.commit()
    assert await titles() == ["WhatsApp unlinked this number"]


async def test_send_stops_at_the_daily_limit(
    db_session: AsyncSession, wa_project: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    lead = Lead(
        project_id=wa_project.id,
        subscriber_id="wa:919811112222",
        channel="whatsapp",
        metadata_json={"wa_chat": "919811112222@c.us"},
    )
    db_session.add(lead)
    await db_session.commit()
    now = int(time.time() * 1000)
    call = AsyncMock(return_value={"ok": True, "id": "sent-1"})
    with patch.object(wa, "_call", call):
        for _ in range(wa.WARMUP_START):
            assert await wa.send_text(db_session, wa_project, lead, "hi", now) == "sent-1"
        with pytest.raises(wa.WhatsAppError, match="limit"):
            await wa.send_text(db_session, wa_project, lead, "one more", now)
    assert call.await_count == wa.WARMUP_START
    assert await wa.sent_today(wa_project.id, now) == wa.WARMUP_START


async def test_send_refuses_when_not_linked(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = Project(name="Off", whatsapp_settings={"status": "off"})
    db_session.add(p)
    await db_session.commit()
    lead = Lead(project_id=p.id, subscriber_id="wa:1", channel="whatsapp",
                metadata_json={"wa_chat": "1@c.us"})
    with pytest.raises(wa.WhatsAppError, match="not connected"):
        await wa.send_text(db_session, p, lead, "hi", int(time.time() * 1000))


async def test_agent_reply_goes_out_on_whatsapp(
    api_client: AsyncClient,
    db_session: AsyncSession,
    wa_project: Project,
    arq_pool: MagicMock,
) -> None:
    await api_client.post(EVENT, json=_msg(wa_project), headers={"x-whatsapp-secret": SECRET})
    await _login(api_client, wa_project)
    call = AsyncMock(return_value={"ok": True, "id": "sent-9"})
    with patch.object(wa, "_call", call):
        r = await api_client.post(
            "/api/inbox/threads/wa:919811112222/reply", json={"text": "Plans start at 999."}
        )
    assert r.status_code == 200, r.text
    method, path, body = call.await_args.args
    assert (method, path) == ("POST", f"/sessions/{wa_project.id}/send")
    assert body == {"chat": "919811112222@c.us", "text": "Plans start at 999."}
    assert await db_session.scalar(select(Message.role).where(Message.mid == "sent-9")) == "agent"
    # The details card's activity stats count the chat's messages.
    r = await api_client.get("/api/inbox/threads/wa:919811112222")
    assert r.json()["lead"]["activity"] == {
        "total": 2, "received": 1, "sent": 1, "ai_replies": 0, "human": 1,
    }


async def test_connect_and_settings_routes(
    api_client: AsyncClient, db_session: AsyncSession, wa_project: Project
) -> None:
    await _login(api_client, wa_project)
    live = {"status": "qr", "qr": "data:image/png;base64,AAA", "pairing_code": None}
    with patch.object(wa, "_call", AsyncMock(return_value=live)) as call:
        r = await api_client.post("/api/whatsapp/connect", json={"phone": ""})
    assert r.status_code == 200
    assert r.json()["qr"].startswith("data:image/png")
    assert call.await_args.args[1] == f"/sessions/{wa_project.id}/start"
    r = await api_client.patch("/api/whatsapp/settings", json={"paused": True})
    assert r.json()["paused"] is True
    await db_session.refresh(wa_project)
    assert wa_project.whatsapp_settings["paused"] is True


async def test_imported_contacts_reach_the_inbox_but_the_bot_stays_quiet(
    api_client: AsyncClient,
    db_session: AsyncSession,
    wa_project: Project,
    arq_pool: MagicMock,
) -> None:
    h = {"x-whatsapp-secret": SECRET}
    r = await api_client.post(
        EVENT,
        json={"type": "contacts", "project_id": wa_project.id, "numbers": ["+91 98111 12222"]},
        headers=h,
    )
    assert r.status_code == 200
    await db_session.refresh(wa_project)
    assert wa_project.whatsapp_settings["known_numbers"] == ["919811112222"]
    await api_client.post(EVENT, json=_msg(wa_project), headers=h)
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "wa:919811112222"))
    assert lead is not None and lead.metadata_json.get("wa_known") is True
    arq_pool.enqueue_job.assert_not_awaited()
    # Someone new still gets the bot.
    await api_client.post(
        EVENT, json=_msg(wa_project, id="new-1", chat="919833334444@c.us", number="919833334444"),
        headers=h,
    )
    arq_pool.enqueue_job.assert_awaited_once()


async def test_connect_passes_mode_number_and_import(
    api_client: AsyncClient, wa_project: Project
) -> None:
    await _login(api_client, wa_project)
    r = await api_client.post("/api/whatsapp/connect", json={"mode": "code", "phone": ""})
    assert r.status_code == 422
    live = {"status": "code", "qr": None, "pairing_code": "ABCD1234"}
    with patch.object(wa, "_call", AsyncMock(return_value=live)) as call:
        r = await api_client.post(
            "/api/whatsapp/connect",
            json={"mode": "code", "phone": "+91 98000 00000", "import_contacts": True},
        )
    assert r.status_code == 200 and r.json()["pairing_code"] == "ABCD1234"
    assert call.await_args.args[2] == {
        "phone": "919800000000", "restart": False, "mode": "code", "import_contacts": True,
    }


async def test_ticks_follow_whatsapp_delivered_and_read(
    api_client: AsyncClient,
    db_session: AsyncSession,
    wa_project: Project,
    arq_pool: MagicMock,
) -> None:
    h = {"x-whatsapp-secret": SECRET}
    await api_client.post(EVENT, json=_msg(wa_project), headers=h)
    await _login(api_client, wa_project)
    with patch.object(wa, "_call", AsyncMock(return_value={"ok": True, "id": "sent-1"})):
        await api_client.post("/api/inbox/threads/wa:919811112222/reply", json={"text": "Hi!"})
    sent_at = await db_session.scalar(
        select(Message.created_at_ms).where(Message.mid == "sent-1")
    )

    async def marks() -> tuple[int | None, int | None]:
        rows = (await api_client.get("/api/inbox/threads")).json()
        row = next(r for r in rows if r["subscriber_id"] == "wa:919811112222")
        return row["visitor_delivered_at_ms"], row["visitor_seen_at_ms"]

    def ack(mid: str, level: int) -> dict[str, Any]:
        return {"type": "ack", "project_id": wa_project.id, "id": mid, "ack": level}

    # Sent only (ack 1): still a single tick.
    assert (await api_client.post(EVENT, json=ack("sent-1", 1), headers=h)).status_code == 200
    assert await marks() == (None, None)
    # Reached their phone: grey double tick.
    await api_client.post(EVENT, json=ack("sent-1", 2), headers=h)
    assert await marks() == (sent_at, None)
    # Read: blue double tick.
    await api_client.post(EVENT, json=ack("sent-1", 3), headers=h)
    assert await marks() == (sent_at, sent_at)
    # Unknown ids and the customer's own messages change nothing.
    await api_client.post(EVENT, json=ack("nope", 3), headers=h)
    await api_client.post(EVENT, json=ack("wamid-1", 3), headers=h)
    assert await marks() == (sent_at, sent_at)
    # Acks need the service's secret.
    bad = await api_client.post(EVENT, json=ack("sent-1", 3), headers={"x-whatsapp-secret": "x"})
    assert bad.status_code == 401


PHOTO = "https://pps.whatsapp.net/v/t61.24694-24/pic1.jpg?ccb=11-4&oe=AAA"


async def test_profile_photo_is_copied_once_and_replaced_when_changed(
    api_client: AsyncClient, db_session: AsyncSession, wa_project: Project, arq_pool: MagicMock
) -> None:
    h = {"x-whatsapp-secret": SECRET}
    await api_client.post(EVENT, json=_msg(wa_project), headers=h)

    async def photo(url: str) -> str | None:
        body = {
            "type": "photo",
            "project_id": wa_project.id,
            "chat": "919811112222@c.us",
            "number": "919811112222",
            "url": url,
        }
        assert (await api_client.post(EVENT, json=body, headers=h)).status_code == 200
        lead = await db_session.scalar(
            select(Lead).where(Lead.subscriber_id == "wa:919811112222")
        )
        assert lead is not None
        await db_session.refresh(lead)
        return lead.profile_pic_url

    saved = [f"https://res.cloudinary.com/x/image/upload/v1/p{i}.jpg" for i in (1, 2)]
    upload = AsyncMock(side_effect=saved)
    unused = AsyncMock(return_value=1)
    with (
        patch.object(contact_photo, "configure_cloudinary", return_value=True),
        patch.object(contact_photo, "_download", AsyncMock(return_value=b"jpg")) as download,
        patch.object(contact_photo, "upload_bytes_to_cloudinary", upload),
        patch.object(contact_photo, "delete_unused_media", unused),
    ):
        # Any address that isn't WhatsApp's picture server is ignored, never fetched.
        for bad in (
            "http://pps.whatsapp.net/a.jpg",
            "https://evil.com/a.jpg",
            "https://pps.whatsapp.net.evil.com/a.jpg",
            "https://pps.whatsapp.net@127.0.0.1/a.jpg",
            "https://pps.whatsapp.net:8080/a.jpg",
        ):
            assert await photo(bad) is None
        download.assert_not_awaited()
        assert await photo(PHOTO) == saved[0]
        # The same picture with a fresh expiry isn't copied again.
        assert await photo(PHOTO.replace("AAA", "BBB")) == saved[0]
        assert upload.await_count == 1
        # A new picture replaces the old copy.
        assert await photo(PHOTO.replace("pic1", "pic2")) == saved[1]
        assert unused.await_args.args[1] == [saved[0]]


async def test_linking_asks_for_missing_photos(
    api_client: AsyncClient, db_session: AsyncSession, wa_project: Project, arq_pool: MagicMock
) -> None:
    h = {"x-whatsapp-secret": SECRET}
    await api_client.post(EVENT, json=_msg(wa_project), headers=h)
    linked = {
        "type": "status",
        "project_id": wa_project.id,
        "status": "linked",
        "self_number": "919800000000",
    }
    call = AsyncMock(return_value={"ok": True})
    with patch.object(wa, "_call", call):
        assert (await api_client.post(EVENT, json=linked, headers=h)).status_code == 200
        call.assert_awaited_once_with(
            "POST",
            f"/sessions/{wa_project.id}/photos",
            {"chats": [{"chat": "919811112222@c.us", "number": "919811112222"}]},
        )
        lead = await db_session.scalar(select(Lead))
        assert lead is not None
        lead.profile_pic_url = "https://res.cloudinary.com/x/image/upload/v1/p1.jpg"
        lead.metadata_json = {**(lead.metadata_json or {}), "photo_copy": "/pic1.jpg",
            "photo_copy_url": lead.profile_pic_url}
        await db_session.commit()
        await api_client.post(EVENT, json=linked, headers=h)
        assert call.await_count == 1  # already has one: not asked again
    # Deleting the chat hands our copy of the photo over for deletion too.
    from app.services.conversations import delete_conversation

    media = await delete_conversation(db_session, wa_project.id, "wa:919811112222")
    assert media == ["https://res.cloudinary.com/x/image/upload/v1/p1.jpg"]
