"""A teammate reply the visitor didn't read reaches them by email, with a link back to the chat."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import fakeredis.aioredis
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import create_email_optout_token, verify_widget_token
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.team import TeamUser
from app.services import reply_email


@pytest.fixture
def smtp(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Turn email on and capture what would be sent (no network, no DNS)."""
    s = get_settings()
    monkeypatch.setattr(s, "SMTP_HOST", "smtp.example.test")
    monkeypatch.setattr(s, "SES_FROM_EMAIL", "hello@mail.bdatech.in")
    sent: list[dict[str, Any]] = []

    async def fake_send(to: str, subject: str, text: str, html: str, **kw: Any) -> None:
        sent.append({"to": to, "subject": subject, "text": text, "html": html, **kw})

    monkeypatch.setattr(reply_email, "send_email", fake_send)
    monkeypatch.setattr(reply_email, "domain_accepts_mail", AsyncMock(return_value=True))
    return sent


async def _chat(db: AsyncSession, **meta: Any) -> tuple[Project, Lead]:
    project = Project(name="Magnets", widget_key="key123", widget_settings={"color": "#0f766e"})
    db.add(project)
    await db.flush()
    lead = Lead(
        project_id=project.id,
        subscriber_id="web:v1",
        channel="web",
        first_name="Asha",
        email="asha@example.com",
        metadata_json=meta,
    )
    db.add(lead)
    db.add(TeamUser(username="rudra", display_name="Rudra Kabiraj", password_hash="x",
                    is_active=True))
    await db.flush()
    db.add(Message(project_id=project.id, subscriber_id="web:v1", role="lead", text="hi?",
                   created_at_ms=1_000))
    db.add(Message(project_id=project.id, subscriber_id="web:v1", role="agent",
                   text="Yes, <b>we</b> ship to Pune", author="rudra", created_at_ms=2_000))
    await db.commit()
    return project, lead


async def test_unread_reply_is_emailed_once(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, smtp: list[dict[str, Any]]
) -> None:
    project, lead = await _chat(db_session)
    assert await reply_email.email_missed_replies(db_session, project, lead)
    [mail] = smtp
    assert mail["to"] == "asha@example.com"
    assert mail["subject"] == "Rudra Kabiraj replied to your conversation with Magnets"
    assert mail["from_name"] == "Magnets"
    assert "&lt;b&gt;we&lt;/b&gt;" in mail["html"]  # the reply text is escaped
    assert "List-Unsubscribe" in mail["headers"]
    # Intercom-style: their own question for context, the teammate's face, a clear button.
    assert "You asked" in mail["html"] and 'You asked: "hi?"' in mail["text"]
    assert ">RK</div>" in mail["html"]  # no photo, so initials in the brand colour
    assert "#0f766e" in mail["html"]
    assert "Continue the conversation" in mail["html"]
    # The Reply link reopens this exact conversation.
    link = reply_email.continue_url(project, lead)
    token = link.split("#t=", 1)[1]
    visitor = verify_widget_token(token)
    assert visitor is not None and visitor.visitor_id == "v1" and visitor.project_id == project.id
    assert "/chat/key123#t=" in mail["text"]

    # Nothing new since: no second email.
    assert not await reply_email.email_missed_replies(db_session, project, lead)
    assert len(smtp) == 1


async def test_team_reply_names_the_project_once(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, smtp: list[dict[str, Any]]
) -> None:
    project, lead = await _chat(db_session)
    db_session.add(Message(project_id=project.id, subscriber_id="web:v1", role="agent",
                           text="Anything else?", author=get_settings().ADMIN_USERNAME,
                           created_at_ms=3_000))
    await db_session.commit()
    assert await reply_email.email_missed_replies(db_session, project, lead)
    assert smtp[0]["subject"] == "New reply from Magnets"
    assert "Magnets replied:" in smtp[0]["text"] and "team" not in smtp[0]["text"]


async def test_powered_by_line_can_be_turned_off(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, smtp: list[dict[str, Any]]
) -> None:
    project, lead = await _chat(db_session)
    assert await reply_email.email_missed_replies(db_session, project, lead)
    assert "Powered by" in smtp[0]["html"] and "Powered by HelpAssist" in smtp[0]["text"]

    project.widget_settings = {**project.widget_settings, "email_powered_by": False}
    db_session.add(Message(project_id=project.id, subscriber_id="web:v1", role="agent",
                           text="Still there?", author="rudra", created_at_ms=4_000))
    await db_session.commit()
    assert await reply_email.email_missed_replies(db_session, project, lead)
    assert "Powered by" not in smtp[1]["html"] and "Powered by" not in smtp[1]["text"]


async def test_no_email_when_seen_opted_out_or_off(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    smtp: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project, lead = await _chat(db_session, visitor_seen_at_ms=2_000)
    assert not await reply_email.email_missed_replies(db_session, project, lead)

    lead.metadata_json = {"email_optout": True}
    assert not await reply_email.email_missed_replies(db_session, project, lead)

    lead.metadata_json = {}
    monkeypatch.setattr(reply_email, "domain_accepts_mail", AsyncMock(return_value=False))
    assert not await reply_email.email_missed_replies(db_session, project, lead)

    monkeypatch.setattr(reply_email, "domain_accepts_mail", AsyncMock(return_value=True))
    monkeypatch.setattr(get_settings(), "SMTP_HOST", "")
    assert not await reply_email.email_missed_replies(db_session, project, lead)
    assert smtp == []


async def test_inbox_reply_queues_the_email(
    api_client: AsyncClient, db_session: AsyncSession, smtp: list[dict[str, Any]]
) -> None:
    project, _ = await _chat(db_session)
    pool = MagicMock(enqueue_job=AsyncMock())
    transport = api_client._transport
    assert isinstance(transport, ASGITransport)
    transport.app.state.arq = pool  # type: ignore[attr-defined]
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    res = await api_client.post("/api/inbox/threads/web:v1/reply", json={"text": "On its way"})
    assert res.status_code == 200
    calls = [c for c in pool.enqueue_job.await_args_list if c.args[0] == "email_missed_replies_job"]
    assert len(calls) == 1
    assert calls[0].args[1:] == (project.id, "web:v1")
    assert calls[0].kwargs["_defer_by"] == s.REPLY_EMAIL_DELAY_SECONDS


async def test_hosted_chat_page(api_client: AsyncClient, db_session: AsyncSession) -> None:
    await _chat(db_session)
    res = await api_client.get("/chat/key123")
    assert res.status_code == 200
    assert '"key123"' in res.text and "data-open" in res.text
    assert res.headers["x-robots-tag"] == "noindex"
    assert (await api_client.get("/chat/nope")).status_code == 404


async def test_stop_link_asks_then_stops(api_client: AsyncClient, db_session: AsyncSession) -> None:
    project, lead = await _chat(db_session)
    token = create_email_optout_token(project.id, "web:v1")

    page = await api_client.get(f"/email/stop/{token}")
    assert page.status_code == 200 and "Stop emails" in page.text
    await db_session.refresh(lead)
    assert not (lead.metadata_json or {}).get("email_optout")  # opening the link changes nothing

    done = await api_client.post(f"/email/stop/{token}")
    assert done.status_code == 200
    await db_session.refresh(lead)
    assert lead.metadata_json["email_optout"] is True

    assert (await api_client.get(f"/email/stop/{token}x")).status_code == 404
