"""Google Gemini (free tier) text generation for bot replies."""

import asyncio
import logging
from typing import Any

import httpx

from app.core.config import get_settings

logger = logging.getLogger(__name__)

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
# Busy, rate-limited, or temporarily broken: worth one try on the fallback model.
RETRYABLE_STATUS = {429, 500, 502, 503, 504}


async def _generate(client: httpx.AsyncClient, model: str, payload: dict[str, Any]) -> str | None:
    """One generateContent call. Returns the reply, or None when it can't produce one."""
    try:
        resp = await client.post(
            f"{GEMINI_BASE}/{model}:generateContent",
            params={"key": get_settings().GEMINI_API_KEY},
            json=payload,
        )
    except httpx.HTTPError as exc:
        logger.warning("gemini %s request failed: %s", model, exc)
        raise _Retryable from exc
    if resp.status_code in RETRYABLE_STATUS:
        logger.warning("gemini %s returned %s", model, resp.status_code)
        raise _Retryable
    if resp.status_code >= 400:
        logger.error("gemini %s returned %s: %s", model, resp.status_code, resp.text[:300])
        return None

    candidates = resp.json().get("candidates") or []
    parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
    # Thinking models may include their reasoning as `thought` parts; only the reply counts.
    text = "".join(str(p.get("text") or "") for p in parts if not p.get("thought")).strip()
    return text or None


class _Retryable(Exception):
    pass


async def generate_ai_reply(
    *,
    system_prompt: str,
    conversation_history: list[dict[str, str]],
    temperature: float = 0.4,
    max_tokens: int = 800,
    request_seconds: float = 15.0,
) -> str | None:
    """Generate a concise reply with Gemini. None if no key, an error, or the free limit is hit."""
    settings = get_settings()
    if not settings.GEMINI_API_KEY:
        return None

    contents = []
    for msg in conversation_history[-10:]:
        role = "model" if msg.get("role") in ("bot", "agent") else "user"
        contents.append({"role": role, "parts": [{"text": msg.get("text", "")}]})

    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": contents,
        "generationConfig": {"temperature": temperature, "maxOutputTokens": max_tokens},
    }
    models = [settings.GEMINI_MODEL]
    if settings.GEMINI_FALLBACK_MODEL and settings.GEMINI_FALLBACK_MODEL != settings.GEMINI_MODEL:
        models.append(settings.GEMINI_FALLBACK_MODEL)

    max_attempts = 2 if len(models) == 1 else 1
    async with httpx.AsyncClient(timeout=request_seconds) as client:
        for model in models:
            for attempt in range(max_attempts):
                try:
                    return await _generate(client, model, payload)
                except _Retryable:
                    if attempt + 1 < max_attempts:
                        await asyncio.sleep(0.5)
                        continue
                    break
    return None
