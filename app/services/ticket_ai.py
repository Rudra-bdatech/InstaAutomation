"""Phase C: help for the team on tickets. Everything works with no API key.

- Fingerprint: every ticket gets an embedding from the local e5 model (worker only).
- Category: keywords (English + Hinglish) first, then the closest example sentence.
- Similar / trending: cosine similarity between fingerprints (plain numpy, fine in the API).
- Suggested reply: the best matching Knowledge Q&A; a Gemini draft when a key is set.
- Summary: 1-2 lines from Gemini when a key is set; otherwise the card shows the latest message.
- Reports: counting from the tickets table.
"""

import asyncio
import re
from typing import Any

import numpy as np
from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket, TicketEvent
from app.services import tickets as svc
from app.services.ai.setter import generate_ai_reply

# "Similar" needs the same category AND a close fingerprint. On short complaints the e5 score
# alone overlaps too much (same problem 0.78-0.90, different problems up to 0.90), while the
# category keywords separate them well. Tuned on sample English + Hinglish complaints
# (Hinglish vs English pairs score lower, ~0.80): this catches ~7 in 8 real look-alikes with
# few wrong ones. Tickets with no category ("other") only match when nearly word for word.
SIMILAR_SAME_CATEGORY = 0.80
SIMILAR_ANY_CATEGORY = 0.92
CATEGORY_MIN = 0.86
SIMILAR_DAYS = 7
TRENDING_HOURS = 24
TRENDING_MIN = 3
ANALYZE_BATCH = 20
SUMMARY_REFRESH_MS = 10 * 60 * 1000
CONTEXT_BEFORE_MS = 6 * svc.HOUR_MS  # the chat leading up to the ticket counts as its story

# Category keywords: whole words plus common endings ("deliver" → "delivered", "delivery").
KEYWORDS: dict[str, list[str]] = {
    "refund": [
        "refund",
        "money back",
        "paisa wapas",
        "paise wapas",
        "paisa vapas",
        "paise vapas",
        "return",
        "reimburse",
        "reimbursement",
    ],
    "payment": [
        "payment",
        "upi",
        "deducted",
        "debited",
        "charged",
        "transaction",
        "gpay",
        "phonepe",
        "paytm",
        "emi",
        "credit card",
        "debit card",
        "invoice",
    ],
    "delivery": [
        "deliver",
        "parcel",
        "courier",
        "shipment",
        "shipping",
        "shipped",
        "tracking",
        "dispatch",
        "not received",
        "didn't receive",
        "didnt receive",
        "nahi mila",
        "nahi aaya",
        "late",
        "delay",
    ],
    "product issue": [
        "damaged",
        "broken",
        "defective",
        "faulty",
        "not working",
        "kharab",
        "tuta",
        "toota",
        "wrong item",
        "wrong product",
        "wrong size",
        "wrong colour",
        "wrong color",
        "missing item",
        "missing part",
        "quality",
    ],
    "account": [
        "login",
        "log in",
        "sign in",
        "signin",
        "password",
        "otp",
        "account",
        "verify",
        "verification",
    ],
}
_KEYWORD_RES = {
    cat: re.compile(
        r"\b(?:" + "|".join(re.escape(w) for w in words) + r")(?:s|es|ed|d|ing|y|ies|ment)?\b",
        re.IGNORECASE,
    )
    for cat, words in KEYWORDS.items()
}

# Example complaints per category, for when no keyword matches.
EXAMPLES: dict[str, list[str]] = {
    "refund": ["I want my money back for this order", "Please give me a refund"],
    "payment": [
        "Money was taken from my bank but the order failed",
        "My payment did not go through",
    ],
    "delivery": ["My order has not arrived yet", "Where is my order, it is taking too long"],
    "product issue": [
        "The item I received is broken",
        "The product stopped working after one day",
    ],
    "account": ["I can't get into my account", "I forgot my password and can't sign in"],
}

SUMMARY_RULES = (
    "You summarise a customer support chat for a support teammate. In one or two short "
    "sentences (under 200 characters), say what the problem is and what the customer wants. "
    "Write in English even if the chat is in Hindi or Hinglish. No greeting, no names, no "
    "quotes, no bullet points."
)


