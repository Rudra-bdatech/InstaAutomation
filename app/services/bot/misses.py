"""Unanswered questions: grouping repeats, ignoring noise, and drafting answers for them."""

import json
import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.knowledge import BotMiss
from app.models.project import Project
from app.services.ai.setter import generate_ai_reply
from app.services.bot.knowledge import embed_query, get_index, search

_NON_WORD = re.compile(r"[^\w\s]", re.UNICODE)


def question_key(text: str) -> str:
    """Same key for the same question asked with different case, spacing or punctuation."""
    return " ".join(_NON_WORD.sub(" ", text.lower()).split())[:256]


async def new_miss(
    db: AsyncSession,
    project_id: int,
    question: str,
    best_score: float,
    channel: str,
    now_ms: int,
) -> BotMiss:
    """A BotMiss row for an unanswered question; hidden if this question was marked not relevant."""
    key = question_key(question)
    ignored = await db.scalar(
        select(BotMiss.id)
        .where(BotMiss.project_id == project_id, BotMiss.question_key == key, BotMiss.ignored)
        .limit(1)
    )
    return BotMiss(
        project_id=project_id,
        question=question[:2000],
        question_key=key,
        ignored=ignored is not None,
        best_score=best_score,
        channel=channel,
        created_at_ms=now_ms,
    )


def group_misses(misses: list[BotMiss]) -> list[dict[str, Any]]:
    """Group rows by question key, most-asked first (then most recent)."""
    groups: dict[str, dict[str, Any]] = {}
    for m in misses:  # newest first
        key = m.question_key or question_key(m.question)
        g = groups.get(key)
        if g is None:
            g = groups[key] = {
                "key": key,
                "question": m.question,
                "phrasings": [],
                "count": 0,
                "channels": [],
                "last_at_ms": m.created_at_ms,
            }
        g["count"] += 1
        if m.question not in g["phrasings"] and len(g["phrasings"]) < 10:
            g["phrasings"].append(m.question)
        if m.channel not in g["channels"]:
            g["channels"].append(m.channel)
    return sorted(groups.values(), key=lambda g: (-g["count"], -g["last_at_ms"]))


# A "covered" flag works far more reliably than asking for a bare NOT_FOUND reply:
# with NOT_FOUND, Gemini refused questions that need a rule applied (e.g. a price threshold).
SUGGEST_RULES = """
You draft answers for a business's support chatbot, using only the knowledge below.
Reply with only this JSON (no code fences):
{"covered": true or false, "answer": "...", "alternates": ["..."]}
- covered: true if the knowledge answers the question, including by applying a rule it states
  (for example "free delivery above Rs 999" answers "is delivery free on a Rs 1,500 order?").
  false only if nothing in the knowledge answers it.
- answer: short, specific, friendly (under 80 words), as the business speaking.
  Empty if not covered.
- alternates: 3 to 5 other ways customers ask this, including Hinglish if natural.
""".strip()


def _parse_suggestion(reply: str) -> dict[str, Any] | None:
    text = reply.strip()
    if text.upper().startswith("NOT_FOUND"):
        return None
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        data = json.loads(text[start : end + 1])
    except json.JSONDecodeError:
        return None
    if not isinstance(data, dict) or data.get("covered") is False:
        return None
    answer = str(data.get("answer") or "").strip()
    if not answer:
        return None
    alternates = [str(a).strip() for a in data.get("alternates") or [] if str(a).strip()]
    return {"answer": answer[:4000], "alternates": alternates[:5]}


async def suggest_answer(
    db: AsyncSession, project: Project, question: str, include_internal: bool = False
) -> dict[str, Any]:
    """Draft an answer from the project's knowledge, or say why it can't.

    `include_internal` adds team-only articles: only for drafts a teammate reads first.
    """
    if not get_settings().GEMINI_API_KEY:
        return {"status": "no_ai"}
    index = await get_index(db, project)
    if index.empty:
        return {"status": "not_found"}
    matches = search(
        index, await embed_query(question), k=6, include_internal=include_internal
    )
    blocks = []
    seen: set[int] = set()
    for m in matches:
        if m.entry.item_id in seen:
            continue
        seen.add(m.entry.item_id)
        if m.entry.kind == "qa":
            blocks.append(f"Q: {m.entry.question}\nA: {m.entry.answer}")
        else:
            blocks.append(m.entry.answer)
    reply = await generate_ai_reply(
        system_prompt=f"{SUGGEST_RULES}\n\nKnowledge:\n" + "\n\n".join(blocks),
        conversation_history=[{"role": "lead", "text": f"Customer question: {question}"}],
        temperature=0.2,  # drafts should be steady and stick to the knowledge
    )
    if reply is None:
        return {"status": "error"}
    suggestion = _parse_suggestion(reply)
    if suggestion is None:
        return {"status": "not_found"}
    return {"status": "ok", **suggestion}
