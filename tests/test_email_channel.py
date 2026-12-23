"""Email channel: reading only new, real customer emails; replying in the same thread."""

from email.message import EmailMessage
from typing import Any
from unittest.mock import AsyncMock, patch

import fakeredis.aioredis
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.flow import Flow
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.services import email_channel as mail
from app.services import email_inbox
from app.services.bot.respond import deliver_bot_message
from tests.test_chat_flows import _graph, _msg

SUPPORT = "support@shop.example.com"


def _raw(
    sender: str = "Asha <asha@gmail.com>",
    subject: str = "Where is my order?",
    body: str = "Hi, my order #4521 hasn't arrived.",
    msg_id: str = "<m1@gmail.com>",
    **headers: str,
) -> bytes:
    msg = EmailMessage()
    msg["From"] = sender
    msg["To"] = SUPPORT
    msg["Subject"] = subject
    msg["Message-ID"] = msg_id
    for k, v in headers.items():
        msg[k.replace("_", "-")] = v
    msg.set_content(body)
    return bytes(msg)


async def _project(db: AsyncSession, bot: bool = False) -> Project:
    p = Project(
        name="Shop",
        ai_enabled=True,
        email_address=SUPPORT,
        email_settings={
            "provider": "gmail",
            "username": SUPPORT,
            "imap_host": "imap.gmail.com",
            "imap_port": 993,
            "smtp_host": "smtp.gmail.com",
            "smtp_port": 465,
            "folder": "HelpAssist",
            "password_enc": mail.encrypt_password("app-pass"),
            "status": "connected",
            "bot_enabled": bot,
            "last_uid": 0,
        },
    )
    db.add(p)
    await db.commit()
    return p


def test_password_is_encrypted_and_readable_back() -> None:
    token = mail.encrypt_password("abcd efgh ijkl mnop")
    assert "abcd" not in token
    assert mail.decrypt_password(token) == "abcd efgh ijkl mnop"


def test_parsing_keeps_only_the_new_reply_and_spots_robots() -> None:
    quoted = (
        "Thanks, that works!\n\n"
        "On Mon, 7 Dec 2026 at 10:00, Shop <support@shop.example.com> wrote:\n"
        "> Your order ships today."
    )
    parsed = mail.parse_email(
        _raw(body=quoted, In_Reply_To="<a@shop>", References="<x@y> <a@shop>")
    )
    assert parsed is not None
    assert parsed.text == "Thanks, that works!"
    assert parsed.from_email == "asha@gmail.com" and parsed.from_name == "Asha"
    assert parsed.in_reply_to == "<a@shop>" and parsed.references == ["<x@y>", "<a@shop>"]
    assert parsed.automated is False

    assert mail.parse_email(_raw(Auto_Submitted="auto-replied")).automated  # type: ignore[union-attr]
    assert mail.parse_email(_raw(List_Unsubscribe="<https://x>")).automated  # type: ignore[union-attr]
    assert mail.parse_email(_raw(sender="noreply@courier.com")).automated  # type: ignore[union-attr]
    assert mail.reply_subject("Re: Hi") == "Re: Hi" and mail.reply_subject("Hi") == "Re: Hi"


async def test_email_becomes_a_conversation_once(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session)
    parsed = mail.parse_email(_raw())
    assert parsed is not None
    assert await email_inbox.import_email(db_session, p, parsed, bot_on=False)
    assert not await email_inbox.import_email(db_session, p, parsed, bot_on=False)  # same email

    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "email:asha@gmail.com"))
    assert lead is not None and lead.channel == "email" and lead.email == "asha@gmail.com"
    assert lead.first_name == "Asha"
    assert lead.metadata_json["email_thread"]["subject"] == "Where is my order?"
    msgs = (await db_session.scalars(select(Message).where(Message.project_id == p.id))).all()
    assert len(msgs) == 1
    assert msgs[0].text.startswith("Subject: Where is my order?")
    assert "#4521" in msgs[0].text


async def test_bot_answers_new_emails_but_never_robots(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session, bot=True)
    with patch("app.services.bot.respond.run_bot", new=AsyncMock()) as run_bot:
        out_of_office = mail.parse_email(_raw(msg_id="<ooo@x>", Auto_Submitted="auto-replied"))
        assert out_of_office is not None
        await email_inbox.import_email(db_session, p, out_of_office, bot_on=True)
        run_bot.assert_not_called()

        real = mail.parse_email(_raw(msg_id="<real@x>"))
        assert real is not None
        await email_inbox.import_email(db_session, p, real, bot_on=True)
        run_bot.assert_awaited_once()