# --- fingerprints and categories (worker: needs the local model) ---------------------------


async def _embed(texts: list[str]) -> np.ndarray:
    from app.services.bot.embedder import get_embedder

    vectors: np.ndarray = await asyncio.to_thread(get_embedder().embed, texts, "query")
    return vectors


_example_cache: tuple[list[str], np.ndarray] | None = None


async def _examples() -> tuple[list[str], np.ndarray]:
    global _example_cache
    if _example_cache is None:
        labels = [cat for cat, lines in EXAMPLES.items() for _ in lines]
        lines = [line for group in EXAMPLES.values() for line in group]
        _example_cache = (labels, await _embed(lines))
    return _example_cache


def clear_cache() -> None:
    global _example_cache
    _example_cache = None


def keyword_category(text: str) -> str | None:
    """The category whose keywords appear most often; None if no keyword matches."""
    best, best_hits = None, 0
    for cat, pattern in _KEYWORD_RES.items():
        hits = len(pattern.findall(text))
        if hits > best_hits:
            best, best_hits = cat, hits
    return best


async def _example_category(vector: np.ndarray) -> str | None:
    labels, matrix = await _examples()
    scores = matrix @ vector
    row = int(np.argmax(scores))
    return labels[row] if float(scores[row]) >= CATEGORY_MIN else None


def _is_chip(text: str) -> bool:
    from app.services.bot import ig_buttons
    from app.services.bot.ticket_flow import CHOICE_LABELS

    labels = {*CHOICE_LABELS.values(), *ig_buttons.CHIP_TITLES, ig_buttons.REOPEN_TITLE}
    return text in labels or text.startswith("Rated ⭐") or "⭐" in text[:4]


async def _chat(db: AsyncSession, ticket: Ticket, limit: int = 30) -> list[Message]:
    """The ticket's conversation: from a little before it opened, oldest first."""
    rows = await db.scalars(
        select(Message)
        .where(
            Message.project_id == ticket.project_id,
            Message.subscriber_id == ticket.subscriber_id,
            Message.created_at_ms >= ticket.created_at_ms - CONTEXT_BEFORE_MS,
        )
        .order_by(Message.id.desc())
        .limit(limit)
    )
    return list(reversed(rows.all()))


async def ticket_text(db: AsyncSession, ticket: Ticket) -> str:
    """What the ticket is about: its subject plus the customer's first messages after it opened."""
    parts = [ticket.subject]
    for m in await _chat(db, ticket):
        if m.role != "lead" or m.created_at_ms < ticket.created_at_ms or not m.text:
            continue
        if _is_chip(m.text) or m.text in parts:
            continue
        parts.append(m.text)
        if len(parts) >= 4:
            break
    return "\n".join(parts)[:1000]


async def _agent_set_category(db: AsyncSession, ticket: Ticket) -> bool:
    found = await db.scalar(
        select(TicketEvent.id)
        .where(
            TicketEvent.ticket_id == ticket.id,
            TicketEvent.kind == "category",
            TicketEvent.actor != "bot",
        )
        .limit(1)
    )
    return found is not None


async def _auto_category(
    db: AsyncSession, ticket: Ticket, text: str, vector: np.ndarray, at_ms: int
) -> None:
    """Pick a category for a ticket still on "other". A teammate's choice always wins."""
    if ticket.category != "other" or await _agent_set_category(db, ticket):
        return
    category = keyword_category(text) or await _example_category(vector)
    if category and category != ticket.category:
        db.add(
            TicketEvent(
                ticket_id=ticket.id,
                kind="category",
                actor="bot",
                data={"old": ticket.category, "new": category},
                created_at_ms=at_ms,
            )
        )
        ticket.category = category


