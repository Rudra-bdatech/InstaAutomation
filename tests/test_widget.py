"""Website chat widget: origin checks, visitor sessions, messages, and agent replies."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import create_widget_token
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


async def _session(client: AsyncClient, token: str | None = None) -> dict[str, Any]:
    resp = await client.post(
        "/api/widget/key123/session", json={"token": token}, headers={"Origin": SITE}
    )
    assert resp.status_code == 200
    return dict(resp.json())


async def test_config_only_for_allowed_websites(
    api_client: AsyncClient, site_project: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    ok = await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})
    assert ok.json() == {
        "title": "Shop help",
        "color": "#0f766e",
        "greeting": "Hi! How can we help you today?",
    }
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
    other_token = create_widget_token(site_project.id + 99, "abc")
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
    threads = (await api_client.get("/api/inbox/threads")).json()
    assert threads[0]["channel"] == "web"