async def test_bot_reply_goes_out_by_email_in_the_same_thread(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session, bot=True)
    parsed = mail.parse_email(_raw(References="<older@gmail.com>"))
    assert parsed is not None
    await email_inbox.import_email(db_session, p, parsed, bot_on=False)
    lead = await db_session.scalar(select(Lead).where(Lead.channel == "email"))
    assert lead is not None

    sent: list[Any] = []
    with patch.object(mail, "send", new=AsyncMock(side_effect=lambda cfg, msg: sent.append(msg))):
        ok = await deliver_bot_message(
            db_session, p, lead, "It ships tomorrow.", 1,
            sources=[{"type": "source", "label": "Shipping", "url": "https://shop/help/1"},
                     {"type": "actions", "kind": "solved"}],
        )
    assert ok and len(sent) == 1
    msg = sent[0]
    assert msg["To"] == "asha@gmail.com"
    assert msg["From"].endswith(SUPPORT + ">")
    assert msg["Subject"] == "Re: Where is my order?"
    assert msg["In-Reply-To"] == "<m1@gmail.com>"
    assert "<older@gmail.com>" in msg["References"]
    assert msg["Auto-Submitted"] == "auto-replied"
    body = msg.get_body(preferencelist=("plain",)).get_content()
    assert "It ships tomorrow." in body and "Shipping: https://shop/help/1" in body
    bot_msg = await db_session.scalar(select(Message).where(Message.role == "bot"))
    assert bot_msg is not None and bot_msg.mid == msg["Message-ID"]


async def test_agent_reply_is_emailed(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session)
    parsed = mail.parse_email(_raw())
    assert parsed is not None
    await email_inbox.import_email(db_session, p, parsed, bot_on=False)
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(p.id)

    sent: list[Any] = []
    with patch.object(mail, "send", new=AsyncMock(side_effect=lambda cfg, msg: sent.append(msg))):
        r = await api_client.post(
            "/api/inbox/threads/email:asha@gmail.com/reply", json={"text": "Checking now!"}
        )
    assert r.status_code == 200, r.text
    assert len(sent) == 1 and sent[0]["Auto-Submitted"] is None
    assert "Checking now!" in sent[0].get_body(preferencelist=("plain",)).get_content()

    with patch.object(mail, "send", new=AsyncMock(side_effect=mail.MailboxError("Reconnect"))):
        r = await api_client.post(
            "/api/inbox/threads/email:asha@gmail.com/reply", json={"text": "Again"}
        )
    assert r.status_code == 502 and "Reconnect" in r.text


