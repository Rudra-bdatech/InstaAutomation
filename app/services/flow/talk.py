"""The two automation steps that hold a conversation: "Ask a question" and "Answer from Knowledge".

Neither needs Gemini. Knowledge is matched with the local model, and only an answer the team
wrote is sent. Gemini's free limit is small, so a step uses it only when the team switches it on
and no saved answer fits."""

import re
import time
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any, Literal

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import publish_inbox_event
from app.models.flow import Flow, FlowRun, FlowSend
from app.models.knowledge import KnowledgeItem
from app.models.lead import Lead
from app.models.project import Project
from app.services import custom_fields as cf
from app.services.conversations import lock_lead
from app.services.flow import steps

if TYPE_CHECKING:
    from app.services.bot.engine import BotReply

ScheduleFn = Callable[[int, int], Awaitable[None]]

MAX_TRIES = 3  # wrong answers before the automation gives up
DEFAULT_TIMEOUT_S = 60 * 60
MAX_TIMEOUT_S = 7 * 24 * 60 * 60
# Unrelated questions score up to 0.82 with the default threshold of 0.80 (see bot/engine.py).
SUGGEST_MARGIN = 0.04
MAX_SUGGESTIONS = 3
CLOSE_TO_BEST = 0.02  # further behind the best match than this is just noise
NONE_OF_THESE = "Something else"

_EMAIL = re.compile(r"[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+")
_PHONE = re.compile(r"\+?\d[\d\s\-().]{8,}\d")
_NUMBER = re.compile(r"-?\d[\d,]*(?:\.\d+)?")
_NAME_INTRO = re.compile(
    r"^(?:my name is|my name's|i am|i'm|im|this is|it's|its)\s+", re.IGNORECASE
)

RETRY_TEXT = {
    "email": "That doesn't look like an email address. Could you check it and send it again?",
    "phone": "That doesn't look like a phone number. Could you check it and send it again?",
    "first_name": "Sorry, I didn't get that. What's your name?",
}


async def set_waiting(db: AsyncSession, lead: Lead, waiting: dict[str, Any] | None) -> None:
    """Remember what an automation is waiting for in this chat (None: nothing). The "no reply"
    timer of whatever it waited for before is stopped."""
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    before = meta.pop("flow_wait", None)
    if isinstance(before, dict) and before.get("run_id"):
        await cancel_run(db, int(before["run_id"]))
    if waiting is not None:
        meta["flow_wait"] = waiting
    lead.metadata_json = meta
    await db.commit()


async def cancel_run(db: AsyncSession, run_id: int) -> bool:
    """Stop a timer. False when it already went off."""
    done = await db.execute(
        update(FlowRun)
        .where(FlowRun.id == run_id, FlowRun.status == "scheduled")
        .values(status="cancelled")
    )
    return bool(done.rowcount)  # type: ignore[attr-defined]


async def say(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    text: str,
    sources: list[dict[str, Any]] | None = None,
) -> bool:
    from app.services.bot.respond import deliver_bot_message

    if lead.channel == "email":
        from app.services.email_inbox import bot_reply_allowed

        if not await bot_reply_allowed(project.id, lead.email or lead.subscriber_id):
            return False
    return await deliver_bot_message(
        db, project, lead, text, int(time.time() * 1000), sources=sources
    )


async def needs_person(db: AsyncSession, lead: Lead) -> None:
    lead.needs_human = True
    await db.commit()
    await publish_inbox_event(
        lead.project_id, lead.subscriber_id, "lead.updated", {"needs_human": True}
    )


# --- Ask a question ---------------------------------------------------------------------------


def _field(project: Project, save: str) -> dict[str, Any] | None:
    fields = cf.definitions(project.custom_fields, "chat")
    return next((f for f in fields if f"field:{f['id']}" == save), None)


def ask_text(project: Project, data: dict[str, Any]) -> str:
    """The question, with the choices of a dropdown field so people know what to write."""
    text = str(data.get("text") or "").strip()
    field = _field(project, str(data.get("save") or ""))
    if text and field and field.get("type") == "select":
        text += f"\n({', '.join(field.get('options') or [])})"
    return text


