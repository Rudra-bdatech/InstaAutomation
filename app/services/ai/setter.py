"""Optional Google Gemini Flash (Free Tier) AI DM Setter."""

import httpx

from app.core.config import get_settings

GEMINI_ENDPOINT = (
    "https://generativelanguage.googleapis.com/v1beta/models/"
    "gemini-2.0-flash:generateContent"
)


async def generate_ai_reply(
    *,
    system_prompt: str,
    conversation_history: list[dict[str, str]],
) -> str | None:
    """Generate a concise, brand-aligned DM reply using Google Gemini Flash free tier."""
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
        "generationConfig": {
            "temperature": 0.6,
            "maxOutputTokens": 250,
        },
    }

    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(
            GEMINI_ENDPOINT,
            params={"key": settings.GEMINI_API_KEY},
            json=payload,
        )
        if resp.status_code >= 400:
            return None
        data = resp.json()

    candidates = data.get("candidates") or []
    if not candidates:
        return None
    parts = (candidates[0].get("content") or {}).get("parts") or []
    if not parts:
        return None
    text = str(parts[0].get("text") or "").strip()
    return text or None
