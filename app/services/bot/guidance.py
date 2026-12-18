"""Bot guidance (plain-English rules for how the bot behaves) and batch testing.

Guidance rules change HOW the bot answers ("ask for the order number first"); facts still come
only from the knowledge. When a rule is saved, `check_rule` asks Gemini whether it states a
fact that the knowledge contradicts, so the team can fix the right place.

Batch testing runs many questions through the real bot without sending or recording anything.
It runs on the worker (which has the embedding model) and keeps its progress in Redis, so the
page can show results as they come in.
"""

import asyncio
import json
import re
import time
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import get_redis
from app.models.knowledge import KnowledgeDoc
from app.models.project import Project
from app.services.ai.setter import generate_ai_reply
from app.services.bot.citations import cite
from app.services.bot.engine import answer
from app.services.bot.knowledge import embed_query, get_index, search

MAX_RULES = 30
MAX_RULE_CHARS = 300
MAX_TEST_QUESTIONS = 30
MAX_QUESTION_CHARS = 500
# Gemini's free tier allows about 15 requests a minute: pause between questions so a batch
# doesn't use them all up (and so live customers still get answers meanwhile).
BATCH_PAUSE_SECONDS = 4.0
BATCH_TTL_SECONDS = 7 * 24 * 3600
# A run that hasn't moved for this long is treated as dead (worker restarted mid-run).
BATCH_STALE_MS = 10 * 60 * 1000


def clean_rules(
    rules: list[dict[str, Any]], stored: list[dict[str, Any]] | None = None
) -> list[dict[str, Any]]:
    """Trimmed rules with ids; empty ones dropped.

    A clash found earlier (`conflict`, set only by the server's check) is kept while the
    rule's text is unchanged; editing the text clears it, as it must be checked again."""
    before = {
        str(r.get("id")): r for r in (stored or []) if isinstance(r, dict) and r.get("id")
    }
    out: list[dict[str, Any]] = []
    for r in rules[:MAX_RULES]:
        text = re.sub(r"\s+", " ", str(r.get("text") or "")).strip()[:MAX_RULE_CHARS]
        if not text:
            continue
        rid = str(r.get("id") or "").strip()[:40] or uuid.uuid4().hex[:12]
        rule: dict[str, Any] = {"id": rid, "text": text, "enabled": bool(r.get("enabled", True))}
        old = before.get(rid) if stored is not None else r
        if old and old.get("text") == text and old.get("conflict"):
            rule["conflict"] = str(old.get("conflict"))[:300]
            rule["conflict_source"] = str(old.get("conflict_source") or "")[:200]
            rule["use_anyway"] = bool(r.get("use_anyway"))
        out.append(rule)
    return out


_CHECK_FIELDS = ("conflict", "conflict_source", "use_anyway")


def record_check(
    rules: list[dict[str, Any]], rule_id: str, text: str, result: dict[str, Any]
) -> list[dict[str, Any]] | None:
    """The rules with this check's outcome saved on the rule, or None if nothing changes
    (rule gone or edited since, or the check couldn't run)."""
    if result.get("status") not in ("ok", "conflict"):
        return None
    out: list[dict[str, Any]] = []
    changed = False
    for r in rules:
        if r.get("id") == rule_id and r.get("text") == text:
            r = {k: v for k, v in r.items() if k not in _CHECK_FIELDS}
            if result["status"] == "conflict":
                r["conflict"] = str(result.get("message") or "May disagree with your knowledge.")
                r["conflict_source"] = str(result.get("source") or "")
            changed = True
        out.append(r)
    return out if changed else None


def clean_questions(questions: list[str]) -> list[str]:
    """One question per entry, trimmed, without duplicates, at most MAX_TEST_QUESTIONS."""
    out: list[str] = []
    seen: set[str] = set()
    for q in questions:
        text = re.sub(r"\s+", " ", str(q or "")).strip()[:MAX_QUESTION_CHARS]
        key = text.lower()
        if text and key not in seen:
            seen.add(key)
            out.append(text)
        if len(out) >= MAX_TEST_QUESTIONS:
            break
    return out


# --- does a rule contradict the knowledge? ---------------------------------------------------

_CHECK_RULES = """
You compare one rule that a business wrote for its support chatbot with that business's
knowledge (numbered below).

Does the rule state a FACT (a number, price, time limit, date, policy, product detail or
contact detail) that disagrees with the knowledge? Rules about behaviour (tone, language,
asking for details first, when to hand over, what not to talk about) never disagree.
A rule that adds a fact the knowledge doesn't mention does not disagree either.

Reply with exactly OK
or with: CONFLICT [n]: one short sentence for the business saying what differs, naming both
values (for example: The rule says returns within 15 days, but the knowledge says 30 days.)
""".strip()

_CONFLICT = re.compile(r"CONFLICT\s*\[?(\d+)?\]?\s*:?\s*(.*)", re.IGNORECASE | re.DOTALL)


