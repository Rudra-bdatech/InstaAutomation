"""A teammate reply the visitor didn't read reaches them by email, with a link back to the chat."""

import re
import time
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import fakeredis.aioredis
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.core.security import create_email_optout_token, verify_widget_token
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.team import TeamUser
from app.services import email as email_svc
from app.services import email_channel, email_inbox, email_tracking, reply_email
from app.services.bot.respond import deliver_bot_message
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


# --- Ordinary email replies go back to the website chat they belong to ----------------------------


SES_ID = "0109019b4a1c2d3e-1111aaaa-2222-3333-4444-555566667777-000000"


async def _emailed_chats(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> tuple[Project, dict[str, Lead], list[dict[str, Any]]]:
    """Two visitors in one project, each emailed a teammate's reply they missed."""
    s = get_settings()
    monkeypatch.setattr(s, "SMTP_HOST", "smtp.example.test")
    monkeypatch.setattr(s, "SES_FROM_EMAIL", "hello@mail.example.com")
    monkeypatch.setattr(reply_email, "domain_accepts_mail", AsyncMock(return_value=True))
    sent: list[dict[str, Any]] = []

    async def fake_send(to: str, subject: str, text: str, html: str, **kw: Any) -> list[str]:
        sent.append({"to": to, "subject": subject, "text": text, "html": html})
        return [f"own-{len(sent)}@mail.example.com", f"{SES_ID}-{len(sent)}"]

    monkeypatch.setattr(reply_email, "send_email", fake_send)
    p = Project(name="Shop", widget_key="k7", ai_enabled=True,
                email_address="help@shop.example.com",
                email_settings={"password_enc": "x", "status": "connected"})
    db.add(p)
    await db.flush()
    chats = {}
    for name in ("asha", "ravi"):
        chats[name] = Lead(project_id=p.id, subscriber_id=f"web:{name}", channel="web",
                           first_name=name, email=f"{name}@example.com")
        db.add(chats[name])
        await db.flush()
        db.add(Message(project_id=p.id, subscriber_id=f"web:{name}", role="agent",
                       text=f"Hello {name}", author="rudra", created_at_ms=2_000))
        await db.commit()
        assert await reply_email.email_missed_replies(db, p, chats[name])
    return p, chats, sent


async def _email_in(
    db: AsyncSession, p: Project, sender: str, answers: str, text: str = "Yes please",
    bot_on: bool = False, **changes: Any,
) -> None:
    mail_in = email_channel.InboundEmail(
        message_id=f"<{sender}-{text}@gmail.com>", from_email=sender, from_name="", text=text,
        subject="Re: New reply from Shop", in_reply_to=answers, references=[answers],
        attachments=[], automated=False,
    )
    for key, value in changes.items():
        setattr(mail_in, key, value)
    await email_inbox.import_email(db, p, mail_in, bot_on=bot_on)


async def _said_in(db: AsyncSession, subscriber_id: str) -> list[str]:
    return list(await db.scalars(select(Message.text).where(
        Message.subscriber_id == subscriber_id, Message.role == "lead").order_by(Message.id)))


async def test_an_email_reply_joins_its_own_website_chat(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, chats, _ = await _emailed_chats(db_session, monkeypatch)
    # Amazon SES replaces our id with its own; other servers keep ours. Both are recognised.
    await _email_in(db_session, p, "asha@example.com",
                    f"<{SES_ID}-1@ap-south-1.amazonses.com>", "From Asha")
    await _email_in(db_session, p, "Ravi@Example.com", "<own-2@mail.example.com>", "From Ravi")
    assert await _said_in(db_session, "web:asha") == ["From Asha"]
    assert await _said_in(db_session, "web:ravi") == ["From Ravi"]
    assert len(list(await db_session.scalars(select(Lead)))) == 2  # no extra chats
    asha = chats["asha"]
    await db_session.refresh(asha)
    assert asha.needs_human and (asha.metadata_json or {})["visitor_seen_at_ms"] == 2_000


async def test_an_email_reply_never_reaches_someone_elses_chat(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, _, _ = await _emailed_chats(db_session, monkeypatch)
    ashas = "<own-1@mail.example.com>"
    # Ravi answers an email that was sent to Asha (she forwarded it, or the id leaked).
    await _email_in(db_session, p, "ravi@example.com", ashas, "Not mine")
    # Someone pretends to be Asha: the mailbox's sender checks failed.
    await _email_in(db_session, p, "asha@example.com", ashas, "I am Asha", unverified=True)
    # Asha writes about something else, not answering our email.
    await _email_in(db_session, p, "asha@example.com", "<other@x.com>", "New question")
    # The same people in another project stay apart.
    other = Project(name="Other", widget_key="k8", email_address="hi@other.example.com",
                    email_settings={"password_enc": "x", "status": "connected"})
    db_session.add(other)
    await db_session.commit()
    await _email_in(db_session, other, "asha@example.com", ashas, "Wrong project")
    assert await _said_in(db_session, "web:asha") == []
    assert await _said_in(db_session, "web:ravi") == []
    assert len(await _said_in(db_session, "email:asha@example.com")) == 3


async def test_the_answer_to_an_email_reply_goes_back_by_email(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, chats, sent = await _emailed_chats(db_session, monkeypatch)
    asked: list[str] = []

    async def bot(db: AsyncSession, project: Project, lead: Lead, text: str, now_ms: int) -> None:
        asked.append(text)
        await deliver_bot_message(db, project, lead, "It costs Rs 4,999", now_ms)

    monkeypatch.setattr("app.services.bot.respond.run_bot", bot)
    ref = "<own-1@mail.example.com>"
    await _email_in(db_session, p, "asha@example.com", ref, "How much?", bot_on=True)
    assert asked == ["How much?"] and len(sent) == 3
    assert sent[2]["to"] == "asha@example.com" and "Rs 4,999" in sent[2]["text"]
    assert 'You asked: "How much?"' in sent[2]["text"] and "New reply" in sent[2]["subject"]
    assert chats["asha"].needs_human is False
    # Their answer to that email finds the same chat again.
    await _email_in(db_session, p, "asha@example.com", "<own-3@mail.example.com>", "Thanks",
                    bot_on=False)
    assert await _said_in(db_session, "web:asha") == ["How much?", "Thanks"]
    assert chats["asha"].needs_human is True and len(sent) == 3  # the bot is off: a person
    # Out-of-office replies are kept, never answered, and can't start an endless exchange.
    await _email_in(db_session, p, "asha@example.com", ref, "I am away", bot_on=True,
                    automated=True)
    assert len(asked) == 1 and len(sent) == 3
    for n in range(8):
        await _email_in(db_session, p, "asha@example.com", ref, f"Loop {n}", bot_on=True)
    assert len(sent) == 2 + email_inbox.BOT_REPLIES_PER_SENDER_PER_HOUR


async def test_send_email_returns_the_ids_a_reply_can_use(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "SES_FROM_EMAIL", "hello@mail.example.com")
    for accepted, extra in ((f"Ok {SES_ID}", [SES_ID]), ("2.0.0 queued", []), ("OK", [])):
        monkeypatch.setattr(email_svc, "_send_sync", lambda _msg, said=accepted: said)
        ids = await email_svc.send_email("a@b.co", "Hi", "Hi", "<p>Hi</p>", from_name="Shop")
        assert ids[0].endswith("@mail.example.com") and ids[1:] == extra
    # The mail server's own words are read from the real SMTP conversation.
    monkeypatch.setattr(email_svc.smtplib.SMTP, "data", lambda _self, _msg: (250, b"Ok abc"))
    smtp = email_svc._Smtp()
    assert smtp.data(b"x") == (250, b"Ok abc") and smtp.accepted == "Ok abc"
    assert email_svc.reply_keys([f"<{SES_ID}@ap-south-1.amazonses.com>", "<x@y.z>", ""]) == {
        SES_ID, "x@y.z"}


async def test_the_inbox_shows_what_went_by_email(
    api_client: AsyncClient, db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis, monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, chats, _ = await _emailed_chats(db_session, monkeypatch)
    asha = chats["asha"]
    # Typed on the website, then answered there: nothing to label.
    for role, at in (("lead", 500), ("agent", 1_000)):
        db_session.add(Message(project_id=p.id, subscriber_id="web:asha", role=role,
                               text=f"typed {role}", created_at_ms=at))
    await db_session.commit()
    await _email_in(db_session, p, "asha@example.com", "<own-1@mail.example.com>", "From Gmail")

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )

    async def shown() -> tuple[dict[str, bool], bool]:
        r = await api_client.get("/api/inbox/threads/web:asha", headers={"X-Project-Id": str(p.id)})
        assert r.status_code == 200
        body = r.json()
        labels = {m["text"]: m["by_email"] for m in body["messages"]}
        return labels, body["lead"]["emails_missed_replies"]

    labels, will_email = await shown()
    assert labels == {
        "typed lead": False, "typed agent": False, "Hello asha": True, "From Gmail": True,
    }
    assert will_email is True
    # They opted out of these emails: don't promise one.
    await db_session.refresh(asha)
    asha.metadata_json = {**(asha.metadata_json or {}), reply_email.OPTOUT_KEY: True}
    await db_session.commit()
    assert (await shown())[1] is False


async def test_opening_the_email_turns_the_ticks_blue(
    api_client: AsyncClient, db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis, monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, chats, sent = await _emailed_chats(db_session, monkeypatch)
    assert "/e/o/" not in sent[0]["html"]  # the switch is off: no tracking image
    asha, ravi = chats["asha"], chats["ravi"]
    p.email_settings = {**(p.email_settings or {}), "track_opens": True}
    for at, text in ((3_000, "First"), (4_000, "Second")):
        db_session.add(Message(project_id=p.id, subscriber_id="web:asha", role="agent",
                               text=text, author="rudra", created_at_ms=at))
    await db_session.commit()
    assert await reply_email.email_missed_replies(db_session, p, asha)
    found = re.search(r'/e/o/([^"]+)\.gif', sent[-1]["html"])
    assert found is not None
    data = email_tracking.read_token(found.group(1))
    assert data is not None
    emailed_at = await db_session.scalar(
        select(Message.emailed_at_ms).where(Message.text == "Second"))
    assert emailed_at is not None
    browser = "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Firefox/11.0 (via ggpht.com GoogleImageProxy)"

    async def load(agent: str, after_ms: int) -> tuple[str, Any, Any]:
        result = await email_tracking.record(db_session, data[0], data[1], clicked=False,
                                             user_agent=agent, now_ms=emailed_at + after_ms)
        await db_session.refresh(asha)
        meta = asha.metadata_json or {}
        return result, meta.get("visitor_delivered_at_ms"), meta.get("visitor_seen_at_ms")

    # A filter scanning it on arrival, or Apple Mail fetching it: it arrived, nothing more.
    assert await load(browser, 1_000) == ("delivered", 4_000, None)
    assert await load("Mozilla/5.0", 60_000) == ("delivered", 4_000, None)
    # They open it: both replies in that email are read.
    assert await load(browser, 60_000) == ("opened", 4_000, 4_000)
    await db_session.refresh(ravi)
    assert "visitor_seen_at_ms" not in (ravi.metadata_json or {})  # only their own chat
    # A made-up reference, or another project's, does nothing.
    for project_id, ref in ((p.id, "#x"), (p.id, "#999"), (p.id + 1, data[1])):
        assert await email_tracking.record(
            db_session, project_id, ref, clicked=False, user_agent=browser) == "ignored"
    # The image itself is served.
    r = await api_client.get(f"/e/o/{found.group(1)}.gif", headers={"user-agent": browser})
    assert r.status_code == 200 and r.headers["content-type"] == "image/gif"


async def test_the_list_shows_when_a_chat_moves_to_email_and_back(
    api_client: AsyncClient, db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis, monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, chats, _ = await _emailed_chats(db_session, monkeypatch)
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(p.id)
    db_session.add(Lead(project_id=p.id, subscriber_id="web:new", channel="web"))
    await db_session.commit()

    async def says(role: str, text: str) -> None:
        db_session.add(Message(project_id=p.id, subscriber_id="web:asha", role=role, text=text,
                               created_at_ms=int(time.time() * 1000)))
        await db_session.commit()

    async def on_email() -> dict[str, bool]:
        rows = (await api_client.get("/api/inbox/threads")).json()
        return {r["subscriber_id"]: r["on_email"] for r in rows}

    assert await on_email() == {"web:asha": True, "web:ravi": True, "web:new": False}
    await says("lead", "Back on the website")
    assert (await on_email())["web:asha"] is False
    # A reply only counts once it has really been emailed.
    await says("agent", "Hello again")
    assert (await on_email())["web:asha"] is False
    await db_session.refresh(chats["asha"])
    assert await reply_email.email_missed_replies(db_session, p, chats["asha"])
    assert (await on_email())["web:asha"] is True
    await says("agent", "One more thing")  # not emailed yet: no flicker back
    assert (await on_email())["web:asha"] is True
    lead = (await api_client.get("/api/inbox/threads/web:asha")).json()["lead"]
    assert lead["used_email"] is True
