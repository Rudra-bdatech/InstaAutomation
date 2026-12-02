"""Tests for the Gemini AI reply setter integration."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.workers import tasks

NOW_MS = 1_800_000_000_000
_SEND_DM_PATH = "app.workers.tasks._send_dm"
_GEN_AI_PATH = "app.workers.tasks.generate_ai_reply"
_SETTINGS_PATH = "app.workers.tasks.get_settings"


def _mock_settings(gemini_key: str = "key123", hourly_limit: int = 250) -> MagicMock:
    cfg = MagicMock()
    cfg.GEMINI_API_KEY = gemini_key
    cfg.HOURLY_DM_LIMIT = hourly_limit
    return cfg


async def _setup(
    db: AsyncSession,
    *,
    ai_enabled: bool = True,
    lead_last_inbound: int | None = None,
    bot_paused_at: int | None = None,
) -> tuple[Project, Lead]:
    project = Project(
        name="Default",
        ig_token="tok",
        ig_user_id="me",
        ai_enabled=ai_enabled,
        ai_system_prompt="Be helpful.",
    )
    db.add(project)
    await db.flush()
    lead = Lead(
        project_id=project.id,
        subscriber_id="u1",
        username="fan",
        last_inbound_at=NOW_MS - 1000 if lead_last_inbound is None else lead_last_inbound,
        status="active",
        bot_paused_at=bot_paused_at,
    )
    db.add(lead)
    await db.commit()
    return project, lead


async def test_ai_reply_sent_when_enabled(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, lead = await _setup(db_session)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hello!")) as gen,
        patch(_SEND_DM_PATH, new=AsyncMock(return_value="mid-ai")),
    ):
        await tasks._maybe_ai_reply(db_session, project, lead, NOW_MS)

    assert gen.call_args.kwargs["system_prompt"] == "Be helpful."
    msgs = list(await db_session.scalars(select(Message)))
    assert [(m.project_id, m.role, m.text, m.mid) for m in msgs] == [
        (project.id, "bot", "Hello!", "mid-ai")
    ]


async def test_ai_skipped_when_disabled(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, lead = await _setup(db_session, ai_enabled=False)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hello!")) as gen,
    ):
        await tasks._maybe_ai_reply(db_session, project, lead, NOW_MS)
        gen.assert_not_called()

    assert list(await db_session.scalars(select(Message))) == []


async def test_ai_skipped_outside_24h_window(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, lead = await _setup(db_session, lead_last_inbound=NOW_MS - 25 * 60 * 60 * 1000)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hi!")) as gen,
    ):
        await tasks._maybe_ai_reply(db_session, project, lead, NOW_MS)
        gen.assert_not_called()


async def test_ai_paused_when_manual_replied_recently(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, lead = await _setup(db_session, bot_paused_at=NOW_MS - 60_000)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hi!")) as gen,
    ):
        await tasks._maybe_ai_reply(db_session, project, lead, NOW_MS)
        gen.assert_not_called()


async def test_ai_resumes_after_24h_pause(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, lead = await _setup(db_session, bot_paused_at=NOW_MS - 25 * 60 * 60 * 1000)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Back!")) as gen,
        patch(_SEND_DM_PATH, new=AsyncMock(return_value="mid-r")),
    ):
        await tasks._maybe_ai_reply(db_session, project, lead, NOW_MS)
        gen.assert_called_once()

    await db_session.refresh(lead)
    assert lead.bot_paused_at is None


async def test_ai_send_failure_logged(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    from app.services.meta.client import MetaAPIError

    project, lead = await _setup(db_session)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hi!")),
        patch(_SEND_DM_PATH, new=AsyncMock(side_effect=MetaAPIError(400, "blocked", code=551))),
    ):
        await tasks._maybe_ai_reply(db_session, project, lead, NOW_MS)

    errors = list(await db_session.scalars(select(ErrorLog)))
    assert [(e.project_id, e.kind) for e in errors] == [(project.id, "ai_dm")]
    assert list(await db_session.scalars(select(Message))) == []


async def test_project_api_saves_ai_settings(
    api_client: Any,
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    project: Project,
) -> None:
    from app.core.config import get_settings

    s = get_settings()
    login = await api_client.post(
        "/api/auth/login",
        json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD},
    )
    assert login.status_code == 200

    r = await api_client.patch(
        f"/api/projects/{project.id}",
        json={"ai_enabled": True, "ai_system_prompt": "Be concise."},
    )
    assert r.status_code == 200

    data = (await api_client.get(f"/api/projects/{project.id}")).json()
    assert data["ai_enabled"] is True
    assert data["ai_system_prompt"] == "Be concise."
    assert "ig_token" not in data
