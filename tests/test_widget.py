"""Website chat widget: origin checks, visitor sessions, messages, and agent replies."""

import re
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.widget import DOODLE_WALLPAPERS, handoff_frame
from app.core.config import get_settings
from app.core.security import WidgetVisitor, create_widget_token, widget_identity_hash
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project

SITE = "https://shop.example.com"


@pytest.fixture
async def site_project(db_session: AsyncSession) -> Project:
    project = Project(
        name="Shop",
        widget_key="key123",
        widget_origins=[SITE],
        widget_settings={"title": "Shop help", "color": "#0f766e"},
    )
    db_session.add(project)
    await db_session.commit()
    return project


@pytest.fixture
def arq_pool(api_client: AsyncClient) -> MagicMock:
    pool = MagicMock()
    pool.enqueue_job = AsyncMock()
    transport: Any = api_client._transport
    transport.app.state.arq = pool
    return pool


async def _session(
    client: AsyncClient, token: str | None = None, **extra: Any
) -> dict[str, Any]:
    resp = await client.post(
        "/api/widget/key123/session", json={"token": token, **extra}, headers={"Origin": SITE}
    )
    assert resp.status_code == 200
    return dict(resp.json())


async def test_config_only_for_allowed_websites(
    api_client: AsyncClient, site_project: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    ok = await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})
    cfg = ok.json()
    assert cfg["title"] == "Shop help"
    assert cfg["color"] == "#0f766e"
    assert cfg["greeting"] == "Hi! How can we help you today?"
    assert cfg["team_avatars"] == []
    assert cfg["reply_time"] is None
    assert cfg["ask_contact"] is False
    assert cfg["theme"] == "light"
    evil = await api_client.get(
        "/api/widget/key123/config", headers={"Origin": "https://evil.example"}
    )
    assert evil.status_code == 403
    assert (await api_client.get("/api/widget/key123/config")).status_code == 403
    # Same-origin GETs carry no Origin header, only a Referer.
    by_referer = await api_client.get(
        "/api/widget/key123/config", headers={"Referer": f"{SITE}/products/1"}
    )
    assert by_referer.status_code == 200
    assert (
        await api_client.get("/api/widget/nope/config", headers={"Origin": SITE})
    ).status_code == 404
    # InstaFlow's own origin always works, for testing the widget.
    own = get_settings().BASE_URL.rstrip("/")
    resp = await api_client.get("/api/widget/key123/config", headers={"Origin": own})
    assert resp.status_code == 200


