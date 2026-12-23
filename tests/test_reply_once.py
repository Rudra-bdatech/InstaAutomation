"""Trying a reply again from the Inbox never sends it twice."""

from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import get_redis
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project

CID = "abcdef0123456789"


async def _chat(client: AsyncClient, db: AsyncSession, sub: str, channel: str) -> Project:
    project = Project(name="Shop")
    db.add(project)
    await db.flush()
    db.add(Lead(project_id=project.id, subscriber_id=sub, channel=channel, first_name="Asha"))
    await db.commit()
    s = get_settings()
    await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    client.headers["X-Project-Id"] = str(project.id)
    return project


async def _count(db: AsyncSession) -> int:
    return int(await db.scalar(select(func.count()).select_from(Message)) or 0)


async def test_same_reply_is_sent_once(api_client: AsyncClient, db_session: AsyncSession) -> None:
    await _chat(api_client, db_session, "web:a", "web")
    url = "/api/inbox/threads/web:a/reply"
    for _ in range(2):
        res = await api_client.post(url, json={"text": "Hello", "client_id": CID})
        assert res.status_code == 200 and res.json()["status"] == "sent"
    assert await _count(db_session) == 1
    # Writing the same words again is a new reply.
    await api_client.post(url, json={"text": "Hello", "client_id": CID + "2"})
    await api_client.post(url, json={"text": "Hello"})
    assert await _count(db_session) == 3


async def test_same_photo_is_sent_once(api_client: AsyncClient, db_session: AsyncSession) -> None:
    await _chat(api_client, db_session, "web:a", "web")
    photo = {
        "attachment_url": "https://files.example/cat.png",
        "attachment_type": "image",
        "attachment_name": "cat.png",
        "attachment_size": 1234,
        "client_id": CID,
    }
    for _ in range(2):
        res = await api_client.post("/api/inbox/threads/web:a/reply", json=photo)
        assert res.status_code == 200
    saved = (await db_session.scalars(select(Message))).all()
    assert len(saved) == 1
    assert saved[0].attachments == [
        {"type": "image", "url": photo["attachment_url"], "name": "cat.png", "size": 1234}
    ]


async def test_reply_still_under_way_is_not_repeated(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = await _chat(api_client, db_session, "web:a", "web")
    await get_redis().set(f"instaflow:{project.id}:reply:web:a:{CID}", "pending", ex=60)
    res = await api_client.post(
        "/api/inbox/threads/web:a/reply", json={"text": "Hello", "client_id": CID}
    )
    assert res.status_code == 409
    assert await _count(db_session) == 0


async def test_refused_reply_can_be_tried_again(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    from app.services.whatsapp import WhatsAppError

    await _chat(api_client, db_session, "wa:1", "whatsapp")
    send = AsyncMock(side_effect=[WhatsAppError("WhatsApp is not connected"), "mid-1"])
    with patch("app.services.whatsapp.send_text", new=send):
        body = {"text": "Hello", "client_id": CID}
        first = await api_client.post("/api/inbox/threads/wa:1/reply", json=body)
        again = await api_client.post("/api/inbox/threads/wa:1/reply", json=body)
        third = await api_client.post("/api/inbox/threads/wa:1/reply", json=body)
    assert (first.status_code, again.status_code, third.status_code) == (502, 200, 200)
    assert first.json()["detail"] == "WhatsApp is not connected"
    assert send.await_count == 2 and await _count(db_session) == 1
