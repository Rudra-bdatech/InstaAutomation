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
