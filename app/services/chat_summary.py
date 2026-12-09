"""One-click AI summary of an Inbox chat: the problem, what's been done, what's pending."""

import json
import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.services.ai.setter import generate_ai_reply

MAX_MESSAGES = 80
MAX_CHARS = 12000
MIN_CUSTOMER_MESSAGES = 1

RULES = """You summarise a customer-support chat for a teammate who is about to take it over.
Reply with ONLY a JSON object, no markdown, with exactly these keys:
"problem": what the customer needs, in one short sentence (include order numbers, amounts, names).
"done": what the bot and the team have already said or done, in one short sentence.
"waiting": who the chat is waiting on and for what, in one short sentence
  (e.g. "Customer to send a screenshot" or "Team to confirm the refund").
Write in English even if the chat is in another language. Never invent facts that aren't in the
chat; write "Nothing yet" when a part is empty. Internal notes are visible only to the team."""

WHO = {"lead": "Customer", "bot": "Bot", "agent": "Team"}


async def _transcript(db: AsyncSession, lead: Lead) -> tuple[str, int]:
    rows = (
        await db.scalars(
            select(Message)
            .where(
                Message.project_id == lead.project_id,
                Message.subscriber_id == lead.subscriber_id,
            )
            .order_by(Message.id.desc())
            .limit(MAX_MESSAGES)
        )
    ).all()
    lines: list[tuple[int, str]] = []
    customer = 0
    for m in rows:
        if not m.text:
            continue
        if m.role == "lead":
            customer += 1
        lines.append((m.created_at_ms or 0, f"{WHO.get(m.role, m.role)}: {m.text}"))
    for note in (lead.metadata_json or {}).get("notes") or []:
        if isinstance(note, dict) and note.get("text"):
            at = int(note.get("created_at_ms") or note.get("at") or 0)
            lines.append((at, f"Internal note ({note.get('author', 'Team')}): {note['text']}"))
    lines.sort(key=lambda x: x[0])
    text = "\n".join(line for _, line in lines)
    return text[-MAX_CHARS:], customer


def _parse(reply: str) -> dict[str, str] | None:
    match = re.search(r"\{.*\}", reply, re.S)
    if not match:
        return None
    try:
        data = json.loads(match.group(0))
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    keys = ("problem", "done", "waiting")
    out = {k: " ".join(str(data.get(k) or "").split())[:300] for k in keys}
    return out if out["problem"] else None


async def summarize_chat(db: AsyncSession, lead: Lead) -> dict[str, Any]:
    if not get_settings().GEMINI_API_KEY:
        return {"status": "no_ai"}
    transcript, customer = await _transcript(db, lead)
    if customer < MIN_CUSTOMER_MESSAGES:
        return {"status": "too_short"}
    reply = await generate_ai_reply(
        system_prompt=RULES,
        conversation_history=[{"role": "lead", "text": transcript}],
        temperature=0.2,
    )
    parsed = _parse(reply or "")
    if parsed is None:
        return {"status": "failed"}
    return {"status": "ok", **parsed}


# --- Rewrite a draft reply ------------------------------------------------------------------

REWRITE_STYLES = {
    "friendly": "Make it warmer and friendlier, still professional. Keep the same meaning.",
    "shorter": "Make it shorter and clearer. Keep every fact, number and link.",
    "formal": "Make it more formal and polished, suitable for a business customer.",
    "fix": "Only fix spelling, grammar and punctuation. Change nothing else.",
}

REWRITE_RULES = """You rewrite a support agent's draft reply to a customer.
{style}
Rules: write in exactly the same language and script as the draft. An English draft must
stay in English; never translate it.
Keep order numbers, amounts, names, links and emojis exactly. Say only what the draft says:
never add new facts, promises, status updates (such as "has been processed"), time units or
details that aren't in it (e.g. "days" must not become "business days").
It's a chat message, not a letter: no "Dear Customer", no sign-off or signature.
Reply with ONLY the rewritten message, no quotes or notes."""

MAX_DRAFT_CHARS = 2000


async def rewrite_reply(text: str, style: str) -> dict[str, Any]:
    if style not in REWRITE_STYLES:
        return {"status": "bad_style"}
    draft = text.strip()
    if not draft:
        return {"status": "empty"}
    if not get_settings().GEMINI_API_KEY:
        return {"status": "no_ai"}
    reply = await generate_ai_reply(
        system_prompt=REWRITE_RULES.format(style=REWRITE_STYLES[style]),
        conversation_history=[{"role": "lead", "text": draft[:MAX_DRAFT_CHARS]}],
        temperature=0.2,
    )
    out = (reply or "").strip().strip('"').strip()
    if not out:
        return {"status": "failed"}
    return {"status": "ok", "text": out}
