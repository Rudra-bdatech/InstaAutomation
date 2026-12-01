"""Tests for the Gemini AI reply setter integration."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.lead import Lead
from app.models.message import Message
from app.models.setting import AppSetting, ErrorLog
from app.workers import tasks

NOW_MS = 1_800_000_000_000
_SEND_DM_PATH = "app.workers.tasks._send_dm"
_GEN_AI_PATH = "app.workers.tasks.generate_ai_reply"
_SETTINGS_PATH = "app.workers.tasks.get_settings"


def _mock_settings(gemini_key: str = "key123", hourly_limit: int = 250) -> MagicMock:
    cfg = MagicMock()
    cfg.GEMINI_API_KEY = gemini_key
    cfg.HOURLY_DM_LIMIT = hourly_limit
    cfg.NTFY_TOPIC = ""
    cfg.APP_NAME = "InstaFlow"
    cfg.BASE_URL = "http://localhost"
    cfg.ALERT_COOLDOWN_SECONDS = 3600
    cfg.SEND_FAILURE_ALERT_THRESHOLD = 5
    return cfg


async def _setup(
    db: AsyncSession,
    *,
    ai_enabled: bool = True,
    lead_last_inbound: int | None = None,
    manual_replied_at: int | None = None,
) -> tuple[Lead, str, str]:
    if lead_last_inbound is None:
        lead_last_inbound = NOW_MS - 1000  # inside 24h window

    lead = Lead(
        subscriber_id="u1",
        username="fan",
        last_inbound_at=lead_last_inbound,
        status="active",
    )
    db.add(lead)
    db.add_all(
        [
            AppSetting(key="ig_token", value="tok"),
            AppSetting(key="ig_user_id", value="me"),
            AppSetting(key="ai_enabled", value="true" if ai_enabled else "false"),
            AppSetting(key="ai_system_prompt", value="Be helpful."),
        ]
    )
    if manual_replied_at is not None:
        db.add(AppSetting(key="ai_paused:u1", value=str(manual_replied_at)))
    await db.commit()
    return lead, "tok", "me"


async def test_ai_reply_sent_when_enabled(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    lead, token, ig_id = await _setup(db_session)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hello!")),
        patch(_SEND_DM_PATH, new=AsyncMock(return_value="mid-ai")),
    ):
        await tasks._maybe_ai_reply(db_session, lead, "hi", NOW_MS, token, ig_id)

    msgs = list(await db_session.scalars(select(Message)))
    assert len(msgs) == 1
    assert msgs[0].role == "bot"
    assert msgs[0].text == "Hello!"
    assert msgs[0].mid == "mid-ai"


async def test_ai_skipped_when_disabled(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    lead, token, ig_id = await _setup(db_session, ai_enabled=False)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hello!")) as gen,
    ):
        await tasks._maybe_ai_reply(db_session, lead, "hi", NOW_MS, token, ig_id)
        gen.assert_not_called()

    assert list(await db_session.scalars(select(Message))) == []


async def test_ai_skipped_outside_24h_window(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    lead, token, ig_id = await _setup(
        db_session, lead_last_inbound=NOW_MS - 25 * 60 * 60 * 1000
    )

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hi!")) as gen,
    ):
        await tasks._maybe_ai_reply(db_session, lead, "hi", NOW_MS, token, ig_id)
        gen.assert_not_called()


async def test_ai_paused_when_manual_replied_recently(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    lead, token, ig_id = await _setup(db_session, manual_replied_at=NOW_MS - 60_000)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hi!")) as gen,
    ):
        await tasks._maybe_ai_reply(db_session, lead, "hi", NOW_MS, token, ig_id)
        gen.assert_not_called()


async def test_ai_resumes_after_24h_pause(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    old_pause = NOW_MS - 25 * 60 * 60 * 1000
    lead, token, ig_id = await _setup(db_session, manual_replied_at=old_pause)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Back!")) as gen,
        patch(_SEND_DM_PATH, new=AsyncMock(return_value="mid-r")),
    ):
        await tasks._maybe_ai_reply(db_session, lead, "hi", NOW_MS, token, ig_id)
        gen.assert_called_once()

    # Pause key should be cleaned up.
    row = await db_session.scalar(
        select(AppSetting).where(AppSetting.key == "ai_paused:u1")
    )
    assert row is None


async def test_ai_send_failure_logged(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    from app.services.meta.client import MetaAPIError

    lead, token, ig_id = await _setup(db_session)

    with (
        patch(_SETTINGS_PATH, return_value=_mock_settings()),
        patch(_GEN_AI_PATH, new=AsyncMock(return_value="Hi!")),
        patch(_SEND_DM_PATH, new=AsyncMock(side_effect=MetaAPIError(400, "blocked", code=551))),
    ):
        await tasks._maybe_ai_reply(db_session, lead, "hi", NOW_MS, token, ig_id)

    errors = list(await db_session.scalars(select(ErrorLog)))
    assert [e.kind for e in errors] == ["ai_dm"]
    assert list(await db_session.scalars(select(Message))) == []


async def test_settings_api_saves_ai_toggle(
    api_client: Any,
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    from app.core.config import get_settings

    s = get_settings()
    login = await api_client.post(
        "/api/auth/login",
        json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD},
    )
    assert login.status_code == 200

    r = await api_client.post(
        "/api/settings",
        json={"ai_enabled": True, "ai_system_prompt": "Be concise."},
    )
    assert r.status_code == 200

    r2 = await api_client.get("/api/settings")
    data = r2.json()
    assert data["ai_enabled"] is True
    assert data["ai_system_prompt"] == "Be concise."