async def check_rule(db: AsyncSession, project: Project, text: str) -> dict[str, Any]:
    """{status: ok|conflict|no_ai|error, message, source}. Runs on the worker."""
    text = text.strip()
    if not get_settings().GEMINI_API_KEY:
        return {"status": "no_ai", "message": "", "source": ""}
    index = await get_index(db, project)
    if index.empty:
        return {"status": "ok", "message": "", "source": ""}
    matches = search(index, await embed_query(text), k=5, include_internal=True)
    used: list[Any] = []
    for m in matches:
        if all(u.entry.item_id != m.entry.item_id for u in used):
            used.append(m)
    if not used:
        return {"status": "ok", "message": "", "source": ""}
    blocks = []
    for i, m in enumerate(used, start=1):
        e = m.entry
        body = f"Q: {e.question}\nA: {e.answer}" if e.kind == "qa" else e.answer
        blocks.append(f"[{i}] {body}")
    reply = await generate_ai_reply(
        system_prompt=_CHECK_RULES,
        conversation_history=[
            {
                "role": "user",
                "text": f"Rule: {text}\n\nKnowledge:\n" + "\n\n".join(blocks),
            }
        ],
        temperature=0.0,
        max_tokens=200,
    )
    if not reply:
        return {"status": "error", "message": "", "source": ""}
    found = _CONFLICT.search(reply)
    if not found or reply.strip().upper().startswith("OK"):
        return {"status": "ok", "message": "", "source": ""}
    n = int(found.group(1)) if found.group(1) else 0
    message = re.sub(r"\s+", " ", found.group(2)).strip()[:300]
    source = ""
    if 1 <= n <= len(used):
        source = await _source_label(db, used[n - 1].entry)
    return {"status": "conflict", "message": message, "source": source}


async def _source_label(db: AsyncSession, entry: Any) -> str:
    if entry.kind == "qa":
        return f"Q&A: {entry.question}"
    if entry.doc_id:
        doc = await db.scalar(select(KnowledgeDoc).where(KnowledgeDoc.id == entry.doc_id))
        if doc is not None:
            return doc.filename
    return ""


# --- batch testing -----------------------------------------------------------------------------


def _batch_key(project_id: int) -> str:
    return f"instaflow:{project_id}:bot-batch"


async def get_batch(project_id: int) -> dict[str, Any] | None:
    raw = await get_redis().get(_batch_key(project_id))
    if not raw:
        return None
    state: dict[str, Any] = json.loads(raw)
    idle_ms = _now_ms() - int(state.get("updated_at") or 0)
    if state.get("state") == "running" and idle_ms > BATCH_STALE_MS:
        state["state"] = "stopped"  # the worker died mid-run
    return state


async def clear_batch(project_id: int) -> None:
    await get_redis().delete(_batch_key(project_id))


async def set_batch(project_id: int, state: dict[str, Any]) -> None:
    state["updated_at"] = _now_ms()
    await get_redis().set(_batch_key(project_id), json.dumps(state), ex=BATCH_TTL_SECONDS)


def new_batch(questions: list[str]) -> dict[str, Any]:
    return {
        "id": uuid.uuid4().hex[:12],
        "state": "running",
        "total": len(questions),
        "questions": questions,
        "results": [],
        "started_at": _now_ms(),
    }


def _now_ms() -> int:
    return int(time.time() * 1000)


async def _one(db: AsyncSession, project: Project, question: str) -> dict[str, Any]:
    reply = await answer(db, project, [{"role": "lead", "text": question}], question)
    if reply is None:
        return {"question": question, "kind": "silent", "source": "none", "text": "", "sources": []}
    text, sources = await cite(db, reply)
    labels = [str(s.get("label") or "") for s in sources]
    if reply.source == "qa" and reply.used:
        labels = [f"Q&A: {reply.used[0].entry.question}"]
    return {
        "question": question,
        "kind": reply.kind,
        "source": reply.source,
        "text": text,
        "sources": [label for label in labels if label],
    }


async def run_batch(db: AsyncSession, project_id: int, batch_id: str) -> None:
    """Answer each question of the current batch in turn, saving results as they come."""
    state = await get_batch(project_id)
    if not state or state.get("id") != batch_id:
        return
    for question in list(state.get("questions") or []):
        current = await get_batch(project_id)
        if not current or current.get("id") != batch_id or current.get("state") != "running":
            return  # stopped, or a newer run replaced this one
        # Re-read the project each time so a rule saved mid-run is used for the rest.
        project = await db.scalar(select(Project).where(Project.id == project_id))
        if project is None:
            return
        await db.refresh(project)
        try:
            result = await _one(db, project, question)
        except Exception:  # noqa: BLE001 - one bad question must not end the whole run
            result = {"question": question, "kind": "error", "source": "none", "text": "",
                      "sources": []}
        # Answering takes seconds: Stop (or a new run) may have happened meanwhile. Save onto
        # the latest state, never the copy read before, or Stop would be undone.
        current = await get_batch(project_id)
        if not current or current.get("id") != batch_id or current.get("state") != "running":
            return
        current["results"].append(result)
        if len(current["results"]) >= int(current.get("total") or 0):
            current["state"] = "done"
        await set_batch(project_id, current)
        if current["state"] == "done":
            return
        if result.get("source") == "ai" or result.get("kind") == "handoff":
            await asyncio.sleep(BATCH_PAUSE_SECONDS)
