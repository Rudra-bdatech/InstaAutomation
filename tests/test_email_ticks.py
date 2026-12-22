"""Email ticks: bounces show "not delivered", opens and link clicks show delivered / read."""

import re
from email.message import EmailMessage
from typing import Any
from unittest.mock import AsyncMock, patch

import fakeredis.aioredis
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.services import email_channel as mail
from app.services import email_inbox
from app.services import email_tracking as track
from tests.test_email_channel import _project, _raw

THREAD = "/api/inbox/threads"
SUB = "email:asha@gmail.com"
REAL_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36"


async def _reply(
    api: AsyncClient, db: AsyncSession, p: Project, text: str = "Checking now!"
) -> tuple[EmailMessage, Message]:
    """Customer emails in, the team replies; returns the sent email and its saved message."""
    parsed = mail.parse_email(_raw())
    assert parsed is not None
    await email_inbox.import_email(db, p, parsed, bot_on=False)
    s = get_settings()
    await api.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api.headers["X-Project-Id"] = str(p.id)
    sent: list[Any] = []
    with patch.object(mail, "send", new=AsyncMock(side_effect=lambda cfg, msg: sent.append(msg))):
        r = await api.post(f"{THREAD}/{SUB}/reply", json={"text": text})
    assert r.status_code == 200, r.text
    msg = await db.scalar(select(Message).where(Message.role == "agent"))
    assert msg is not None and msg.mid == str(sent[0]["Message-ID"])
    return sent[0], msg


async def _row(api: AsyncClient) -> dict[str, Any]:
    rows = (await api.get(THREAD)).json()
    return next(r for r in rows if r["subscriber_id"] == SUB)


def _html(sent: EmailMessage) -> str:
    return str(sent.get_body(preferencelist=("html",)).get_content())


async def _track_on(db: AsyncSession, p: Project) -> None:
    p.email_settings = {**dict(p.email_settings or {}), "track_opens": True}
    await db.commit()


async def test_replies_carry_no_tracking_unless_turned_on(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session)
    sent, _ = await _reply(api_client, db_session, p, "See https://shop.example.com/track")
    html = _html(sent)
    assert "/e/o/" not in html and "/e/c/" not in html
    assert 'href="https://shop.example.com/track"' in html


async def test_opens_mark_delivered_then_read(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session)
    await _track_on(db_session, p)
    sent, msg = await _reply(api_client, db_session, p)
    pixel = re.search(r'src="([^"]+/e/o/[^"]+\.gif)"', _html(sent))
    assert pixel is not None
    path = pixel.group(1).replace(get_settings().BASE_URL.rstrip("/"), "")
    at = msg.created_at_ms

    # Apple Mail's privacy proxy fetches the image on arrival: delivered, not opened.
    r = await api_client.get(path, headers={"user-agent": "Mozilla/5.0"})
    assert r.status_code == 200 and r.headers["content-type"] == "image/gif"
    row = await _row(api_client)
    assert (row["visitor_delivered_at_ms"], row["visitor_seen_at_ms"]) == (at, None)

    # A person's mail app loads it later: opened (blue ticks).
    data = track.read_token(path.removeprefix("/e/o/").removesuffix(".gif"))
    assert data is not None
    assert (
        await track.record(
            db_session, data[0], data[1], clicked=False, user_agent=REAL_UA, now_ms=at + 60_000
        )
        == "opened"
    )
    row = await _row(api_client)
    assert row["visitor_seen_at_ms"] == at and row["email_clicked_at_ms"] is None

    # A forged image address shows the image but records nothing.
    r = await api_client.get("/e/o/forged.gif", headers={"user-agent": REAL_UA})
    assert r.status_code == 200


