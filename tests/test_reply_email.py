"""A teammate reply the visitor didn't read reaches them by email, with a link back to the chat."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import fakeredis.aioredis
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.core.security import create_email_optout_token, verify_widget_token
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.team import TeamUser
from app.services import reply_email
from app.workers import tasks
from tests.test_chat_flows import NOW, _graph, _msg, _say, _setup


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
    assert ">hi?</div>" in mail["html"] and 'You asked: "hi?"' in mail["text"]
    assert ">RK</div>" in mail["html"]  # no photo, so initials in the brand colour
    assert "#0f766e" in mail["html"]
    assert "Reply in chat" in mail["html"]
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


async def _follow_up_flow(db: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> tuple[Any, ...]:
    """A visitor asks the price, gets it, and the automation checks in after a wait."""
    factory = async_sessionmaker(bind=db.bind, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(tasks, "AsyncSessionLocal", factory)
    link = [{"title": "Join here", "url": "https://shop.example.com/join"}]
    graph = _graph(
        [_msg("m1", "It is Rs 4,999"), {"id": "d", "type": "delay", "data": {"seconds": 60}},
         _msg("m2", "Any questions left?", buttons=link)],
        [("t", "next", "m1"), ("m1", "next", "d"), ("d", "next", "m2")], repeat=True,
    )
    p, lead, _ = await _setup(db, graph, widget_key="key9")
    lead.email = "asha@example.com"
    await db.commit()
    return p, lead, MagicMock(enqueue_job=AsyncMock())


async def _run_wait(db: AsyncSession, pool: MagicMock) -> list[Any]:
    """End the wait now; returns the arguments of the email jobs it queued."""
    from sqlalchemy import update

    from app.models.flow import FlowRun

    await db.execute(update(FlowRun).values(run_at_ms=FlowRun.created_at_ms + 1))
    await db.commit()
    await tasks.run_due_flows({"redis": pool})
    calls = pool.enqueue_job.await_args_list
    return [c.args[1:] for c in calls if c.args[0] == "email_missed_replies_job"]


async def test_a_missed_follow_up_is_emailed(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis,
    smtp: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, lead, pool = await _follow_up_flow(db_session, monkeypatch)
    assert await _say(db_session, p, lead, "price?")
    assert pool.enqueue_job.await_count == 0  # the instant answer is not emailed
    [args] = await _run_wait(db_session, pool)
    await tasks.email_missed_replies_job({}, *args)
    [mail] = smtp
    assert (mail["to"], mail["subject"]) == ("asha@example.com", "New message from Shop")
    assert "Any questions left?" in mail["text"] and "Join here: " in mail["text"]
    assert "Shop wrote:" in mail["text"] and "4,999" not in mail["text"]
    assert ">You</div>" not in mail["html"]  # it speaks for itself
    await tasks.email_missed_replies_job({}, *args)
    assert len(smtp) == 1  # never twice


async def test_a_follow_up_they_saw_is_not_emailed(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis,
    smtp: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, lead, pool = await _follow_up_flow(db_session, monkeypatch)
    await _say(db_session, p, lead, "price?")
    [args] = await _run_wait(db_session, pool)
    lead.metadata_json = {**(lead.metadata_json or {}), "visitor_seen_at_ms": args[2][1] + 1}
    await db_session.commit()
    await tasks.email_missed_replies_job({}, *args)
    assert smtp == []


async def test_no_follow_up_email_without_an_address(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis,
    smtp: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, lead, pool = await _follow_up_flow(db_session, monkeypatch)
    lead.email = None
    await _say(db_session, p, lead, "price?")
    assert await _run_wait(db_session, pool) == []


async def test_follow_up_emails_are_capped_per_address(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, smtp: list[dict[str, Any]]
) -> None:
    p, lead = await _chat(db_session, visitor_seen_at_ms=NOW)
    for n in range(1, 6):
        at = NOW + n
        db_session.add(Message(project_id=p.id, subscriber_id=lead.subscriber_id, role="bot",
                               text=f"Follow-up {n}", created_at_ms=at))
        await db_session.commit()
        await reply_email.email_missed_replies(db_session, p, lead, follow_up=(at, at))
    assert len(smtp) == reply_email.FOLLOW_UPS_PER_ADDRESS_PER_DAY
    # A teammate's reply still goes out.
    db_session.add(Message(project_id=p.id, subscriber_id=lead.subscriber_id, role="agent",
                           text="Hello from Rudra", author="rudra", created_at_ms=NOW + 9))
    await db_session.commit()
    assert await reply_email.email_missed_replies(db_session, p, lead)


async def test_a_typed_email_address_is_not_their_question(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, smtp: list[dict[str, Any]]
) -> None:
    p, lead = await _chat(db_session)
    for n, said in enumerate(["asha@example.com", "+91 98765 43210"]):
        db_session.add(Message(project_id=p.id, subscriber_id="web:v1", role="lead", text=said,
                               created_at_ms=1_100 + n))
    await db_session.commit()
    assert await reply_email.email_missed_replies(db_session, p, lead)
    assert 'You asked: "hi?"' in smtp[0]["text"]
    # White text can't be read on a pale brand colour.
    assert reply_email._button_text("#fde047") == "#111827"
    assert reply_email._button_text("#0f766e") == reply_email._button_text("#04f") == "#ffffff"


async def test_ordinary_replies_reach_the_mailbox_or_are_warned_about(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, smtp: list[dict[str, Any]]
) -> None:
    p, lead = await _chat(db_session)
    assert await reply_email.email_missed_replies(db_session, p, lead)
    # No mailbox: nobody would see an ordinary reply, so the email says so.
    assert "Reply-To" not in smtp[0]["headers"]
    assert reply_email.NOT_READ in smtp[0]["html"] and "aren't read" in smtp[0]["text"]

    p.email_address = "help@shop.example.com"
    p.email_settings = {"password_enc": "x", "status": "connected"}
    db_session.add(Message(project_id=p.id, subscriber_id=lead.subscriber_id, role="agent",
                           text="Anything else?", author="rudra", created_at_ms=9_000))
    await db_session.commit()
    assert await reply_email.email_missed_replies(db_session, p, lead)
    assert smtp[1]["headers"]["Reply-To"] == "help@shop.example.com"
    assert "aren't read" not in smtp[1]["html"] + smtp[1]["text"]