async def test_connect_mailbox_checks_login_and_starts_from_now(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = Project(name="Shop")
    other = Project(name="Other", email_address="taken@x.com", email_settings={})
    db_session.add_all([p, other])
    await db_session.commit()
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(p.id)

    bad = AsyncMock(side_effect=mail.MailboxError("The mailbox rejected the login."))
    with patch.object(mail, "check_connection", new=bad):
        r = await api_client.put(
            "/api/email/settings", json={"address": SUPPORT, "password": "wrong"}
        )
    assert r.status_code == 400 and "rejected" in r.text

    r = await api_client.put(
        "/api/email/settings", json={"address": "taken@x.com", "password": "x"}
    )
    assert r.status_code == 409

    with patch.object(mail, "check_connection", new=AsyncMock(return_value=(7, 42))):
        r = await api_client.put(
            "/api/email/settings",
            json={"address": SUPPORT, "password": "abcd efgh", "bot_enabled": True},
        )
    assert r.status_code == 200, r.text
    view = r.json()
    assert view["connected"] and view["bot_enabled"] and view["folder"] == "HelpAssist"
    assert "password" not in str(view).lower().replace("password_enc", "")
    await db_session.refresh(p)
    assert p.email_settings["last_uid"] == 41  # emails already in the label are skipped
    assert "abcd" not in str(p.email_settings)

    # Turning the bot off needs no new password and no new login.
    with patch.object(mail, "check_connection", new=AsyncMock()) as check:
        r = await api_client.put(
            "/api/email/settings", json={"address": SUPPORT, "bot_enabled": False}
        )
    assert r.status_code == 200 and r.json()["bot_enabled"] is False
    check.assert_not_called()

    r = await api_client.delete("/api/email/settings")
    assert r.json()["connected"] is False
    await db_session.refresh(p)
    assert p.email_address is None and p.email_settings == {}


async def test_new_topic_email_lets_the_bot_answer_again(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session, bot=True)
    first = mail.parse_email(_raw())
    assert first is not None
    await email_inbox.import_email(db_session, p, first, bot_on=False)
    lead = await db_session.scalar(select(Lead).where(Lead.channel == "email"))
    assert lead is not None
    lead.bot_paused_at = 123  # a teammate replied
    await db_session.commit()

    with patch("app.services.bot.respond.run_bot", new=AsyncMock()):
        reply = mail.parse_email(
            _raw(subject="Re: Where is my order?", msg_id="<r2@x>", In_Reply_To="<m1@gmail.com>")
        )
        assert reply is not None
        await email_inbox.import_email(db_session, p, reply, bot_on=True)
        assert lead.bot_paused_at == 123  # a reply in the same thread: the human keeps it

        new_topic = mail.parse_email(_raw(subject="Return policy", msg_id="<n3@x>"))
        assert new_topic is not None
        await email_inbox.import_email(db_session, p, new_topic, bot_on=True)
        assert lead.bot_paused_at is None


def test_chat_formatting_becomes_clean_email() -> None:
    t = "Policy:\n\n* **Returns within 30 days** are accepted."
    assert mail.plain_text(t) == "Policy:\n\n• Returns within 30 days are accepted."
    msg = mail.build_reply(
        mail.MailboxConfig("a@b.co", "a@b.co", "p", "i", 993, "s", 465), "c@d.co", "Hi", t,
        "", [], automated=True,
    )
    assert "**" not in msg.get_body(preferencelist=("plain",)).get_content()
    assert "<strong>Returns within 30 days</strong>" in msg.get_body(
        preferencelist=("html",)
    ).get_content()


async def test_fake_senders_are_flagged_and_never_answered(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session, bot=True)
    fake = mail.parse_email(
        _raw(Authentication_Results="mx.google.com; spf=fail smtp.mailfrom=x; dmarc=fail")
    )
    real = mail.parse_email(
        _raw(msg_id="<ok@x>", Authentication_Results="mx.google.com; dkim=pass; spf=pass")
    )
    assert fake is not None and fake.unverified
    assert real is not None and not real.unverified
    assert mail.parse_email(_raw(msg_id="<n@x>")).unverified is False  # type: ignore[union-attr]

    with patch("app.services.bot.respond.run_bot", new=AsyncMock()) as run_bot:
        await email_inbox.import_email(db_session, p, fake, bot_on=True)
        run_bot.assert_not_called()
    msg = await db_session.scalar(select(Message).where(Message.role == "lead"))
    assert msg is not None and msg.text.startswith("⚠ Unverified sender")


async def test_bot_email_replies_are_capped(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session, bot=True)
    with patch("app.services.bot.respond.run_bot", new=AsyncMock()) as run_bot:
        for i in range(8):
            parsed = mail.parse_email(_raw(subject=f"Question {i}", msg_id=f"<q{i}@x>"))
            assert parsed is not None
            await email_inbox.import_email(db_session, p, parsed, bot_on=True)
    assert run_bot.await_count == email_inbox.BOT_REPLIES_PER_SENDER_PER_HOUR
    # Every email still reaches the team.
    count = len((await db_session.scalars(select(Message).where(Message.role == "lead"))).all())
    assert count == 8


def test_unsafe_attachments_stay_out() -> None:
    msg = EmailMessage()
    msg["From"] = "asha@gmail.com"
    msg["Subject"] = "Files"
    msg["Message-ID"] = "<f@x>"
    msg.set_content("See attached")
    msg.add_attachment(b"%PDF-1.4 " * 3000, maintype="application", subtype="pdf",
                       filename="../../Invoice #1.pdf")
    msg.add_attachment(b"MZ" * 3000, maintype="application", subtype="octet-stream",
                       filename="setup.exe")
    msg.add_attachment(b"<svg onload=alert(1)>" * 1000, maintype="image", subtype="svg+xml",
                       filename="logo.svg")
    parsed = mail.parse_email(bytes(msg))
    assert parsed is not None
    assert [a[0] for a in parsed.attachments] == ["Invoice_1.pdf"]
    assert parsed.blocked_files == ["setup.exe", "logo.svg"]


def test_mail_servers_must_be_public() -> None:
    import pytest

    for host in ("127.0.0.1", "10.1.2.3", "169.254.169.254", "localhost"):
        with pytest.raises(mail.MailboxError):
            mail.assert_public_host(host, 993)


async def test_signature_and_cc_on_replies(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session, bot=True)
    p.email_settings = {**(p.email_settings or {}), "signature": "Thanks,\n{name}\nShop Support"}
    await db_session.commit()
    # Asha copies her husband (and our own address, which must be ignored).
    parsed = mail.parse_email(
        _raw(Cc=f"Ravi <ravi@gmail.com>, {SUPPORT.upper()}, not-an-address")
    )
    assert parsed is not None and parsed.others == [SUPPORT, "ravi@gmail.com"]
    await email_inbox.import_email(db_session, p, parsed, bot_on=False)
    lead = await db_session.scalar(select(Lead).where(Lead.channel == "email"))
    assert lead is not None
    assert lead.metadata_json["email_thread"]["cc"] == ["ravi@gmail.com"]

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(p.id)
    thread = (await api_client.get("/api/inbox/threads/email:asha@gmail.com")).json()
    assert thread["lead"]["email_cc"] == ["ravi@gmail.com"]

    sent: list[Any] = []
    capture = AsyncMock(side_effect=lambda cfg, msg: sent.append(msg))
    with patch.object(mail, "send", new=capture):
        r = await api_client.post(
            "/api/inbox/threads/email:asha@gmail.com/reply", json={"text": "On its way."}
        )
        assert r.status_code == 200, r.text
        # The bot never copies anyone.
        await db_session.refresh(lead)
        await deliver_bot_message(db_session, p, lead, "Anything else?", 1)
    teammate, bot = sent
    assert teammate["Cc"] == "ravi@gmail.com" and bot["Cc"] is None
    body = teammate.get_body(preferencelist=("plain",)).get_content()
    assert "On its way.\n\nThanks,\n" in body and "Shop Support" in body
    assert "Shop Support" in bot.get_body(preferencelist=("plain",)).get_content()

    # The teammate can change who is copied; bad addresses are refused.
    with patch.object(mail, "send", new=capture):
        r = await api_client.post(
            "/api/inbox/threads/email:asha@gmail.com/reply",
            json={"text": "x", "cc": ["oops"]},
        )
        assert r.status_code == 400
        r = await api_client.post(
            "/api/inbox/threads/email:asha@gmail.com/reply",
            json={"text": "Adding our courier.", "cc": ["ravi@gmail.com", "Courier@Ship.in"]},
        )
    assert r.status_code == 200 and sent[-1]["Cc"] == "ravi@gmail.com, courier@ship.in"

    # Ravi answers the thread: it lands in Asha's conversation, for the team (no bot).
    ravi = mail.parse_email(
        _raw(
            sender="Ravi <ravi@gmail.com>",
            subject="Re: Where is my order?",
            body="I can collect it.",
            msg_id="<r1@gmail.com>",
            In_Reply_To=sent[-1]["Message-ID"],
        )
    )
    assert ravi is not None
    with patch("app.services.bot.respond.run_bot", new=AsyncMock()) as run_bot:
        assert await email_inbox.import_email(db_session, p, ravi, bot_on=True)
    run_bot.assert_not_called()
    leads = (await db_session.scalars(select(Lead).where(Lead.channel == "email"))).all()
    assert len(leads) == 1
    await db_session.refresh(leads[0])
    assert leads[0].needs_human
    last = await db_session.scalar(
        select(Message).where(Message.role == "lead").order_by(Message.id.desc())
    )
    assert last is not None and "ravi@gmail.com" in last.text and "I can collect it." in last.text


def test_signature_text() -> None:
    assert mail.with_signature("Hi", "", "Ana") == "Hi"
    assert mail.with_signature("Hi", "— {name}", "Ana") == "Hi\n\n— Ana"
    assert mail.clean_cc(["A@x.com", "a@x.com", "bad", "me@x.com"], {"me@x.com"}) == ["a@x.com"]


def test_email_formatting_italic_and_links() -> None:
    t = "See _our guide_ at [the help page](https://x.co/a_b_c?q=1&r=2) or https://x.co/_p_."
    html_out = mail._html_body(t)
    assert "<em>our guide</em>" in html_out
    assert '<a href="https://x.co/a_b_c?q=1&amp;r=2">the help page</a>' in html_out
    # Underscores inside a web address are left alone.
    assert '<a href="https://x.co/_p_.">' in html_out and "<em>p</em>" not in html_out
    assert mail.plain_text(t).startswith("See our guide at the help page (https://x.co/a_b_c")
    # Text can't inject markup, and link targets stay http(s) only.
    bad = mail._html_body('<b>hi</b> [x](javascript:alert(1)) "q"')
    assert "<b>" not in bad and 'href="javascript' not in bad


async def test_composer_details_and_bcc(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session)
    p.email_settings = {**(p.email_settings or {}), "from_name": "Shop Support"}
    await db_session.commit()
    parsed = mail.parse_email(_raw(Cc="Ravi <ravi@gmail.com>"))
    assert parsed is not None
    await email_inbox.import_email(db_session, p, parsed, bot_on=False)
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(p.id)

    lead = (await api_client.get("/api/inbox/threads/email:asha@gmail.com")).json()["lead"]
    assert lead["email_compose"] == {
        "from_address": SUPPORT,
        "from_name": "Shop Support",
        "to": "asha@gmail.com",
        "subject": "Re: Where is my order?",
    }

    sent: list[Any] = []
    with patch.object(mail, "send", new=AsyncMock(side_effect=lambda cfg, msg: sent.append(msg))):
        r = await api_client.post(
            "/api/inbox/threads/email:asha@gmail.com/reply",
            json={"text": "Done.", "bcc": ["Boss@Shop.in", "ravi@gmail.com", "asha@gmail.com"]},
        )
        assert r.status_code == 200, r.text
        # BCC is for one reply only: the next reply has none.
        r = await api_client.post(
            "/api/inbox/threads/email:asha@gmail.com/reply", json={"text": "Next."}
        )
        bad = await api_client.post(
            "/api/inbox/threads/email:asha@gmail.com/reply", json={"text": "x", "bcc": ["nope"]}
        )
    assert bad.status_code == 400
    first, second = sent
    # People already on To or Cc are never hidden copies too.
    assert first["Bcc"] == "boss@shop.in" and first["Cc"] == "ravi@gmail.com"
    assert second["Bcc"] is None


async def test_a_new_topic_is_not_the_answer_to_an_automation(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    """An automation asked for an order number. A separate email goes to the bot; a reply in
    that conversation is still taken as the answer."""
    p = await _project(db_session, bot=True)
    graph = _graph(
        [{"id": "q", "type": "ask", "data": {"text": "Order number?", "save": ""}},
         _msg("m", "Thanks, {{message}}")],
        [("t", "next", "q"), ("q", "next", "m")],
        channels=["email"],
    )
    db_session.add(
        Flow(project_id=p.id, name="Refund", trigger_type="message_contains", keyword="refund",
             status="published", enabled=True, draft_graph=graph, published_graph=graph)
    )
    await db_session.commit()
    sent: list[Any] = []

    def _texts() -> list[str]:
        return [m.get_body(preferencelist=("plain",)).get_content().strip() for m in sent]

    async def _receive(**raw: str) -> None:
        email = mail.parse_email(_raw(**raw))
        assert email is not None
        await email_inbox.import_email(db_session, p, email, bot_on=True)

    with (
        patch("app.services.bot.respond.run_bot", new=AsyncMock()) as bot,
        patch.object(mail, "send", new=AsyncMock(side_effect=lambda cfg, msg: sent.append(msg))),
    ):
        await _receive(subject="Refund", body="I want a refund", msg_id="<a@x>")
        assert (_texts(), bot.await_count) == (["Order number?\n\nPowered by HelpAssist"], 0)
        p.widget_settings = {**(p.widget_settings or {}), "email_powered_by": False}
        await _receive(subject="Course", body="What does it cost?", msg_id="<b@x>")
        assert (len(sent), bot.await_count) == (1, 1)
        await _receive(
            subject="Re: Refund", body="1234", msg_id="<c@x>", In_Reply_To=sent[0]["Message-ID"]
        )
        assert (_texts()[-1], bot.await_count) == ("Thanks, 1234", 1)
        # Too many automatic emails: it stays quiet, and the team is told to answer.
        lead = await db_session.scalar(select(Lead).where(Lead.channel == "email"))
        assert lead is not None and lead.needs_human is False
        flow = await db_session.scalar(select(Flow))
        assert flow is not None
        again = {"id": "t", "type": "trigger", "data": {"channels": ["email"], "repeat": True}}
        flow.published_graph = {**graph, "nodes": [again, *graph["nodes"][1:]]}
        await db_session.commit()
        with patch("app.services.email_inbox.bot_reply_allowed", new=AsyncMock(return_value=False)):
            await _receive(subject="Again", body="refund please", msg_id="<d@x>")
        assert (len(sent), lead.needs_human) == (2, True)


def test_powered_by_is_apart_from_the_message_in_a_preview() -> None:
    page = mail._html_body("Your order number?", powered_by=True)
    assert "number?&nbsp;<div" in page and "HelpAssist" in page
    assert "HelpAssist" not in mail._html_body("Your order number?")