async def test_link_clicks_count_as_read_but_scanners_dont(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session)
    await _track_on(db_session, p)
    sent, msg = await _reply(
        api_client, db_session, p, "Track it: https://shop.example.com/t?a=1&b=2"
    )
    html = _html(sent)
    link = re.search(r'href="([^"]+/e/c/[^"]+)"', html)
    assert link is not None
    # The plain-text part keeps the real address.
    plain = str(sent.get_body(preferencelist=("plain",)).get_content())
    assert "https://shop.example.com/t?a=1&b=2" in plain
    path = link.group(1).replace(get_settings().BASE_URL.rstrip("/"), "")

    # A company mail filter opens the link to scan it: delivered only, still redirected.
    r = await api_client.get(path, headers={"user-agent": "Mimecast Link Scanner"})
    assert r.status_code == 302 and r.headers["location"] == "https://shop.example.com/t?a=1&b=2"
    row = await _row(api_client)
    assert row["visitor_seen_at_ms"] is None and row["visitor_delivered_at_ms"] == msg.created_at_ms

    # The customer clicks: read, and "clicked a link".
    data = track.read_token(path.removeprefix("/e/c/"))
    assert data is not None and data[2] == "https://shop.example.com/t?a=1&b=2"
    result = await track.record(
        db_session,
        data[0],
        data[1],
        clicked=True,
        user_agent=REAL_UA,
        now_ms=msg.created_at_ms + 60_000,
    )
    assert result == "clicked"
    row = await _row(api_client)
    assert row["visitor_seen_at_ms"] == msg.created_at_ms
    assert row["email_clicked_at_ms"] == msg.created_at_ms

    # A link that wasn't made by us goes nowhere.
    assert (await api_client.get("/e/c/forged")).status_code == 404


def _bounce(original_id: str, status: str = "5.1.1", action: str = "failed") -> bytes:
    """A delivery failure report the way Gmail's mail servers send one."""
    return (
        "From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>\r\n"
        "To: support@shop.example.com\r\n"
        "Subject: Delivery Status Notification (Failure)\r\n"
        "Message-ID: <bounce-1@mx.google.com>\r\n"
        "MIME-Version: 1.0\r\n"
        'Content-Type: multipart/report; report-type="delivery-status"; boundary="B"\r\n'
        "\r\n--B\r\n"
        "Content-Type: text/plain\r\n\r\n"
        "Your message wasn't delivered to asha@gmail.com.\r\n"
        "\r\n--B\r\n"
        "Content-Type: message/delivery-status\r\n\r\n"
        "Reporting-MTA: dns; googlemail.com\r\n\r\n"
        "Final-Recipient: rfc822; asha@gmail.com\r\n"
        f"Action: {action}\r\nStatus: {status}\r\n"
        "Diagnostic-Code: smtp; 550 5.1.1 The email account does not exist.\r\n"
        "\r\n--B\r\n"
        "Content-Type: text/rfc822-headers\r\n\r\n"
        "From: support@shop.example.com\r\n"
        f"Message-ID: {original_id}\r\n"
        "\r\n--B--\r\n"
    ).encode()


def test_bounce_reports_are_understood() -> None:
    b = mail.parse_bounce(_bounce("<orig-1@shop.example.com>"))
    assert b is not None
    assert b.original_ids == ["<orig-1@shop.example.com>"]
    assert (b.recipient, b.reason, b.final) == (
        "asha@gmail.com",
        "The address doesn't exist",
        True,
    )
    full = mail.parse_bounce(_bounce("<x@y>", status="5.2.2"))
    assert full is not None and full.reason == "Their mailbox is full"
    delayed = mail.parse_bounce(_bounce("<x@y>", status="4.4.7", action="delayed"))
    assert delayed is not None and not delayed.final
    assert mail.parse_bounce(_raw()) is None  # a normal customer email


async def test_bounce_marks_the_chat_instead_of_opening_a_new_one(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session)
    _, msg = await _reply(api_client, db_session, p)
    fetched = mail.FetchResult(uidvalidity=1, last_uid=2, raws=[(2, _bounce(str(msg.mid)))])
    with patch.object(mail, "fetch_new", new=AsyncMock(return_value=fetched)):
        assert await email_inbox.check_mailbox(db_session, p) == 0

    leads = list(await db_session.scalars(select(Lead).where(Lead.project_id == p.id)))
    assert [lead.subscriber_id for lead in leads] == [SUB]  # no "mailer-daemon" chat
    row = await _row(api_client)
    assert row["email_bounce"] == {
        "at_ms": msg.created_at_ms,
        "reason": "The address doesn't exist",
        "to": "asha@gmail.com",
    }


async def test_tracking_switch(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session)
    await _reply(api_client, db_session, p)
    assert (await api_client.get("/api/email/settings")).json()["track_opens"] is False
    r = await api_client.put("/api/email/settings/tracking", json={"track_opens": True})
    assert r.status_code == 200 and r.json()["track_opens"] is True
    await db_session.refresh(p)
    assert track.tracking_on(p)