def read_answer(project: Project, save: str, text: str) -> str:
    """The part of their message to save. Raises ValueError when it isn't an answer."""
    from app.services.tickets import clean_email, clean_phone

    text = text.strip()
    if not text:
        raise ValueError("empty")
    if save == "email":
        found = _EMAIL.search(text)
        email = clean_email(found.group(0).rstrip(".")) if found else None
        if email is None:
            raise ValueError("not an email")
        return email
    if save == "phone":
        found = _PHONE.search(text)
        phone = clean_phone(found.group(0)) if found else None
        if phone is None:
            raise ValueError("not a phone number")
        return phone
    if save == "first_name":
        name = _NAME_INTRO.sub("", text).strip(" .!")
        if not name or "?" in name or len(name) > 60 or len(name.split()) > 5:
            raise ValueError("not a name")
        return name
    field = _field(project, save)
    if field is None:
        return text  # nothing to save, or the field was removed: any answer is fine
    if field.get("type") == "number":
        found = _NUMBER.search(text)
        text = found.group(0) if found else text
    cf.clean_value(field, text)  # raises FieldError, a ValueError
    return text


def retry_text(project: Project, data: dict[str, Any]) -> str:
    """What to say when the answer doesn't fit."""
    return str(data.get("retry") or "").strip() or RETRY_TEXT.get(
        str(data.get("save") or ""), "Sorry, that doesn't fit. " + ask_text(project, data)
    )


async def start_waiting(
    db: AsyncSession,
    lead: Lead,
    flow: Flow,
    node_id: str,
    data: dict[str, Any],
    no_answer_target: str | None,
    schedule: ScheduleFn | None,
) -> None:
    """The question is out: wait for the answer, and give up when it takes too long."""
    now_ms = int(time.time() * 1000)
    seconds = min(MAX_TIMEOUT_S, max(60, int(data.get("timeout") or DEFAULT_TIMEOUT_S)))
    waiting: dict[str, Any] = {
        "kind": "ask",
        "flow_id": flow.id,
        "node_id": node_id,
        "at_ms": now_ms,
        "until_ms": now_ms + seconds * 1000,
        "tries": 0,
    }
    run: FlowRun | None = None
    if no_answer_target:
        run = FlowRun(
            flow_id=flow.id,
            subscriber_id=lead.subscriber_id,
            next_node_id=no_answer_target,
            after_msg_id=0,
            run_at_ms=now_ms + seconds * 1000,
            status="scheduled",
            created_at_ms=now_ms,
        )
        db.add(run)
        await db.commit()
        waiting["run_id"] = run.id
    await set_waiting(db, lead, waiting)
    if run is not None and schedule is not None:
        await schedule(run.id, seconds)


async def take_answer(
    db: AsyncSession, project: Project, lead: Lead, flow: Flow, waiting: dict[str, Any], text: str
) -> Literal["next", "no", "again"]:
    """Save their answer. "again": it didn't fit, so they were asked once more."""
    nodes = (flow.published_graph or {}).get("nodes", [])
    node = next((n for n in nodes if str(n.get("id")) == waiting.get("node_id")), None) or {}
    data: dict[str, Any] = node.get("data") or {}
    save = str(data.get("save") or "")
    try:
        value = read_answer(project, save, text)
    except ValueError:  # includes FieldError
        tries = int(waiting.get("tries") or 0) + 1
        if tries < MAX_TRIES:
            await lock_lead(db, lead)
            lead.metadata_json = {
                **(lead.metadata_json or {}),
                "flow_wait": {**waiting, "tries": tries},
            }
            await db.commit()
            await say(db, project, lead, steps.render(retry_text(project, data), lead))
            return "again"
        await set_waiting(db, lead, None)
        return "no"
    await set_waiting(db, lead, None)
    if save in ("first_name", "email", "phone") or _field(project, save) is not None:
        await steps.save_contact(db, project, lead, save, value)
    return "next"


# --- Answer from Knowledge --------------------------------------------------------------------


async def find_answer(
    db: AsyncSession, project: Project, question: str, use_ai: bool, verified: bool = False
) -> "BotReply | None":
    """The saved answer that fits. Gemini only if switched on, and only when nothing saved fits."""
    from app.services.bot.engine import answer

    history = [{"role": "lead", "text": question}]  # only the question: fewer Gemini tokens
    reply = await answer(db, project, history, question, signed_in=verified, use_ai=False)
    if use_ai and (reply is None or reply.kind == "handoff"):
        reply = await answer(db, project, history, question, signed_in=verified) or reply
    return reply