async def summarize(db: AsyncSession, ticket: Ticket) -> str | None:
    """1-2 line AI summary of the ticket's chat. None without a key or if Gemini fails."""
    if not get_settings().GEMINI_API_KEY:
        return None
    who = {"lead": "Customer", "bot": "Bot", "agent": "Team"}
    lines = [f"{who.get(m.role, m.role)}: {m.text}" for m in await _chat(db, ticket) if m.text]
    transcript = f"Ticket subject: {ticket.subject}\n\n" + "\n".join(lines)[-6000:]
    reply = await generate_ai_reply(
        system_prompt=SUMMARY_RULES,
        conversation_history=[{"role": "lead", "text": transcript}],
        temperature=0.2,
    )
    if not reply:
        return None
    text = " ".join(reply.split()).strip('"')
    return text[:300] or None


async def analyze_pending(db: AsyncSession, now_ms: int) -> int:
    """Cron: fingerprint and categorise new tickets; refresh AI summaries. Returns how many."""
    fresh = list(
        (
            await db.scalars(
                select(Ticket)
                .where(Ticket.embedding.is_(None))
                .order_by(Ticket.id)
                .limit(ANALYZE_BATCH)
            )
        ).all()
    )
    if fresh:
        texts = [await ticket_text(db, t) for t in fresh]
        vectors = await _embed(texts)
        from app.services.bot.embedder import to_bytes

        for ticket, text, vector in zip(fresh, texts, vectors, strict=True):
            ticket.embedding = to_bytes(vector[None, :])
            await _auto_category(db, ticket, text, vector, now_ms)
            ticket.summary = await summarize(db, ticket) or ticket.summary
            ticket.analyzed_at_ms = now_ms
        await db.commit()
        for ticket in fresh:
            await svc.publish(ticket)

    refreshed = 0
    if get_settings().GEMINI_API_KEY:
        # Open tickets where the customer wrote more since the last summary.
        newer = exists().where(
            Message.project_id == Ticket.project_id,
            Message.subscriber_id == Ticket.subscriber_id,
            Message.role == "lead",
            Message.created_at_ms > Ticket.analyzed_at_ms,
        )
        stale = (
            await db.scalars(
                select(Ticket)
                .where(
                    Ticket.status.in_(svc.ACTIVE),
                    Ticket.analyzed_at_ms.is_not(None),
                    Ticket.analyzed_at_ms < now_ms - SUMMARY_REFRESH_MS,
                    newer,
                )
                .limit(10)
            )
        ).all()
        for ticket in stale:
            ticket.summary = await summarize(db, ticket) or ticket.summary
            ticket.analyzed_at_ms = now_ms
            refreshed += 1
        if stale:
            await db.commit()
    return len(fresh) + refreshed


# --- similar and trending (API: numpy only, no model) --------------------------------------


def _vector(ticket: Ticket) -> np.ndarray | None:
    if not ticket.embedding:
        return None
    from app.services.bot.embedder import from_bytes

    row: np.ndarray = from_bytes(ticket.embedding)[0]
    return row


def alike(score: float, category_a: str, category_b: str) -> bool:
    """Two tickets are about the same problem (see the thresholds at the top)."""
    if score >= SIMILAR_ANY_CATEGORY:
        return True
    return category_a == category_b != "other" and score >= SIMILAR_SAME_CATEGORY


def brief(ticket: Ticket) -> dict[str, Any]:
    return {
        "id": ticket.id,
        "number": svc.display_id(ticket),
        "subject": ticket.subject,
        "status": ticket.status,
        "category": ticket.category,
        "subscriber_id": ticket.subscriber_id,
        "created_at_ms": ticket.created_at_ms,
    }


async def similar_tickets(db: AsyncSession, ticket: Ticket, now_ms: int) -> list[dict[str, Any]]:
    """Other tickets from the last 7 days that look like this one, most alike first."""
    vector = _vector(ticket)
    if vector is None:
        return []
    others = (
        await db.scalars(
            select(Ticket)
            .where(
                Ticket.project_id == ticket.project_id,
                Ticket.id != ticket.id,
                Ticket.embedding.is_not(None),
                Ticket.created_at_ms >= now_ms - SIMILAR_DAYS * svc.DAY_MS,
            )
            .order_by(Ticket.id.desc())
            .limit(500)
        )
    ).all()
    scored: list[tuple[float, Ticket]] = []
    for other in others:
        other_vector = _vector(other)
        if other_vector is None:
            continue
        score = float(other_vector @ vector)
        if alike(score, ticket.category, other.category):
            scored.append((score, other))
    scored.sort(key=lambda pair: -pair[0])
    return [{**brief(t), "score": round(s, 3)} for s, t in scored[:10]]