async def test_session_creates_no_contact_until_first_message(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    first = await _session(api_client)
    assert first["messages"] == []
    assert list(await db_session.scalars(select(Lead))) == []

    resp = await api_client.post(
        "/api/widget/messages",
        json={"token": first["token"], "text": "  Do you ship to Pune?  "},
        headers={"Origin": SITE},
    )
    assert resp.status_code == 200

    lead = await db_session.scalar(select(Lead))
    assert lead is not None and lead.channel == "web"
    assert lead.subscriber_id.startswith("web:") and lead.project_id == site_project.id
    arq_pool.enqueue_job.assert_awaited_once()
    assert arq_pool.enqueue_job.await_args.args[:4] == (
        "widget_bot_reply",
        site_project.id,
        lead.subscriber_id,
        "Do you ship to Pune?",
    )

    # Same browser comes back: same conversation, with history.
    again = await _session(api_client, first["token"])
    assert again["token"] == first["token"]
    assert [m["text"] for m in again["messages"]] == ["Do you ship to Pune?"]


async def test_token_from_another_project_starts_a_new_visitor(
    api_client: AsyncClient,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    other_token = create_widget_token(WidgetVisitor(site_project.id + 99, "abc"))
    data = await _session(api_client, other_token)
    assert data["token"] != other_token


async def test_message_rejects_forged_token_wrong_site_and_flooding(
    api_client: AsyncClient,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    async def send(token: str, origin: str = SITE) -> int:
        resp = await api_client.post(
            "/api/widget/messages",
            json={"token": token, "text": "hi"},
            headers={"Origin": origin},
        )
        return resp.status_code

    assert await send("forged") == 401
    token = (await _session(api_client))["token"]
    assert await send(token, "https://evil.example") == 403
    statuses = [await send(token) for _ in range(16)]
    assert statuses[:15] == [200] * 15 and statuses[15] == 429


async def test_cors_preflight_and_headers(
    api_client: AsyncClient, site_project: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    pre = await api_client.options(
        "/api/widget/messages",
        headers={"Origin": SITE, "Access-Control-Request-Method": "POST"},
    )
    assert pre.status_code == 204
    assert pre.headers["access-control-allow-origin"] == SITE
    assert "content-type" in pre.headers["access-control-allow-headers"].lower()
    # Admin API gets no CORS headers.
    admin = await api_client.get("/api/projects", headers={"Origin": SITE})
    assert "access-control-allow-origin" not in admin.headers


async def test_widget_script_and_preview_page(api_client: AsyncClient) -> None:
    resp = await api_client.get("/widget.js")
    assert resp.status_code == 200
    assert "javascript" in resp.headers["content-type"]
    assert "attachShadow" in resp.text

    page = await api_client.get("/widget/test?key=key123")
    assert "data-key='key123'" in page.text
    injected = await api_client.get("/widget/test?key=x'><script>alert(1)</script>")
    assert injected.status_code == 400

    live = await api_client.get(
        "/widget/test",
        params={
            "key": "key123",
            "embedded": "true",
            "title": "Shop' onload='alert(1)",
            "color": "red;evil",
            "greeting": "<b>Hi</b>",
        },
    )
    assert "data-open='1'" in live.text
    assert "data-title='Shop&#x27; onload=&#x27;alert(1)'" in live.text
    assert "data-greeting='&lt;b&gt;Hi&lt;/b&gt;'" in live.text
    assert "data-color" not in live.text  # only #hex colours pass

    dark = await api_client.get("/widget/test", params={"key": "key123", "theme": "dark"})
    assert "data-theme='dark'" in dark.text and "class='dark'" in dark.text
    junk = await api_client.get("/widget/test", params={"key": "key123", "theme": "x' onload='1"})
    assert "data-theme" not in junk.text and "class='light'" in junk.text


async def test_agent_reply_to_website_chat_skips_instagram(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    db_session.add(
        Lead(
            project_id=site_project.id,
            subscriber_id="web:v1",
            channel="web",
            needs_human=True,
            last_inbound_at=1,  # long ago: Instagram's 24h rule doesn't apply to web chats
        )
    )
    await db_session.commit()
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(site_project.id)

    with patch("app.api.routes.inbox.send_dm", new=AsyncMock()) as send_dm:
        resp = await api_client.post(
            "/api/inbox/threads/web:v1/reply", json={"text": "Yes, we ship to Pune!"}
        )
        send_dm.assert_not_called()

    assert resp.status_code == 200
    msg = await db_session.scalar(select(Message))
    assert msg is not None and (msg.role, msg.text) == ("agent", "Yes, we ship to Pune!")
    lead = await db_session.scalar(select(Lead))
    assert lead is not None
    await db_session.refresh(lead)
    assert lead.needs_human is False and lead.bot_paused_at is not None
    # The chatbot then shows no typing dots of its own: the bot is quiet.
    again = await _session(api_client, create_widget_token(WidgetVisitor(site_project.id, "v1")))
    assert again["bot_paused"] is True
    assert (again["human_handoff"], again["assigned_agent"]["name"]) == (True, "Team")

    # Given back to the bot: a refresh doesn't bring the teammate's face back...
    assert (await api_client.post("/api/inbox/threads/web:v1/resume-bot")).status_code == 200
    token = create_widget_token(WidgetVisitor(site_project.id, "v1"))
    back = await _session(api_client, token)
    assert (back["human_handoff"], back["assigned_agent"]) == (False, None)
    # ...until a person writes again.
    await api_client.post("/api/inbox/threads/web:v1/reply", json={"text": "Me again"})
    joined = await _session(api_client, token)
    assert (joined["human_handoff"], joined["assigned_agent"]["name"]) == (True, "Team")
    threads = (await api_client.get("/api/inbox/threads")).json()
    assert threads[0]["channel"] == "web"


def test_only_a_change_of_teammate_changes_the_visitors_header() -> None:
    # A tag or "Needs reply" must not look as if the teammate left.
    for other in ({"needs_human": True}, {"tags": ["vip"]}, {"assigned_to": "asha"}, {}):
        assert handoff_frame(other) is None
    joined = handoff_frame(
        {"assigned_agent": {"name": "Asha", "initials": "A", "avatar_url": None, "email": "x@y.z"}}
    )
    assert joined == {
        "type": "handoff",
        "human_handoff": True,
        "agent": {"name": "Asha", "initials": "A", "avatar_url": ""},
    }
    left = handoff_frame({"assigned_to": None, "assigned_agent": None})
    assert left == {"type": "handoff", "human_handoff": False, "agent": None}


async def _send(client: AsyncClient, token: str, text: str = "hi", **extra: Any) -> Any:
    return await client.post(
        "/api/widget/messages",
        json={"token": token, "text": text, **extra},
        headers={"Origin": SITE},
    )


async def test_logged_in_user_with_valid_hash_is_verified_on_every_device(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    good = widget_identity_hash(site_project.widget_secret, "Asha@Example.com")
    user = {"name": "Asha  Rao", "email": " Asha@Example.com ", "hash": good}

    laptop = await _session(api_client, user=user)
    assert laptop["name"] == "Asha Rao" and laptop["needs_contact"] is False
    resp = await _send(api_client, laptop["token"], "hello", page="https://shop.example.com/pricing")
    assert resp.status_code == 200

    lead = await db_session.scalar(select(Lead))
    assert lead is not None
    assert (lead.first_name, lead.email, lead.identity_verified) == (
        "Asha Rao",
        "asha@example.com",
        True,
    )
    assert lead.metadata_json["page_url"] == "https://shop.example.com/pricing"

    # Same person on their phone (no token yet) lands in the same conversation.
    phone = await _session(api_client, user=user)
    assert [m["text"] for m in phone["messages"]] == ["hello"]


async def test_wrong_or_missing_hash_is_shown_but_not_verified(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    faked = await _session(
        api_client, user={"name": "CEO", "email": "ceo@example.com", "hash": "0" * 64}
    )
    await _send(api_client, faked["token"])
    lead = await db_session.scalar(select(Lead))
    assert lead is not None
    assert (lead.email, lead.identity_verified) == ("ceo@example.com", False)


async def test_profile_picture_kept_only_for_verified_users(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    pic = "https://cdn.example.com/asha.jpg"
    good = widget_identity_hash(site_project.widget_secret, "asha@example.com")
    verified = await _session(
        api_client, user={"name": "Asha", "email": "asha@example.com", "hash": good, "pic": pic}
    )
    await _send(api_client, verified["token"])
    faked = await _session(
        api_client,
        user={"name": "CEO", "email": "ceo@example.com", "hash": "0" * 64, "pic": pic},
    )
    await _send(api_client, faked["token"])
    scripted = await _session(
        api_client,
        user={"name": "Bo", "email": "bo@example.com",
              "hash": widget_identity_hash(site_project.widget_secret, "bo@example.com"),
              "pic": "javascript:alert(1)"},
    )
    await _send(api_client, scripted["token"])

    pics = {
        lead.email: lead.profile_pic_url for lead in (await db_session.scalars(select(Lead))).all()
    }
    assert pics == {"asha@example.com": pic, "ceo@example.com": None, "bo@example.com": None}


async def test_pre_chat_form_required_when_switched_on(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    site_project.widget_settings = {"ask_contact": True}
    await db_session.commit()

    config = await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})
    assert config.json()["ask_contact"] is True
    anon = await _session(api_client)
    assert anon["needs_contact"] is True
    assert (await _send(api_client, anon["token"])).status_code == 400

    bad = await api_client.post(
        "/api/widget/key123/session",
        json={"token": anon["token"], "contact": {"name": "Ravi", "email": "not-an-email"}},
        headers={"Origin": SITE},
    )
    assert bad.status_code == 400

    filled = await _session(
        api_client, anon["token"], contact={"name": "Ravi", "email": "ravi@example.com"}
    )
    assert filled["needs_contact"] is False
    assert (await _send(api_client, filled["token"])).status_code == 200
    lead = await db_session.scalar(select(Lead))
    assert lead is not None
    assert (lead.first_name, lead.email, lead.identity_verified) == (
        "Ravi",
        "ravi@example.com",
        False,
    )


async def test_logging_in_mid_chat_updates_the_contact(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    anon = await _session(api_client)
    await _send(api_client, anon["token"], "question before login")
    # Unverified details typed later are attached to the same conversation.
    await _session(api_client, anon["token"], contact={"name": "Meera", "email": "m@ex.com"})

    lead = await db_session.scalar(select(Lead))
    assert lead is not None
    await db_session.refresh(lead)
    assert (lead.first_name, lead.email) == ("Meera", "m@ex.com")


async def test_admin_can_rotate_widget_secret(
    api_client: AsyncClient, site_project: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    before = (await api_client.get(f"/api/projects/{site_project.id}")).json()["widget_secret"]
    after = (await api_client.post(f"/api/projects/{site_project.id}/widget-secret")).json()
    assert len(after["widget_secret"]) == 64 and after["widget_secret"] != before


async def test_delete_widget_session_removes_lead_and_messages(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    session = await _session(api_client)
    assert (await _send(api_client, session["token"], "hello")).status_code == 200
    assert await db_session.scalar(select(Lead)) is not None
    assert await db_session.scalar(select(Message)) is not None

    bad = await api_client.post(
        "/api/widget/session/delete",
        json={"token": "forged"},
        headers={"Origin": SITE},
    )
    assert bad.status_code == 401

    evil = await api_client.post(
        "/api/widget/session/delete",
        json={"token": session["token"]},
        headers={"Origin": "https://evil.example"},
    )
    assert evil.status_code == 403

    ok = await api_client.post(
        "/api/widget/session/delete",
        json={"token": session["token"]},
        headers={"Origin": SITE},
    )
    assert ok.status_code == 200
    assert ok.json() == {"status": "deleted"}
    assert await db_session.scalar(select(Lead)) is None
    assert await db_session.scalar(select(Message)) is None


async def test_logged_in_user_can_start_and_keep_a_new_conversation(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    good = widget_identity_hash(site_project.widget_secret, "asha@example.com")
    user = {"name": "Asha", "email": "asha@example.com", "hash": good}
    first = await _session(api_client, user=user)
    await _send(api_client, first["token"], "old question")

    fresh = await _session(api_client, first["token"], user=user, new_conversation=True)
    assert fresh["visitor_id"] != first["visitor_id"] and fresh["messages"] == []
    await _send(api_client, fresh["token"], "new question")

    # Reloading the page keeps them in the new conversation, not their old one.
    again = await _session(api_client, fresh["token"], user=user)
    assert again["visitor_id"] == fresh["visitor_id"]
    assert [m["text"] for m in again["messages"]] == ["new question"]


async def test_always_ask_ticket_contact(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    site_project.widget_settings = {
        **site_project.widget_settings,
        "always_ask_ticket_contact": True,
    }
    await db_session.commit()

    cfg = await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})
    assert cfg.status_code == 200
    assert cfg.json()["always_ask_ticket_contact"] is True

    good = widget_identity_hash(site_project.widget_secret, "asha@example.com")
    sess = await _session(
        api_client, user={"name": "Asha", "email": "asha@example.com", "hash": good}
    )
    await _send(api_client, sess["token"], "need help")

    # Even though Asha's email is already on the Lead, always_ask requires both email & phone.
    missing_email = await api_client.post(
        "/api/widget/ticket",
        json={"token": sess["token"], "phone": "+15551234567"},
        headers={"Origin": SITE},
    )
    assert missing_email.status_code == 400

    ok = await api_client.post(
        "/api/widget/ticket",
        json={
            "token": sess["token"],
            "email": "asha@example.com",
            "phone": "+15551234567",
        },
        headers={"Origin": SITE},
    )
    assert ok.status_code == 200
    assert ok.json()["ticket"]["number"]


async def test_seen_receipts_both_ways(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    sess = await _session(api_client)
    await _send(api_client, sess["token"], "hello team")
    sub_id = f"web:{sess['visitor_id']}"

    # Admin opens the thread -> marks agent_seen_at_ms automatically.
    from app.core.config import get_settings

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    thread = await api_client.get(
        f"/api/inbox/threads/{sub_id}",
        headers={"X-Project-Id": str(site_project.id)},
    )
    assert thread.status_code == 200
    agent_seen = thread.json()["lead"]["agent_seen_at_ms"]
    assert isinstance(agent_seen, int) and agent_seen > 0

    # Reloading widget session returns agent_seen_at_ms.
    reloaded = await _session(api_client, sess["token"])
    assert reloaded["agent_seen_at_ms"] == agent_seen

    # Admin replies, then visitor calls /api/widget/seen -> stored on lead.visitor_seen_at_ms.
    reply = await api_client.post(
        f"/api/inbox/threads/{sub_id}/reply",
        json={"text": "We got your message!"},
        headers={"X-Project-Id": str(site_project.id)},
    )
    assert reply.status_code == 200
    import time

    seen_ms = int(time.time() * 1000)
    vis = await api_client.post(
        "/api/widget/seen",
        json={"token": sess["token"], "at_ms": seen_ms},
        headers={"Origin": SITE},
    )
    assert vis.status_code == 200
    assert vis.json()["at_ms"] == seen_ms

    thread2 = await api_client.get(
        f"/api/inbox/threads/{sub_id}",
        headers={"X-Project-Id": str(site_project.id)},
    )
    assert thread2.json()["lead"]["visitor_seen_at_ms"] == seen_ms


async def test_delivered_and_seen_ticks_in_thread_list(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    import time

    from app.core.config import get_settings

    sess = await _session(api_client)
    await _send(api_client, sess["token"], "hi there")
    sub_id = f"web:{sess['visitor_id']}"
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    headers = {"X-Project-Id": str(site_project.id)}

    async def marks() -> tuple[int | None, int | None]:
        rows = (await api_client.get("/api/inbox/threads", headers=headers)).json()
        row = next(r for r in rows if r["subscriber_id"] == sub_id)
        return row["visitor_delivered_at_ms"], row["visitor_seen_at_ms"]

    assert await marks() == (None, None)

    # The reply reaches the visitor's page: delivered moves, seen does not.
    t1 = int(time.time() * 1000)
    got = await api_client.post(
        "/api/widget/delivered", json={"token": sess["token"], "at_ms": t1}, headers={"Origin": SITE}
    )
    assert got.status_code == 200 and got.json()["at_ms"] == t1
    assert await marks() == (t1, None)

    # The visitor opens the chat: seen moves, and delivered with it.
    t2 = t1 + 500
    await api_client.post(
        "/api/widget/seen", json={"token": sess["token"], "at_ms": t2}, headers={"Origin": SITE}
    )
    assert await marks() == (t2, t2)

    # Marks never go backwards.
    old = await api_client.post(
        "/api/widget/delivered", json={"token": sess["token"], "at_ms": t1}, headers={"Origin": SITE}
    )
    assert old.json()["at_ms"] == t2
    assert await marks() == (t2, t2)

    # Another site cannot send receipts for this visitor.
    bad = await api_client.post(
        "/api/widget/delivered",
        json={"token": sess["token"], "at_ms": t2 + 1},
        headers={"Origin": "https://evil.example"},
    )
    assert bad.status_code == 403


async def test_chat_close_rating(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    sess = await _session(api_client)
    await _send(api_client, sess["token"], "quick question")
    sub_id = f"web:{sess['visitor_id']}"

    # Cannot rate a normal chat while it is still open.
    too_early = await api_client.post(
        "/api/widget/rate",
        json={"token": sess["token"], "ticket": "chat", "rating": 5},
        headers={"Origin": SITE},
    )
    assert too_early.status_code == 400

    # Admin closes the conversation -> visitor can rate it once.
    from app.core.config import get_settings

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    closed = await api_client.post(
        f"/api/inbox/threads/{sub_id}/status",
        json={"status": "closed"},
        headers={"X-Project-Id": str(site_project.id)},
    )
    assert closed.status_code == 200

    reloaded1 = await _session(api_client, sess["token"])
    assert reloaded1["conversation_status"] == "closed"
    assert reloaded1["chat_rated"] is False

    rated = await api_client.post(
        "/api/widget/rate",
        json={"token": sess["token"], "ticket": "chat", "rating": 5, "comment": "Super fast!"},
        headers={"Origin": SITE},
    )
    assert rated.status_code == 200
    assert rated.json()["conversation_rating"]["rating"] == 5
    assert rated.json()["conversation_rating"]["comment"] == "Super fast!"

    reloaded2 = await _session(api_client, sess["token"])
    assert reloaded2["chat_rated"] is True

    thread = await api_client.get(
        f"/api/inbox/threads/{sub_id}",
        headers={"X-Project-Id": str(site_project.id)},
    )
    assert thread.json()["lead"]["conversation_rating"]["rating"] == 5


async def test_reports_endpoint(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    sess = await _session(api_client)
    await _send(api_client, sess["token"], "hello reports")
    sub_id = f"web:{sess['visitor_id']}"

    from app.core.config import get_settings

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    await api_client.post(
        f"/api/inbox/threads/{sub_id}/reply",
        json={"text": "Hi there!"},
        headers={"X-Project-Id": str(site_project.id)},
    )
    await api_client.post(
        f"/api/inbox/threads/{sub_id}/status",
        json={"status": "closed"},
        headers={"X-Project-Id": str(site_project.id)},
    )
    await api_client.post(
        "/api/widget/rate",
        json={"token": sess["token"], "ticket": "chat", "rating": 4, "comment": "Nice"},
        headers={"Origin": SITE},
    )

    rep = await api_client.get(
        "/api/reports?days=7&tz_offset_min=330",
        headers={"X-Project-Id": str(site_project.id)},
    )
    assert rep.status_code == 200
    data = rep.json()
    assert data["days"] == 7
    assert data["summary"]["conversations"] >= 1
    assert data["summary"]["human_replies"] >= 1
    assert data["summary"]["closed_conversations"] >= 1
    assert len(data["hourly_volume"]) == 24
    assert len(data["daily_volume"]) >= 7
    assert data["csat"]["count"] >= 1
    assert data["csat"]["average"] == 4.0
    assert any(t["replies"] >= 1 for t in data["team"])


async def test_inbox_tags_and_bulk_actions(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    s1 = await _session(api_client)
    s2 = await _session(api_client)
    await _send(api_client, s1["token"], "first visitor")
    await _send(api_client, s2["token"], "second visitor")
    sub1 = f"web:{s1['visitor_id']}"
    sub2 = f"web:{s2['visitor_id']}"

    from app.core.config import get_settings

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    hdrs = {"X-Project-Id": str(site_project.id)}

    assert (
        await api_client.post(
            f"/api/inbox/threads/{sub1}/tags", json={"tag": "vip"}, headers=hdrs
        )
    ).status_code == 200

    listed = (await api_client.get("/api/inbox/threads", headers=hdrs)).json()
    by_sub = {t["subscriber_id"]: t for t in listed}
    assert by_sub[sub1]["tags"] == ["vip"]
    assert by_sub[sub2]["tags"] == []

    bulk_assign = await api_client.post(
        "/api/inbox/threads/bulk",
        json={"subscriber_ids": [sub1, sub2], "action": "assign", "assigned_to": s.ADMIN_USERNAME},
        headers=hdrs,
    )
    assert bulk_assign.status_code == 200
    assert bulk_assign.json()["updated"] == 2

    bulk_close = await api_client.post(
        "/api/inbox/threads/bulk",
        json={"subscriber_ids": [sub1, sub2], "action": "close"},
        headers=hdrs,
    )
    assert bulk_close.status_code == 200
    assert bulk_close.json()["updated"] == 2

    listed2 = (await api_client.get("/api/inbox/threads", headers=hdrs)).json()
    by_sub2 = {t["subscriber_id"]: t for t in listed2}
    assert by_sub2[sub1]["assigned_to"] == s.ADMIN_USERNAME
    assert by_sub2[sub1]["conversation_status"] == "closed"
    assert by_sub2[sub2]["conversation_status"] == "closed"

    # Send both chats to a team at once; its members get a bell for each.
    from app.models.inbox_team import InboxTeam
    from app.models.notification import Notification
    from app.models.team import ProjectMember, TeamUser

    # Bells only go to people who can open the project.
    priya = TeamUser(username="priya", display_name="Priya", password_hash="x")
    db_session.add(priya)
    await db_session.flush()
    db_session.add(ProjectMember(project_id=site_project.id, user_id=priya.id))
    billing = InboxTeam(
        project_id=site_project.id, name="Billing", members=["priya"], created_at_ms=1
    )
    db_session.add(billing)
    await db_session.commit()
    to_team = await api_client.post(
        "/api/inbox/threads/bulk",
        json={"subscriber_ids": [sub1, sub2], "action": "team", "team_id": billing.id},
        headers=hdrs,
    )
    assert to_team.status_code == 200 and to_team.json()["updated"] == 2
    by_sub3 = {
        t["subscriber_id"]: t
        for t in (await api_client.get("/api/inbox/threads", headers=hdrs)).json()
    }
    assert by_sub3[sub1]["team_id"] == billing.id == by_sub3[sub2]["team_id"]
    bells = (
        await db_session.scalars(select(Notification).where(Notification.username == "priya"))
    ).all()
    assert len(bells) == 2
    # A team that doesn't exist is refused; "No team" clears it.
    bad = await api_client.post(
        "/api/inbox/threads/bulk",
        json={"subscriber_ids": [sub1], "action": "team", "team_id": 99999},
        headers=hdrs,
    )
    assert bad.status_code == 400
    cleared = await api_client.post(
        "/api/inbox/threads/bulk",
        json={"subscriber_ids": [sub1], "action": "team", "team_id": None},
        headers=hdrs,
    )
    assert cleared.status_code == 200
    by_sub4 = {
        t["subscriber_id"]: t
        for t in (await api_client.get("/api/inbox/threads", headers=hdrs)).json()
    }
    assert by_sub4[sub1]["team_id"] is None and by_sub4[sub2]["team_id"] == billing.id


async def test_where_to_show_rules_reach_the_widget(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    from app.api.routes.projects import clean_path_rules

    # Blank lines, repeats and over-long lists are cleaned up; text with lines also works.
    assert clean_path_rules(["/checkout", " ", "/checkout", "/login "]) == ["/checkout", "/login"]
    assert clean_path_rules("/a\n\n/b") == ["/a", "/b"]
    assert len(clean_path_rules([f"/p{i}" for i in range(50)])) == 30
    assert clean_path_rules(None) == []

    # Defaults: shown everywhere, phones included.
    cfg = (await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})).json()
    assert cfg["show_on_mobile"] is True
    assert cfg["hide_on_paths"] == [] and cfg["show_only_on_paths"] == []

    site_project.widget_settings = {
        **(site_project.widget_settings or {}),
        "show_on_mobile": False,
        "hide_on_paths": ["/checkout", "", "/checkout"],
        "show_only_on_paths": ["/shop/*"],
    }
    await db_session.commit()
    cfg = (await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})).json()
    assert cfg["show_on_mobile"] is False
    assert cfg["hide_on_paths"] == ["/checkout"]
    assert cfg["show_only_on_paths"] == ["/shop/*"]


async def test_dashboard_preview_ignores_page_rules(
    api_client: AsyncClient, site_project: Project
) -> None:
    resp = await api_client.get("/widget/test?key=key123")
    assert "data-preview='1'" in resp.text


async def test_fonts_are_self_hosted_for_any_website(api_client: AsyncClient) -> None:
    css = await api_client.get("/widget/fonts/fonts.css")
    assert css.status_code == 200
    assert css.headers["access-control-allow-origin"] == "*"
    assert "googleapis" not in css.text and "HA Playfair Display" in css.text
    font = await api_client.get("/widget/fonts/inter-latin-100-900.woff2")
    assert font.status_code == 200 and font.headers["content-type"] == "font/woff2"
    assert (await api_client.get("/widget/fonts/..%2Fwidget.js")).status_code == 404
    assert (await api_client.get("/widget/fonts/missing.woff2")).status_code == 404


async def test_config_passes_fonts_and_text_size(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    site_project.widget_settings = {
        **site_project.widget_settings,
        "font_family": "lora",
        "heading_font": "playfair-display",
        "text_size": "large",
    }
    await db_session.commit()
    cfg = (await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})).json()
    assert (cfg["font_family"], cfg["heading_font"], cfg["text_size"]) == (
        "lora",
        "playfair-display",
        "large",
    )

    site_project.widget_settings = {
        **site_project.widget_settings,
        "font_family": "comic-sans",
        "heading_font": "<script>",
        "text_size": "huge",
    }
    await db_session.commit()
    cfg = (await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})).json()
    assert (cfg["font_family"], cfg["heading_font"], cfg["text_size"]) == ("system", "", "medium")


async def test_home_extras_are_off_until_switched_on(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    url, hdr = "/api/widget/key123/config", {"Origin": SITE}

    async def extras() -> tuple[Any, ...]:
        cfg = (await api_client.get(url, headers=hdr)).json()
        return tuple(cfg[k] for k in ("home_ask", "home_cover", "home_cover_url", "help_icons"))

    assert await extras() == (False, "none", "", False)
    # The soft movement while scrolling is there from the start, and can be switched off.
    assert (await api_client.get(url, headers=hdr)).json()["springy_messages"] is True

    s = get_settings()
    login = await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert login.status_code == 200
    photo = "https://res.cloudinary.com/demo/image/upload/v1/cover.jpg"
    saved = await api_client.patch(
        f"/api/projects/{site_project.id}/chat-editor",
        json={
            "widget_settings": {
                "home_ask": 1,
                "home_stretch": 1,
                "home_cover": "image",
                "home_cover_url": photo,
                "help_icons": True,
                "springy_messages": 0,
            }
        },
    )
    assert saved.status_code == 200
    assert saved.json()["widget_settings"]["springy_messages"] is False
    assert saved.json()["widget_settings"]["home_ask"] is True
    assert saved.json()["widget_settings"]["home_stretch"] is True
    assert (await api_client.get(url, headers=hdr)).json()["springy_messages"] is False
    small = "https://res.cloudinary.com/demo/image/upload/c_limit,w_960,h_960,q_auto,f_auto/v1/cover.jpg"
    assert await extras() == (True, "image", small, True)

    await db_session.refresh(site_project)
    site_project.widget_settings = {
        **site_project.widget_settings,
        "home_cover": "<script>",
        "home_cover_url": "javascript:alert(1)",
    }
    await db_session.commit()
    assert (await extras())[1:3] == ("none", "")

    page = await api_client.get(
        "/widget/test",
        params={
            "key": "key123",
            "home_ask": "true",
            "home_stretch": "true",
            "home_cover": "color",
            "help_icons": "false",
            "springy_messages": "false",
        },
    )
    assert "data-springy-messages='false'" in page.text
    assert "data-home-ask='true'" in page.text
    assert "data-home-stretch='true'" in page.text
    assert "data-home-cover='color'" in page.text
    assert "data-help-icons='false'" in page.text


async def test_widget_unhandled_error_includes_cors_headers(
    api_client: AsyncClient,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    from unittest.mock import AsyncMock, patch

    with patch(
        "app.api.routes.widget._rate_limit",
        new=AsyncMock(side_effect=RuntimeError("boom")),
    ):
        resp = await api_client.post(
            "/api/widget/key123/session",
            json={},
            headers={"Origin": SITE},
        )

    assert resp.status_code == 500
    assert resp.json() == {"detail": "Internal server error"}
    assert resp.headers.get("access-control-allow-origin") == SITE



async def test_retried_message_with_same_client_id_is_stored_once(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    arq_pool: MagicMock,
) -> None:
    """The widget retries after a dropped connection (QA I-05); the first try may have arrived."""
    token = (await _session(api_client))["token"]
    body = {"token": token, "text": "Do you ship to Pune?", "client_id": "m1abc"}
    for _ in range(2):
        resp = await api_client.post("/api/widget/messages", json=body, headers={"Origin": SITE})
        assert resp.status_code == 200 and resp.json() == {"status": "sent"}
    other = {**body, "client_id": "m2xyz", "text": "And to Delhi?"}
    await api_client.post("/api/widget/messages", json=other, headers={"Origin": SITE})

    texts = [m.text for m in await db_session.scalars(select(Message).order_by(Message.id))]
    assert texts == ["Do you ship to Pune?", "And to Delhi?"]
    assert arq_pool.enqueue_job.await_count == 2
    bad = await api_client.post(
        "/api/widget/messages", json={**body, "client_id": "no spaces!"}, headers={"Origin": SITE}
    )
    assert bad.status_code == 422


async def test_doodle_wallpaper_picture_and_setting(
    api_client: AsyncClient,
    db_session: AsyncSession,
    site_project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    pic = await api_client.get("/widget/doodles/1d0f15.svg")
    assert pic.status_code == 200
    assert pic.headers["content-type"].startswith("image/svg+xml")
    assert 'stroke="#1d0f15"' in pic.text and "#191919" not in pic.text
    for bad in ("red", "1d0f1", "1d0f15aa", "%22onload"):
        assert (await api_client.get(f"/widget/doodles/{bad}.svg")).status_code == 404

    page = await api_client.get(
        "/widget/test", params={"key": "key123", "chat_wallpaper": "doodle-red"}
    )
    assert "data-chat-wallpaper='doodle-red'" in page.text

    # Websites already using an older style keep it; anything unknown is plain.
    for saved, shown in (
        ("doodle-ocean", "doodle-ocean"),
        ("dots", "dots"),
        ("doodle-x'>", "none"),
    ):
        site_project.widget_settings = {**site_project.widget_settings, "chat_wallpaper": saved}
        await db_session.commit()
        cfg = (await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})).json()
        assert cfg["chat_wallpaper"] == shown


def test_doodle_themes_match_everywhere() -> None:
    """The widget, its settings and the Inbox list the same themes in the same colours."""
    root = Path(__file__).resolve().parents[1]
    widget = (root / "app/widget/widget.js").read_text(encoding="utf-8")
    inbox = (root / "frontend/src/components/chatThemes.tsx").read_text(encoding="utf-8")
    in_widget = {
        m[1]: re.findall(r"#[0-9a-f]{6}", m[2])
        for m in re.finditer(r"'(doodle-[a-z]+)': \[(.+?)\]", widget)
    }
    in_inbox = {
        f"doodle-{m[1]}": re.findall(r"(?:me|line|wall): '(#[0-9a-f]{6})'", m[2])
        for m in re.finditer(r"^  doodleTheme\('([a-z]+)', (.+)\),$", inbox, re.M)
    }
    assert in_widget == in_inbox
    assert set(in_widget) == DOODLE_WALLPAPERS


async def test_waiting_visitor_can_leave_an_email(
    api_client: AsyncClient,
    site_project: Project,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def offered() -> bool:
        cfg = await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})
        return bool(cfg.json()["email_ask"])

    # Never promised unless emails can really be sent, and it can be switched off.
    monkeypatch.setattr(get_settings(), "SMTP_HOST", "")
    assert await offered() is False
    monkeypatch.setattr(get_settings(), "SMTP_HOST", "smtp.example.com")
    monkeypatch.setattr(get_settings(), "SES_FROM_EMAIL", "bot@example.com")
    assert await offered() is True
    site_project.widget_settings = {**(site_project.widget_settings or {}), "email_ask": False}
    await db_session.commit()
    assert await offered() is False

    token = create_widget_token(WidgetVisitor(site_project.id, "v1"))
    headers = {"Origin": SITE}

    async def leave(email: str) -> tuple[int, dict[str, Any]]:
        r = await api_client.post(
            "/api/widget/email", json={"token": token, "email": email}, headers=headers
        )
        return r.status_code, r.json()

    assert (await leave("asha@example.com"))[0] == 400  # nothing written yet
    lead = Lead(project_id=site_project.id, subscriber_id="web:v1", channel="web", needs_human=True)
    db_session.add(lead)
    await db_session.commit()
    before = await _session(api_client, token)
    assert (before["waiting"], before["known_email"]) == (True, False)

    assert (await leave("not an email"))[0] == 400
    assert await leave(" Asha@Example.com ") == (200, {"status": "saved"})
    await db_session.refresh(lead)
    assert lead.email == "asha@example.com"
    # An email we already have is never replaced from the chat.
    assert await leave("someone@else.com") == (200, {"status": "known"})
    await db_session.refresh(lead)
    assert lead.email == "asha@example.com"
    assert (await _session(api_client, token))["known_email"] is True


async def test_visitor_ends_the_chat_and_rates_it(
    api_client: AsyncClient, db_session: AsyncSession, site_project: Project
) -> None:
    token = create_widget_token(WidgetVisitor(site_project.id, "v1"))
    headers = {"Origin": SITE}

    async def post(path: str, **body: Any) -> tuple[int, dict[str, Any]]:
        r = await api_client.post(
            f"/api/widget/{path}", json={"token": token, **body}, headers=headers
        )
        return r.status_code, r.json()

    assert (await post("end"))[0] == 400  # nothing written yet
    lead = Lead(project_id=site_project.id, subscriber_id="web:v1", channel="web", needs_human=True)
    db_session.add(lead)
    await db_session.commit()
    assert (await post("rate", rating=5))[0] == 400  # still open

    assert await post("end") == (200, {"conversation_status": "closed"})
    await db_session.refresh(lead)
    closed_at = lead.closed_at
    assert (lead.conversation_status, lead.needs_human) == ("closed", False)
    assert closed_at and lead.metadata_json["visitor_ended_at"] == closed_at
    # Pressed twice: nothing changes the second time.
    assert (await post("end"))[0] == 200
    await db_session.refresh(lead)
    assert lead.closed_at == closed_at
    assert (await post("rate", rating=5))[0] == 200
    assert (await _session(api_client, token))["conversation_status"] == "closed"
    # Writing again opens it again.
    assert (await post("messages", text="One more thing"))[0] == 200
    await db_session.refresh(lead)
    assert lead.conversation_status == "open"

    site_project.widget_settings = {**(site_project.widget_settings or {}), "end_chat": False}
    await db_session.commit()
    assert (await post("end"))[0] == 403
    await db_session.refresh(lead)
    assert lead.conversation_status == "open"


async def test_bot_name_and_privacy_line_settings(
    api_client: AsyncClient, db_session: AsyncSession, site_project: Project
) -> None:
    async def config() -> dict[str, Any]:
        r = await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})
        return dict(r.json())

    before = await config()
    assert (before["bot_name"], before["privacy_url"], before["end_chat"]) == ("", "", True)
    site_project.widget_settings = {
        **(site_project.widget_settings or {}),
        "bot_name": "  Maya  ",
        "privacy_url": "example.com/privacy",
        "privacy_text": "Read our privacy policy",
    }
    await db_session.commit()
    after = await config()
    assert after["bot_name"] == "Maya"
    assert after["privacy_url"] == "https://example.com/privacy"
    assert after["privacy_text"] == "Read our privacy policy"


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("https://a.com/p", "https://a.com/p"),
        ("/privacy", "/privacy"),
        ("a.com", "https://a.com"),
        ("//evil.com", ""),
        ("javascript:alert(1)", ""),
        ("a.com:javascript", ""),
        ("our policy", ""),
        (None, ""),
    ],
)
def test_privacy_link_is_cleaned(raw: Any, clean: str) -> None:
    from app.api.routes.projects import clean_privacy_url

    assert clean_privacy_url(raw) == clean
