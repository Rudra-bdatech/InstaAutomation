"""Gemini helper: model fallback, timeouts, and thinking-model replies."""

from typing import Any

import httpx
import pytest

from app.core.config import get_settings
from app.services.ai import setter

_RealAsyncClient = httpx.AsyncClient


def _reply(*parts: dict[str, Any]) -> httpx.Response:
    return httpx.Response(200, json={"candidates": [{"content": {"parts": list(parts)}}]})


@pytest.fixture
def gemini(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Route Gemini calls to `responses[model]`; returns the models called, in order."""
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "key")
    monkeypatch.setattr(get_settings(), "GEMINI_MODEL", "primary")
    monkeypatch.setattr(get_settings(), "GEMINI_FALLBACK_MODEL", "backup")
    called: list[str] = []
    return called


def _install(monkeypatch: pytest.MonkeyPatch, called: list[str], responses: dict[str, Any]) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        model = request.url.path.rsplit("/", 1)[-1].split(":")[0]
        called.append(model)
        result = responses[model]
        if isinstance(result, Exception):
            raise result
        return result  # type: ignore[no-any-return]

    class FakeClient(_RealAsyncClient):
        def __init__(self, **kwargs: Any) -> None:
            super().__init__(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(setter.httpx, "AsyncClient", FakeClient)


async def _ask() -> str | None:
    return await setter.generate_ai_reply(
        system_prompt="Be brief.", conversation_history=[{"role": "lead", "text": "hi"}]
    )


async def test_uses_primary_model_and_skips_thought_parts(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str]
) -> None:
    _install(
        monkeypatch,
        gemini,
        {"primary": _reply({"text": "thinking...", "thought": True}, {"text": "Hello!"})},
    )
    assert await _ask() == "Hello!"
    assert gemini == ["primary"]


@pytest.mark.parametrize(
    "failure",
    [httpx.Response(503, json={}), httpx.Response(429, json={}), httpx.ReadTimeout("slow")],
)
async def test_busy_or_slow_primary_falls_back(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str], failure: Any
) -> None:
    _install(monkeypatch, gemini, {"primary": failure, "backup": _reply({"text": "From backup"})})
    assert await _ask() == "From backup"
    assert gemini == ["primary", "backup"]


async def test_both_failing_or_retired_returns_none(
    monkeypatch: pytest.MonkeyPatch, gemini: list[str]
) -> None:
    timeouts = {"primary": httpx.ReadTimeout("x"), "backup": httpx.ReadTimeout("y")}
    _install(monkeypatch, gemini, timeouts)
    assert await _ask() is None

    gemini.clear()
    _install(monkeypatch, gemini, {"primary": httpx.Response(404, json={"error": "retired"})})
    assert await _ask() is None
    assert gemini == ["primary"]  # a 404 isn't retried on another model