async def trending(db: AsyncSession, project: Project, now_ms: int) -> list[dict[str, Any]]:
    """Groups of 3+ look-alike tickets from the last 24 hours (a bigger problem brewing)."""
    rows = (
        await db.scalars(
            select(Ticket)
            .where(
                Ticket.project_id == project.id,
                Ticket.embedding.is_not(None),
                Ticket.created_at_ms >= now_ms - TRENDING_HOURS * svc.HOUR_MS,
            )
            .order_by(Ticket.id)
            .limit(500)
        )
    ).all()
    recent: list[Ticket] = []
    vectors: list[np.ndarray] = []
    for t in rows:
        v = _vector(t)
        if v is not None:
            recent.append(t)
            vectors.append(v)
    if len(recent) < TRENDING_MIN:
        return []
    matrix = np.vstack(vectors)
    scores = matrix @ matrix.T
    n = len(recent)
    pairs = np.array(
        [
            [alike(float(scores[i, j]), recent[i].category, recent[j].category) for j in range(n)]
            for i in range(n)
        ]
    )
    left = set(range(len(recent)))
    groups: list[dict[str, Any]] = []
    while left:
        # The ticket with the most look-alikes still ungrouped leads the next group.
        lead = max(left, key=lambda i: sum(1 for j in left if pairs[i, j]))
        members = [j for j in left if pairs[lead, j]]
        if len(members) < TRENDING_MIN:
            break
        left -= set(members)
        groups.append(
            {
                "count": len(members),
                "subject": recent[lead].subject,
                "tickets": [brief(recent[j]) for j in sorted(members, reverse=True)],
            }
        )
    return groups


# --- the ticket card's extra info -----------------------------------------------------------


async def latest_from_customer(db: AsyncSession, ticket: Ticket) -> dict[str, Any] | None:
    """The customer's latest real message since the ticket opened (taps don't count)."""
    rows = await db.scalars(
        select(Message)
        .where(
            Message.project_id == ticket.project_id,
            Message.subscriber_id == ticket.subscriber_id,
            Message.role == "lead",
            Message.created_at_ms > ticket.created_at_ms,
        )
        .order_by(Message.id.desc())
        .limit(10)
    )
    for m in rows:
        if m.text and not _is_chip(m.text) and m.text != "Reopen ticket":
            return {"text": m.text, "created_at_ms": m.created_at_ms}
    return None


async def category_by_bot(db: AsyncSession, ticket: Ticket) -> bool:
    actor = await db.scalar(
        select(TicketEvent.actor)
        .where(TicketEvent.ticket_id == ticket.id, TicketEvent.kind == "category")
        .order_by(TicketEvent.id.desc())
        .limit(1)
    )
    return actor == "bot"


# --- suggested reply (worker: searches the knowledge with the local model) ------------------


DRAFT_QA_MARGIN = 0.04


async def suggest_reply(db: AsyncSession, project: Project, subscriber_id: str) -> dict[str, Any]:
    """A draft reply for the customer's latest question, from the project's Knowledge."""
    from app.services.bot.ingest import embed_pending_items
    from app.services.bot.knowledge import embed_query, get_index, search
    from app.services.bot.misses import suggest_answer
    from app.services.bot.ticket_flow import last_question

    question = await last_question(db, project.id, subscriber_id)
    if not question or _is_chip(question):
        ticket = await svc.active_ticket(db, project.id, subscriber_id)
        question = ticket.subject if ticket else ""
    if not question:
        return {"status": "no_question"}
    await embed_pending_items(db, project.id)
    index = await get_index(db, project)
    if index.empty:
        return {"status": "no_knowledge", "question": question}

    if get_settings().GEMINI_API_KEY:
        drafted = await suggest_answer(db, project, question, include_internal=True)
        if drafted.get("status") == "ok":
            return {
                "status": "ok",
                "source": "ai",
                "text": drafted["answer"],
                "question": question,
            }
        if drafted.get("status") == "not_found":
            return {"status": "not_found", "question": question}
        # Gemini failed (limit hit, error): fall back to the stored Q&A answers below.

    matches = search(index, await embed_query(question), k=6, include_internal=True)
    best = next((m for m in matches if m.entry.kind == "qa"), None)
    # Only a draft: the agent reads it before sending, so a looser match is fine here.
    if best is None or best.score < project.bot_threshold + DRAFT_QA_MARGIN:
        return {"status": "not_found", "question": question}
    return {
        "status": "ok",
        "source": "qa",
        "text": best.entry.answer,
        "matched_question": best.entry.question,
        "question": question,
    }


