"""Inbox voice typing: Gemini tidies the words the browser heard. Strict by design.

Replies go to customers, often sent with one press of Enter, so the clean-up may only:
- add punctuation, capital letters and paragraph breaks,
- remove filler sounds (umm, uh, er, hmm).
After Gemini answers, `same_words` checks this in code: every other word must be exactly the
words that were heard, in the same order. If anything else differs (a changed number, a
"fixed" word, an added or dropped word), Gemini's version is thrown away and the words stay
as heard. Only text is sent, never the voice recording.

Kept away from the bots' Gemini allowance too:
- It only uses GEMINI_VOICE_MODEL / GEMINI_VOICE_FALLBACK_MODEL, and skips either one if it is
  the same as a bot model (Google counts the free limit per model).
- A daily cap for the whole server (VOICE_CLEANUP_DAILY_LIMIT), and a per-agent minute cap.
- After Google says "limit reached", that model rests for a while instead of being asked again.
"""

import logging
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from app.core.config import get_settings
from app.core.redis import get_redis
from app.services.ai.setter import GEMINI_BASE

logger = logging.getLogger(__name__)

MAX_CHARS = 4000
# Google's free limit was hit: rest that model this long before trying it again.
LIMIT_REST_SECONDS = 15 * 60
# Each agent: at most this many clean-ups a minute (stops a stuck button draining the day).
PER_USER_PER_MINUTE = 8

# Sounds, not words: the only things the clean-up may remove.
FILLERS = frozenset("um umm ummm uh uhh uhhh uhm er erm err hmm hmmm hm mm mmm ah ahh".split())

SYSTEM_PROMPT = (
    "You add punctuation to a support agent's dictated chat reply. The text came from "
    "speech-to-text and has no punctuation.\n"
    "You may ONLY:\n"
    "- add punctuation (. , ? ! : ' -), capital letters and paragraph breaks;\n"
    "- remove filler sounds: umm, um, uh, er, erm, hmm, ah.\n"
    "You must NOT change, fix, add, remove, translate or reorder any other word, even if it "
    "looks wrong. Keep numbers exactly as written (do not turn words into digits or digits "
    "into words). Keep Hindi/Hinglish words exactly as written. Do not answer the text.\n"
    "Reply with only the text."
)


@dataclass
class VoiceResult:
    text: str | None
    # cleaned | unchanged | rejected | off | daily_limit | busy | too_fast
    reason: str


class _LimitHit(Exception):
    """Google answered 429: this model's free limit is used up for now."""


class _Retryable(Exception):
    """Busy or unreachable: worth trying the other voice model."""


def _words(text: str) -> list[str]:
    """The words, ignoring case, punctuation, apostrophes and filler sounds."""
    plain = text.lower().replace("'", "").replace("\u2019", "")
    return [w for w in re.findall(r"\w+", plain) if w not in FILLERS]


def same_words(heard: str, cleaned: str) -> bool:
    """True when the clean-up kept every real word exactly, in order."""
    return _words(heard) == _words(cleaned)


def _day_key() -> str:
    return "instaflow:voice:day:" + datetime.now(UTC).strftime("%Y-%m-%d")


def _rest_key(model: str) -> str:
    return f"instaflow:voice:rest:{model}"


def voice_models() -> list[str]:
    """The voice models to try, never one the bots use."""
    s = get_settings()
    bot_models = {s.GEMINI_MODEL, s.GEMINI_FALLBACK_MODEL}
    models: list[str] = []
    for m in (s.GEMINI_VOICE_MODEL, s.GEMINI_VOICE_FALLBACK_MODEL):
        if m and m not in bot_models and m not in models:
            models.append(m)
    return models


async def _call(client: httpx.AsyncClient, model: str, payload: dict[str, Any]) -> str | None:
    try:
        resp = await client.post(
            f"{GEMINI_BASE}/{model}:generateContent",
            params={"key": get_settings().GEMINI_API_KEY},
            json=payload,
        )
    except httpx.HTTPError as exc:
        logger.warning("voice clean-up: %s request failed: %s", model, type(exc).__name__)
        raise _Retryable from exc
    if resp.status_code == 429:
        raise _LimitHit
    if resp.status_code >= 500:
        logger.warning("voice clean-up: %s returned %s", model, resp.status_code)
        raise _Retryable
    if resp.status_code >= 400:
        logger.error("voice clean-up: %s returned %s: %s", model, resp.status_code, resp.text[:300])
        return None
    candidates = resp.json().get("candidates") or []
    parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
    text = "".join(str(p.get("text") or "") for p in parts if not p.get("thought")).strip()
    return text or None


async def clean_dictation(heard: str, *, user_key: str) -> VoiceResult:
    """Punctuate the heard words. text is None when the heard words should stay as they are."""
    heard = heard.strip()[:MAX_CHARS]
    if not _words(heard):
        return VoiceResult(None, "unchanged")
    s = get_settings()
    models = voice_models()
    if not s.GEMINI_API_KEY or not models or s.VOICE_CLEANUP_DAILY_LIMIT <= 0:
        return VoiceResult(None, "off")

    r = get_redis()
    minute_key = f"instaflow:voice:user:{user_key}:{int(time.time() // 60)}"
    per_minute = await r.incr(minute_key)
    if per_minute == 1:
        await r.expire(minute_key, 90)
    if per_minute > PER_USER_PER_MINUTE:
        return VoiceResult(None, "too_fast")

    # Count first so two agents at the very end of the day can't both slip past the cap.
    day_key = _day_key()
    used = await r.incr(day_key)
    if used == 1:
        await r.expire(day_key, 26 * 3600)
    if used > s.VOICE_CLEANUP_DAILY_LIMIT:
        await r.decr(day_key)
        return VoiceResult(None, "daily_limit")

    payload = {
        "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [{"role": "user", "parts": [{"text": heard}]}],
        "generationConfig": {"temperature": 0.0, "maxOutputTokens": 2000},
    }

    asked = False
    limit_hit = False
    async with httpx.AsyncClient(timeout=15.0) as client:
        for model in models:
            if await r.exists(_rest_key(model)):
                continue
            asked = True
            try:
                text = await _call(client, model, payload)
            except _LimitHit:
                logger.warning("voice clean-up: %s free limit reached, resting it", model)
                await r.set(_rest_key(model), "1", ex=LIMIT_REST_SECONDS)
                limit_hit = True
                continue
            except _Retryable:
                continue
            if text is None:
                continue
            text = text.strip().strip('"').strip()
            if not same_words(heard, text):
                # Gemini changed a real word: never let that reach a customer.
                logger.warning("voice clean-up: %s changed words, kept them as heard", model)
                return VoiceResult(None, "rejected")
            return VoiceResult(text, "cleaned")

    if not asked:
        # Every voice model is resting: nothing was asked of Google, so give the slot back.
        await r.decr(day_key)
        return VoiceResult(None, "daily_limit")
    return VoiceResult(None, "daily_limit" if limit_hit else "busy")
