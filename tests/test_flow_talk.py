"""Automation steps that talk: "Ask a question" and "Answer from Knowledge"."""

import time
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.models.flow import FlowRun
from app.models.knowledge import BotMiss, BotReplyLog, KnowledgeItem
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.services.bot import embedder as embedder_mod
from app.services.bot import engine as bot_engine
from app.services.bot import knowledge
from app.services.bot.engine import BotReply
from app.services.bot.knowledge import Entry, Match
from app.services.flow.talk import read_answer
from app.workers import tasks
from tests.test_bot import WordHashEmbedder
from tests.test_chat_flows import NOW, _bot, _graph, _msg, _say, _setup

FIELDS = [
    {"id": "order", "label": "Order number", "type": "number", "applies_to": "chat"},
    {"id": "plan", "label": "Plan", "type": "select", "options": ["Free", "Pro"],
     "applies_to": "chat"},
]


def _ask(**data: Any) -> dict[str, Any]:
    return {"id": "q", "type": "ask", "data": {"text": "What is your email?", **data}}


def _kb(**data: Any) -> dict[str, Any]:
    return {"id": "k", "type": "answer", "data": data}


@pytest.fixture
def worker(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    factory = async_sessionmaker(bind=db_session.bind, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(tasks, "AsyncSessionLocal", factory)
    embedder_mod.set_embedder(WordHashEmbedder())
    knowledge.clear_cache()
    yield
    embedder_mod.set_embedder(None)
    knowledge.clear_cache()


async def _due(db: AsyncSession) -> None:
    """The worker's check, as if every timer were up."""
    for run in (await db.scalars(select(FlowRun).where(FlowRun.status == "scheduled"))).all():
        run.run_at_ms = int(time.time() * 1000) - 1
    await db.commit()
    await tasks.run_due_flows({})


def _found(score: float, kind: str = "answer") -> BotReply:
    entry = Entry(item_id=1, kind="qa", question="How much is it?", answer="It costs $9.")
    match = Match(entry, score)
    if kind == "answer":
        return BotReply("answer", entry.answer, score, "qa", [match], [match])
    return BotReply("handoff", "A person will help", score, "handoff", [match])


@pytest.mark.parametrize(
    ("save", "text", "value"),
    [
        ("email", "sure, it's Asha@Example.com.", "asha@example.com"),
        ("email", "why do you need it?", None),
        ("phone", "call me on +91 98765 43210", "+919876543210"),
        ("phone", "12345", None),
        ("first_name", "My name is Asha Rao.", "Asha Rao"),
        ("first_name", "what is this?", None),
        ("field:order", "order no 1234", "1234"),
        ("field:order", "I lost it", None),
        ("field:plan", "pro", "pro"),
        ("field:plan", "gold", None),
        ("field:gone", "anything", "anything"),
        ("", "anything", "anything"),
    ],
)
def test_read_answer(save: str, text: str, value: str | None) -> None:
    project = Project(name="P", custom_fields=FIELDS)
    if value is None:
        with pytest.raises(ValueError):
            read_answer(project, save, text)
    else:
        assert read_answer(project, save, text) == value


async def test_ask_saves_the_answer_and_goes_on(db_session: AsyncSession, fake_redis: Any) -> None:
    p, lead, _ = await _setup(
        db_session,
        _graph([_ask(save="email"), _msg("ok", "Saved {{email}} for: {{question}}")],
               [("t", "next", "q"), ("q", "next", "ok")]),
    )
    assert await _say(db_session, p, lead, "price please", NOW) is True
    assert await _say(db_session, p, lead, "later", NOW + 1) is True  # asked again
    assert lead.email is None
    assert await _say(db_session, p, lead, "ok a@b.co", NOW + 2) is True
    texts = await _bot(db_session)
    assert texts[0] == "What is your email?"
    assert "doesn't look like an email" in texts[1]
    assert texts[2] == "Saved a@b.co for: price please"
    assert lead.email == "a@b.co"
    assert "flow_wait" not in lead.metadata_json
    # The next message is a normal one again.
    assert await _say(db_session, p, lead, "thanks", NOW + 3) is False


async def test_ask_as_first_step_does_not_eat_the_first_message(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    p, lead, _ = await _setup(
        db_session, _graph([_ask(save="first_name", text="Your name?")], [("t", "next", "q")]),
        trigger="first_message", keyword=None,
    )
    assert await _say(db_session, p, lead, "hello", NOW, "first_message") is True
    await _say(db_session, p, lead, "hello", NOW)  # the same message, second check
    assert lead.first_name == "Website visitor ab12"
    assert await _say(db_session, p, lead, "Asha", NOW + 1) is True
    assert lead.first_name == "Asha"


async def test_ask_gives_up_after_three_wrong_answers(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    p, lead, _ = await _setup(
        db_session,
        _graph([_ask(save="email"), _msg("n", "No problem.")],
               [("t", "next", "q"), ("q", "no", "n")]),
    )
    await _say(db_session, p, lead, "price", NOW)
    for i in range(1, 4):
        assert await _say(db_session, p, lead, "no", NOW + i) is True
    assert (await _bot(db_session))[-1] == "No problem."
    run = (await db_session.scalars(select(FlowRun))).one()
    assert run.status == "cancelled"  # the "no reply" timer must not send it again


async def test_ask_times_out(db_session: AsyncSession, fake_redis: Any, worker: None) -> None:
    p, lead, _ = await _setup(
        db_session,
        _graph([_ask(save="email", timeout=600), _msg("n", "Still there?")],
               [("t", "next", "q"), ("q", "no", "n")]),
    )
    await _say(db_session, p, lead, "price", NOW)
    await _due(db_session)
    await db_session.refresh(lead)
    assert (await _bot(db_session))[-1] == "Still there?"
    assert "flow_wait" not in lead.metadata_json
    assert await _say(db_session, p, lead, "a@b.co", NOW + 5) is False  # too late: normal message


async def test_answered_question_never_times_out(
    db_session: AsyncSession, fake_redis: Any, worker: None
) -> None:
    p, lead, _ = await _setup(
        db_session,
        _graph([_ask(save="email"), _msg("y", "Thanks"), _msg("n", "Still there?")],
               [("t", "next", "q"), ("q", "next", "y"), ("q", "no", "n")]),
    )
    await _say(db_session, p, lead, "price", NOW)
    await _say(db_session, p, lead, "a@b.co", NOW + 1)
    await _due(db_session)
    assert await _bot(db_session) == ["What is your email?", "Thanks"]


async def test_ask_stops_when_a_teammate_takes_over(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    p, lead, _ = await _setup(
        db_session, _graph([_ask(save="email")], [("t", "next", "q")])
    )
    await _say(db_session, p, lead, "price", NOW)
    lead.bot_paused_at = NOW
    await db_session.commit()
    assert await _say(db_session, p, lead, "nope", NOW + 1) is False
    assert await _bot(db_session) == ["What is your email?"]


async def test_knowledge_answers_the_starting_question_without_gemini(
    db_session: AsyncSession, fake_redis: Any, worker: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[tuple[str, bool]] = []

    async def _answer(*a: Any, use_ai: bool = True, **k: Any) -> BotReply:
        asked.append((a[3], use_ai))
        return _found(0.95)

    monkeypatch.setattr(bot_engine, "answer", _answer)
    p, lead, _ = await _setup(
        db_session,
        _graph([_ask(save="email"), _kb(), _msg("e", "Anything else?")],
               [("t", "next", "q"), ("q", "next", "k"), ("k", "next", "e")]),
    )
    await _say(db_session, p, lead, "what is the price", NOW)
    assert await _say(db_session, p, lead, "a@b.co", NOW + 1) is True
    assert len(await _bot(db_session)) == 1  # the worker answers, not the web request
    await _due(db_session)
    assert (await _bot(db_session))[1:] == ["It costs $9.", "Anything else?"]
    assert asked == [("what is the price", False)]
    assert (await db_session.scalars(select(BotReplyLog))).one().source == "qa"


@pytest.mark.parametrize("use_ai", [True, False])
async def test_gemini_only_when_switched_on_and_nothing_saved_fits(
    db_session: AsyncSession, fake_redis: Any, worker: None, monkeypatch: pytest.MonkeyPatch,
    use_ai: bool,
) -> None:
    calls: list[bool] = []

    async def _answer(*a: Any, use_ai: bool = True, **k: Any) -> BotReply:
        calls.append(use_ai)
        return _found(0.7) if use_ai else _found(0.7, "handoff")

    monkeypatch.setattr(bot_engine, "answer", _answer)
    p, lead, _ = await _setup(
        db_session,
        _graph([_kb(use_ai=use_ai), _msg("n", "I'll ask the team")],
               [("t", "next", "k"), ("k", "no", "n")]),
    )
    await _say(db_session, p, lead, "price", NOW)
    await _due(db_session)
    assert calls == ([False, True] if use_ai else [False])
    assert await _bot(db_session) == (["It costs $9."] if use_ai else ["I'll ask the team"])
    misses = (await db_session.scalars(select(BotMiss.question))).all()
    assert list(misses) == ([] if use_ai else ["price"])


@pytest.mark.parametrize(
    ("pick", "expected"), [("1", "It costs $9."), ("Something else", "I'll ask the team")]
)
async def test_unsure_offers_the_closest_questions(
    db_session: AsyncSession, fake_redis: Any, worker: None, monkeypatch: pytest.MonkeyPatch,
    pick: str, expected: str,
) -> None:
    async def _answer(*a: Any, **k: Any) -> BotReply:
        return _found(0.87, "handoff")

    monkeypatch.setattr(bot_engine, "answer", _answer)
    p, lead, _ = await _setup(
        db_session, _graph([_kb(), _msg("n", "I'll ask the team")],
                           [("t", "next", "k"), ("k", "no", "n")]),
    )
    db_session.add(KnowledgeItem(id=1, project_id=p.id, kind="qa", question="How much is it?",
                                 answer="It costs $9.", updated_at_ms=NOW))
    await db_session.commit()
    await _say(db_session, p, lead, "price", NOW)
    await _due(db_session)
    sent = (await db_session.scalars(select(Message).where(Message.role == "bot"))).one()
    assert sent.attachments[0]["options"] == ["How much is it?", "Something else"]
    await db_session.refresh(lead)
    assert await _say(db_session, p, lead, pick, NOW + 1) is True
    assert (await _bot(db_session))[-1] == expected


async def test_not_found_with_nowhere_to_go_flags_a_person(
    db_session: AsyncSession, fake_redis: Any, worker: None
) -> None:
    p, lead, _ = await _setup(db_session, _graph([_kb()], [("t", "next", "k")]))
    assert await _say(db_session, p, lead, "price", NOW) is True
    await _due(db_session)
    await db_session.refresh(lead)
    assert lead.needs_human is True


async def test_use_ai_false_never_calls_gemini(
    db_session: AsyncSession, fake_redis: Any, worker: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def _boom(**_: Any) -> str:
        raise AssertionError("Gemini was called")

    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "test")
    monkeypatch.setattr(bot_engine, "generate_ai_reply", _boom)
    p = Project(name="Empty")
    db_session.add(p)
    await db_session.commit()
    assert await bot_engine.answer(db_session, p, [], "what is it?", use_ai=False) is None


async def test_ask_on_whatsapp(
    db_session: AsyncSession, fake_redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    texts: list[str] = []

    async def _send(_db: Any, project: Any, lead: Lead, text: str, now_ms: int) -> str:
        texts.append(text)
        return f"mid{len(texts)}"

    monkeypatch.setattr("app.services.whatsapp.send_text", _send)
    p, lead, _ = await _setup(
        db_session,
        _graph([_ask(save="field:plan", text="Which plan?"), _msg("e", "You chose {{Plan}}")],
               [("t", "next", "q"), ("q", "next", "e")]),
        channel="whatsapp", custom_fields=FIELDS,
    )
    await _say(db_session, p, lead, "price", NOW)
    await _say(db_session, p, lead, "gold", NOW + 1)
    await _say(db_session, p, lead, "PRO", NOW + 2)
    assert texts[0] == "Which plan?\n(Free, Pro)"
    assert texts[1].endswith("(Free, Pro)")
    assert texts[2] == "You chose Pro"