# --- reports (API: counting only) -----------------------------------------------------------


def _avg(values: list[int]) -> int | None:
    return int(sum(values) / len(values)) if values else None


def _period(rows: list[Ticket], start: int, end: int, now_ms: int) -> dict[str, Any]:
    opened = [t for t in rows if start <= t.created_at_ms < end]
    resolved = [t for t in rows if t.resolved_at_ms and start <= t.resolved_at_ms < end]
    replied = [t for t in opened if t.first_response_at_ms]
    # Tickets whose 24-hour promise is decided: answered, or past the deadline.
    decided = [t for t in opened if t.first_response_at_ms or t.due_at_ms <= now_ms]
    on_time = [
        t for t in decided if t.first_response_at_ms and t.first_response_at_ms <= t.due_at_ms
    ]
    ratings = [t.rating for t in resolved if t.rating]
    return {
        "opened": len(opened),
        "resolved": len(resolved),
        "avg_first_reply_ms": _avg(
            [t.first_response_at_ms - t.created_at_ms for t in replied if t.first_response_at_ms]
        ),
        "on_time_rate": round(len(on_time) / len(decided), 3) if decided else None,
        "avg_resolve_ms": _avg(
            [t.resolved_at_ms - t.created_at_ms for t in resolved if t.resolved_at_ms]
        ),
        "avg_rating": round(sum(ratings) / len(ratings), 2) if ratings else None,
        "ratings": len(ratings),
    }


async def ticket_report(
    db: AsyncSession, project: Project, now_ms: int, days: int = 7
) -> dict[str, Any]:
    """Numbers for the last `days` days and the same span before, plus what's open now."""
    span = days * svc.DAY_MS
    start, previous_start = now_ms - span, now_ms - 2 * span
    rows = list(
        (
            await db.scalars(
                select(Ticket).where(
                    Ticket.project_id == project.id,
                    or_(
                        Ticket.created_at_ms >= previous_start,
                        Ticket.resolved_at_ms >= previous_start,
                    ),
                )
            )
        ).all()
    )
    current = _period(rows, start, now_ms + 1, now_ms)
    previous = _period(rows, previous_start, start, now_ms)
    opened_now = [t for t in rows if start <= t.created_at_ms <= now_ms]
    by_category: dict[str, int] = {}
    by_channel: dict[str, int] = {}
    for t in opened_now:
        by_category[t.category] = by_category.get(t.category, 0) + 1
        by_channel[t.channel] = by_channel.get(t.channel, 0) + 1

    open_count = await db.scalar(
        select(func.count(Ticket.id)).where(
            Ticket.project_id == project.id, Ticket.status.in_(svc.ACTIVE)
        )
    )
    overdue_count = await db.scalar(
        select(func.count(Ticket.id)).where(
            Ticket.project_id == project.id,
            Ticket.status.in_(svc.ACTIVE),
            Ticket.first_response_at_ms.is_(None),
            Ticket.due_at_ms < now_ms,
        )
    )
    return {
        "days": days,
        **current,
        "previous": previous,
        "by_category": dict(sorted(by_category.items(), key=lambda kv: -kv[1])),
        "by_channel": by_channel,
        "open_now": int(open_count or 0),
        "overdue_now": int(overdue_count or 0),
    }
