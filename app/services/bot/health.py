"""Bot health: how often the bot answered vs handed off, and which knowledge it used most."""

from collections import Counter
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import BotReplyLog, KnowledgeDoc, KnowledgeItem
from app.models.project import Project

DAY_MS = 24 * 60 * 60 * 1000
TOP_N = 5


def _rate(answered: int, total: int) -> int | None:
    return round(100 * answered / total) if total else None


async def bot_health(
    db: AsyncSession, project: Project, now_ms: int, days: int = 7
) -> dict[str, Any]:
    """Stats for the last `days` days, plus the answer rate of the `days` before for comparison."""
    start = now_ms - days * DAY_MS
    prev_start = start - days * DAY_MS
    rows = (
        await db.execute(
            select(
                BotReplyLog.kind,
                BotReplyLog.source,
                BotReplyLog.qa_ids,
                BotReplyLog.doc_ids,
                BotReplyLog.feedback,
                BotReplyLog.created_at_ms,
            ).where(
                BotReplyLog.project_id == project.id,
                BotReplyLog.created_at_ms >= prev_start,
                BotReplyLog.created_at_ms <= now_ms,
            )
        )
    ).all()

    answered = handed_off = from_qa = from_ai = prev_answered = prev_total = 0
    solved = not_solved = 0
    qa_uses: Counter[int] = Counter()
    doc_uses: Counter[int] = Counter()
    for kind, source, qa_ids, doc_ids, feedback, at in rows:
        if at < start:
            prev_total += 1
            prev_answered += kind == "answer"
            continue
        if kind != "answer":
            handed_off += 1
            continue
        answered += 1
        solved += feedback == "solved"
        not_solved += feedback == "not_solved"
        if source == "qa":
            from_qa += 1
        else:
            from_ai += 1
        qa_uses.update(set(qa_ids or []))
        doc_uses.update(set(doc_ids or []))

    qa_names = {
        i: q
        for i, q in (
            await db.execute(
                select(KnowledgeItem.id, KnowledgeItem.question).where(
                    KnowledgeItem.project_id == project.id, KnowledgeItem.kind == "qa"
                )
            )
        ).all()
    }
    doc_names = {
        i: n
        for i, n in (
            await db.execute(
                select(KnowledgeDoc.id, KnowledgeDoc.filename).where(
                    KnowledgeDoc.project_id == project.id
                )
            )
        ).all()
    }
    top_qas = [
        {"id": i, "question": qa_names[i], "uses": n}
        for i, n in qa_uses.most_common()
        if i in qa_names
    ][:TOP_N]
    top_docs = [
        {"id": i, "name": doc_names[i], "uses": n}
        for i, n in doc_uses.most_common()
        if i in doc_names
    ][:TOP_N]
    unused_qas = sum(1 for i in qa_names if i not in qa_uses)
    total = answered + handed_off
    return {
        "days": days,
        "total": total,
        "answered": answered,
        "handed_off": handed_off,
        "answer_rate": _rate(answered, total),
        "previous_answer_rate": _rate(prev_answered, prev_total),
        # "Did this solve your issue?": share of answered ones where the customer said Yes.
        "solved": solved,
        "not_solved": not_solved,
        "solved_rate": _rate(solved, solved + not_solved),
        "from_qa": from_qa,
        "from_ai": from_ai,
        "top_qas": top_qas,
        "top_docs": top_docs,
        "qa_count": len(qa_names),
        "unused_qas": unused_qas,
    }
