"""Inbox voice typing clean-up: strict word check, separate models, daily cap, rest after 429."""

from typing import Any

import fakeredis.aioredis
import httpx
import pytest
from httpx import AsyncClient

from app.core.config import get_settings
from app.models.project import Project
from app.services.ai import voice

_RealAsyncClient = httpx.AsyncClient
HEARD = "hi umm thanks for waiting your refund of 2450 rupees is uh done"
CLEAN = "Hi, thanks for waiting. Your refund of 2450 rupees is done."


def _reply(text: str) -> httpx.Response:
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})


@pytest.fixture
def gemini(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    s = get_settings()
    monkeypatch.setattr(s, "GEMINI_API_KEY", "key")
    monkeypatch.setattr(s, "GEMINI_MODEL", "bot-main")
    monkeypatch.setattr(s, "GEMINI_FALLBACK_MODEL", "bot-backup")
    monkeypatch.setattr(s, "GEMINI_VOICE_MODEL", "voice-main")
    monkeypatch.setattr(s, "GEMINI_VOICE_FALLBACK_MODEL", "voice-backup")
    monkeypatch.setattr(s, "VOICE_CLEANUP_DAILY_LIMIT", 300)
    return []


def _install(monkeypatch: pytest.MonkeyPatch, called: list[str], responses: dict[str, Any]) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        model = request.url.path.rsplit("/", 1)[-1].split(":")[0]
        called.append(model)
        return responses[model]  # type: ignore[no-any-return]

    class FakeClient(_RealAsyncClient):
        def __init__(self, **kwargs: Any) -> None:
            super().__init__(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(voice.httpx, "AsyncClient", FakeClient)


async def _clean(user: str = "agent1", heard: str = HEARD) -> voice.VoiceResult:
    return await voice.clean_dictation(heard, user_key=user)


@pytest.mark.parametrize(
    "cleaned",
    [
        CLEAN,
        "Hi umm, thanks for waiting!\n\nYour refund of 2450 rupees is, uh, done.",
        "HI THANKS FOR WAITING YOUR REFUND OF 2450 RUPEES IS DONE",
    ],
)
def test_same_words_allows_only_punctuation_case_and_fillers(cleaned: str) -> None:
    assert voice.same_words(HEARD, cleaned)


@pytest.mark.parametrize(
    "cleaned",
    [
        "Hi, thanks for waiting. Your refund of 2,450 rupees is done.",  # number reformatted
        "Hi, thanks for waiting. Your refund of 2540 rupees is done.",  # number changed
        "Hi, thanks for waiting. Your refund of two thousand four hundred fifty rupees is done.",
        "Hi, thanks for waiting. Your refund of 2450 rupees is not done.",  # word added
        "Hi, thanks for waiting. Your refund of 2450 is done.",  # word dropped
        "Thanks for waiting. Hi, your refund of 2450 rupees is done.",  # reordered
        "Hello, thanks for waiting. Your refund of 2450 rupees is done.",  # word swapped
        "",
    ],
)
def test_same_words_rejects_any_real_change(cleaned: str) -> None:
    assert not voice.same_words(HEARD, cleaned)


async def test_cleans_with_the_voice_model(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str], fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    _install(monkeypatch, gemini, {"voice-main": _reply(CLEAN)})
    result = await _clean()
    assert (result.text, result.reason) == (CLEAN, "cleaned")
    assert gemini == ["voice-main"]


async def test_changed_words_are_thrown_away(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str], fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    _install(
        monkeypatch,
        gemini,
        {"voice-main": _reply("Hi, thanks for waiting. Your refund of 2540 rupees is done.")},
    )
    result = await _clean()
    assert (result.text, result.reason) == (None, "rejected")


async def test_never_uses_a_bot_model(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str], fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    # Misconfigured to share the bots' model: that one is skipped, so the bots keep their quota.
    monkeypatch.setattr(get_settings(), "GEMINI_VOICE_MODEL", "bot-main")
    _install(monkeypatch, gemini, {"voice-backup": _reply(CLEAN)})
    assert (await _clean()).text == CLEAN
    assert gemini == ["voice-backup"]

    monkeypatch.setattr(get_settings(), "GEMINI_VOICE_FALLBACK_MODEL", "bot-backup")
    assert (await _clean()).reason == "off"
    assert gemini == ["voice-backup"]


async def test_limit_hit_rests_the_model_and_tries_the_backup(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str], fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    _install(
        monkeypatch,
        gemini,
        {"voice-main": httpx.Response(429, json={}), "voice-backup": _reply(CLEAN)},
    )
    assert (await _clean()).text == CLEAN
    assert await fake_redis.exists("instaflow:voice:rest:voice-main")
    # The next note goes straight to the backup: no more asking a model that is out of quota.
    assert (await _clean()).text == CLEAN
    assert gemini == ["voice-main", "voice-backup", "voice-backup"]


async def test_both_models_out_of_quota_keeps_heard_words(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str], fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    limit = httpx.Response(429, json={})
    _install(monkeypatch, gemini, {"voice-main": limit, "voice-backup": limit})
    assert (await _clean()).reason == "daily_limit"
    # Both resting: Google isn't asked at all, and the day's count isn't used up by it.
    before = await fake_redis.get(voice._day_key())
    assert (await _clean()).reason == "daily_limit"
    assert gemini == ["voice-main", "voice-backup"]
    assert await fake_redis.get(voice._day_key()) == before


async def test_daily_cap(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str], fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    monkeypatch.setattr(get_settings(), "VOICE_CLEANUP_DAILY_LIMIT", 2)
    _install(monkeypatch, gemini, {"voice-main": _reply(CLEAN)})
    assert (await _clean("a")).reason == "cleaned"
    assert (await _clean("b")).reason == "cleaned"
    assert (await _clean("c")).reason == "daily_limit"
    assert len(gemini) == 2


async def test_per_agent_minute_cap(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str], fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    _install(monkeypatch, gemini, {"voice-main": _reply(CLEAN)})
    for _ in range(voice.PER_USER_PER_MINUTE):
        assert (await _clean()).reason == "cleaned"
    assert (await _clean()).reason == "too_fast"
    assert (await _clean("someone-else")).reason == "cleaned"


async def test_busy_and_nothing_heard(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str], fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    busy = httpx.Response(503, json={})
    _install(monkeypatch, gemini, {"voice-main": busy, "voice-backup": busy})
    assert (await _clean()).reason == "busy"
    gemini.clear()
    assert (await _clean(heard="umm uh")).reason == "unchanged"
    assert gemini == []


async def test_no_key_is_off(fake_redis: fakeredis.aioredis.FakeRedis) -> None:
    assert (await _clean()).reason == "off"


async def test_route(
    monkeypatch: pytest.MonkeyPatch,
    gemini: list[str],
    api_client: AsyncClient,
    project: Project,
) -> None:
    _install(monkeypatch, gemini, {"voice-main": _reply(CLEAN)})
    url = "/api/inbox/voice/cleanup"
    assert (await api_client.post(url, json={"text": HEARD})).status_code == 401

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    r = await api_client.post(url, json={"text": HEARD})
    assert r.json() == {"text": CLEAN, "reason": "cleaned"}

    too_long = {"text": "a" * (voice.MAX_CHARS + 1)}
    assert (await api_client.post(url, json=too_long)).status_code == 422