def close_questions(project: Project, reply: "BotReply | None") -> list[dict[str, str]]:
    """Up to 3 saved questions close to theirs, and a way out. Empty when none is close."""
    options: list[dict[str, str]] = []
    matches = [m for m in reply.matches if m.entry.kind == "qa"] if reply is not None else []
    best = max((m.score for m in matches), default=0.0)
    for m in matches:
        title = (m.entry.question or "").strip()[:80]
        if (
            title
            and m.score >= project.bot_threshold + SUGGEST_MARGIN
            and m.score >= best - CLOSE_TO_BEST
            and all(o["id"] != f"qa:{m.entry.item_id}" for o in options)
            and len(options) < MAX_SUGGESTIONS
        ):
            options.append({"id": f"qa:{m.entry.item_id}", "title": title})
    return [*options, {"id": "none", "title": NONE_OF_THESE}] if options else []


def suggest_text(options: list[dict[str, str]]) -> str:
    return "Did you mean this?" if len(options) == 2 else "Did you mean one of these?"


async def answer_from_knowledge(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    flow: Flow,
    node_id: str,
    data: dict[str, Any],
) -> Literal["answered", "suggested", "missing", "failed"]:
    """Answer with a saved answer; else Gemini if switched on; else offer the closest questions."""
    from app.services.bot.citations import cite
    from app.services.bot.misses import new_miss
    from app.services.bot.respond import _reply_log

    said = await steps.variables(db, project, lead, flow)
    question = said["message"] if data.get("about") == "last" else said["question"]
    if not question.strip():
        return "missing"
    verified = lead.channel == "web" and bool(lead.identity_verified)
    reply = await find_answer(db, project, question, bool(data.get("use_ai")), verified)
    now_ms = int(time.time() * 1000)
    if reply is not None and reply.kind == "answer":
        text, sources = await cite(db, reply)
        sent = await say(db, project, lead, text, sources)
        if sent:
            db.add(_reply_log(project, lead, reply, now_ms))
        _log_send(db, flow, node_id, lead, sent, now_ms)
        await db.commit()
        return "answered" if sent else "failed"

    options = close_questions(project, reply)
    if options:
        await set_waiting(
            db,
            lead,
            {
                "kind": "suggest",
                "flow_id": flow.id,
                "node_id": node_id,
                "options": options,
                "question": question[:2000],
                "at_ms": now_ms,
            },
        )
        text, sources = with_choices(suggest_text(options), options, lead.channel)
        sent = await say(db, project, lead, text, sources)
        _log_send(db, flow, node_id, lead, sent, now_ms)
        await db.commit()
        if not sent:
            await set_waiting(db, lead, None)
        return "suggested" if sent else "failed"

    if reply is None or reply.kind == "handoff":
        score = reply.score if reply else 0.0
        db.add(await new_miss(db, project.id, question, score, lead.channel, now_ms))
        await db.commit()  # it shows under unanswered questions in Knowledge
    return "missing"


async def send_suggestion(
    db: AsyncSession, project: Project, lead: Lead, flow: Flow, waiting: dict[str, Any], picked: str
) -> Literal["answered", "missing", "failed"]:
    """They tapped one of the suggested questions: send its saved answer."""
    from app.services.bot.misses import new_miss

    now_ms = int(time.time() * 1000)
    item = None
    if picked.startswith("qa:"):
        item = await db.scalar(
            select(KnowledgeItem).where(
                KnowledgeItem.id == int(picked[3:]),
                KnowledgeItem.project_id == project.id,
                KnowledgeItem.audience != "team",
            )
        )
    if item is None or not item.answer:
        asked = str(waiting.get("question") or "")
        if asked:
            db.add(await new_miss(db, project.id, asked, 0.0, lead.channel, now_ms))
            await db.commit()
        return "missing"
    sent = await say(db, project, lead, item.answer)
    _log_send(db, flow, str(waiting.get("node_id")), lead, sent, now_ms)
    await db.commit()
    return "answered" if sent else "failed"


def _log_send(
    db: AsyncSession, flow: Flow, node_id: str, lead: Lead, sent: bool, now_ms: int
) -> None:
    db.add(
        FlowSend(
            flow_id=flow.id,
            node_id=node_id,
            subscriber_id=lead.subscriber_id,
            status="sent" if sent else "failed",
            created_at_ms=now_ms,
        )
    )


def with_choices(
    text: str, options: list[dict[str, str]], channel: str
) -> tuple[str, list[dict[str, Any]]]:
    """Real buttons on the website; a numbered list everywhere else."""
    titles = [o["title"] for o in options]
    if channel == "web":
        return text, [{"type": "actions", "kind": "choices", "options": titles, "links": []}]
    numbered = "\n".join(f"{n}. {t}" for n, t in enumerate(titles, 1))
    return f"{text}\n\nReply with a number:\n{numbered}".strip(), []
