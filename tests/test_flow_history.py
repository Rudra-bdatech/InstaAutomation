"""Run history, and the editor's Test that sends and saves nothing."""

import time
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import Base
from app.models.flow import FlowLog
from app.models.project import Project
from app.services.conversations import delete_conversation
from app.services.flow import history
from app.services.flow.dryrun import DryRun
from tests.test_chat_flows import NOW, _graph, _msg, _say, _setup

FIELDS = [{"id": "order", "label": "Order", "type": "number", "applies_to": "chat"}]
ASK = {"id": "q", "type": "ask", "data": {"text": "Your email?", "save": "email"}}
CHOICES = [{"id": "a", "title": "Pricing"}, {"id": "b", "title": "Support"}]


async def _login(client: AsyncClient, project: Project) -> None:
    s = get_settings()
    await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    client.headers["X-Project-Id"] = str(project.id)


async def _steps(db: AsyncSession, flow: Any) -> list[tuple[str, str, str]]:
    page = await history.runs(db, flow)
    return [(s["kind"], s["status"], s["text"]) for s in page["runs"][0]["steps"]]


# --- history ---------------------------------------------------------------------------------


async def test_history_tells_the_whole_story(db_session: AsyncSession, fake_redis: Any) -> None:
    check = {"id": "c", "type": "condition", "data": {"check": "email"}}
    p, lead, flow = await _setup(
        db_session,
        _graph([ASK, check, _msg("m", "Thanks")],
               [("t", "next", "q"), ("q", "next", "c"), ("c", "yes", "m")]),
    )
    await _say(db_session, p, lead, "price", NOW)
    assert (await history.runs(db_session, flow))["runs"][0]["state"] == "waiting"
    await _say(db_session, p, lead, "no", NOW + 1)
    await _say(db_session, p, lead, "a@b.co", NOW + 2)
    assert await _steps(db_session, flow) == [
        ("trigger", "ok", "Started"),
        ("ask", "wait", "Asked: waiting for the answer"),
        ("ask", "wait", "The answer didn't fit: asked again"),
        ("ask", "ok", "They answered"),
        ("condition", "ok", "Yes"),
        ("message", "ok", "Sent"),
        ("end", "ok", "Finished"),
    ]
    assert (await history.runs(db_session, flow))["runs"][0]["state"] == "finished"
    assert (await history.runs(db_session, flow, problems=True))["runs"] == []


async def test_history_says_why_it_stopped(db_session: AsyncSession, fake_redis: Any) -> None:
    p, lead, flow = await _setup(
        db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")])
    )
    lead.bot_paused_at = int(time.time() * 1000)
    await db_session.commit()
    await _say(db_session, p, lead, "price", NOW)
    run = (await history.runs(db_session, flow, problems=True))["runs"][0]
    assert run["state"] == "stopped"
    assert run["steps"][-1]["text"] == "Stopped: a teammate is chatting with them"


async def test_history_shows_a_crash(
    db_session: AsyncSession, fake_redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def _boom(*a: Any, **k: Any) -> None:
        raise RuntimeError("secret detail")

    monkeypatch.setattr("app.services.flow.steps.run_step", _boom)
    note = {"id": "n", "type": "note", "data": {"text": "x"}}
    p, lead, flow = await _setup(
        db_session, _graph([_msg("m", "Hi"), note], [("t", "next", "m"), ("m", "next", "n")])
    )
    flow_id = flow.id
    await _say(db_session, p, lead, "price", NOW)
    logs = (await db_session.scalars(select(FlowLog).where(FlowLog.flow_id == flow_id))).all()
    assert logs[-1].status == "error"
    assert "secret" not in logs[-1].text


async def test_each_time_through_is_its_own_run(db_session: AsyncSession, fake_redis: Any) -> None:
    p, lead, flow = await _setup(
        db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")], repeat=True)
    )
    for i in range(3):
        await _say(db_session, p, lead, "price", NOW + i)
    page = await history.runs(db_session, flow)
    assert [r["started_at_ms"] for r in page["runs"]] == [NOW + 2, NOW + 1, NOW]


async def test_history_pages(
    db_session: AsyncSession, fake_redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(history, "RUNS_PER_PAGE", 2)
    p, lead, flow = await _setup(
        db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")], repeat=True)
    )
    for i in range(3):
        await _say(db_session, p, lead, "price", NOW + i)
    first = await history.runs(db_session, flow)
    second = await history.runs(db_session, flow, before=first["next"])
    assert [len(first["runs"]), len(second["runs"]), second["next"]] == [2, 1, None]
    assert second["runs"][0]["started_at_ms"] == NOW


async def test_history_is_forgotten(db_session: AsyncSession, fake_redis: Any) -> None:
    p, lead, flow = await _setup(
        db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")], repeat=True)
    )
    await _say(db_session, p, lead, "price", NOW)
    logs = (await db_session.scalars(select(FlowLog))).all()
    logs[0].created_at_ms = NOW - 31 * history.DAY_MS
    await db_session.commit()
    await history.prune(db_session)
    count = select(func.count()).select_from(FlowLog)
    assert await db_session.scalar(count) == len(logs) - 1
    await delete_conversation(db_session, p.id, lead.subscriber_id)
    await db_session.commit()
    assert await db_session.scalar(count) == 0


async def test_history_belongs_to_its_project(
    api_client: AsyncClient, db_session: AsyncSession, project: Project, fake_redis: Any
) -> None:
    p, lead, flow = await _setup(db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")]))
    await _say(db_session, p, lead, "price", NOW)
    await _login(api_client, project)
    assert (await api_client.get(f"/api/flows/{flow.id}/history")).status_code == 404
    api_client.headers["X-Project-Id"] = str(p.id)
    data = (await api_client.get(f"/api/flows/{flow.id}/history")).json()
    assert data["runs"][0]["channel"] == "web"


# --- the Test button -------------------------------------------------------------------------


async def _play(
    db: AsyncSession, graph: dict[str, Any], *said: str, trigger: str = "message_contains",
    channel: str = "web", found: dict[str, Any] | None = None, seed: int = 1,
) -> dict[str, Any]:
    async def _answer(question: str, use_ai: bool) -> dict[str, Any]:
        return found or {"outcome": "missing"}

    project = Project(id=1, name="P", custom_fields=FIELDS)
    run = DryRun(
        db, project, graph, trigger=trigger, keyword="price", channel=channel, seed=seed,
        answer=_answer,
    )
    return await run.play(
        [{"kind": "skip"} if s == ">>" else {"kind": "text", "text": s} for s in said]
    )


def _lines(result: dict[str, Any]) -> list[str]:
    return [e["text"] for e in result["events"] if e["who"] != "them"]


async def test_try_words_that_do_not_match(db_session: AsyncSession) -> None:
    out = await _play(db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")]), "hello")
    assert "wouldn't start it" in _lines(out)[0]
    assert out["waiting"]["kind"] == "start"


async def test_try_a_question_and_its_paths(db_session: AsyncSession) -> None:
    check = {"id": "c", "type": "condition", "data": {"check": "email"}}
    graph = _graph(
        [ASK, check, _msg("y", "Mail to {{email}} about {{question}}"), _msg("n", "Bye")],
        [("t", "next", "q"), ("q", "next", "c"), ("q", "no", "n"), ("c", "yes", "y")],
    )
    out = await _play(db_session, graph, "price?", "nope", "it is a@b.co")
    assert _lines(out) == [
        "The automation starts", "Your email?",
        "That doesn't look like an email address. Could you check it and send it again?",
        "Saves “a@b.co” on the contact", "Yes", "Mail to a@b.co about price?",
        "The automation is finished.",
    ]
    assert "Bye" in _lines(await _play(db_session, graph, "price?", ">>"))
    assert "Bye" in _lines(await _play(db_session, graph, "price?", "x", "y", "z"))


async def test_try_choices_wait_and_replied(db_session: AsyncSession) -> None:
    wait = {"id": "w", "type": "delay", "data": {"seconds": 3600}}
    check = {"id": "c", "type": "condition", "data": {"check": "replied"}}
    graph = _graph(
        [_msg("m", "Pick", quickReplies=CHOICES), wait, check, _msg("y", "Good"), _msg("n", "Hey")],
        [("t", "next", "m"), ("m", "a", "w"), ("w", "next", "c"), ("c", "yes", "y"),
         ("c", "no", "n")],
    )
    out = await _play(db_session, graph, "price", "what?")
    assert out["waiting"]["options"] == CHOICES
    out = await _play(db_session, graph, "price", "1")
    assert out["waiting"]["kind"] == "delay" and "Waits 1 hour" in _lines(out)
    assert "Good" in _lines(await _play(db_session, graph, "price", "1", ">>"))
    # Support has no path of its own: the automation just ends there.
    assert (await _play(db_session, graph, "price", "Support"))["waiting"]["kind"] == "end"


async def test_try_knowledge(db_session: AsyncSession) -> None:
    kb = {"id": "k", "type": "answer", "data": {}}
    graph = _graph([kb, _msg("n", "Asking the team")], [("t", "next", "k"), ("k", "no", "n")])
    found = {"outcome": "answered", "text": "It costs $9."}
    assert "It costs $9." in _lines(await _play(db_session, graph, "price", found=found))
    assert "Asking the team" in _lines(await _play(db_session, graph, "price"))


async def test_try_a_comment_allows_one_message(db_session: AsyncSession) -> None:
    graph = _graph([_msg("a", "One"), _msg("b", "Two")], [("t", "next", "a"), ("a", "next", "b")])
    out = await _play(db_session, graph, "price", trigger="comment", channel="instagram")
    assert "One" in _lines(out) and "Two" not in _lines(out)
    assert "only one message after a comment" in _lines(out)[-1]


async def test_try_a_circle_stops(db_session: AsyncSession) -> None:
    note = {"id": "n", "type": "note", "data": {"text": "x"}}
    out = await _play(db_session, _graph([note], [("t", "next", "n"), ("n", "next", "n")]), "price")
    assert out["waiting"]["kind"] == "end" and "circle" in _lines(out)[-1]


async def test_try_leaves_no_trace(
    api_client: AsyncClient, db_session: AsyncSession, project: Project, fake_redis: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _boom(*a: Any, **k: Any) -> None:
        raise AssertionError("something was sent")

    monkeypatch.setattr("app.services.bot.respond.deliver_bot_message", _boom)
    monkeypatch.setattr("app.services.flow.engine.send_dm", _boom)
    await _login(api_client, project)

    async def _rows() -> dict[str, int]:
        return {
            t.name: await db_session.scalar(select(func.count()).select_from(t)) or 0
            for t in Base.metadata.sorted_tables
        }

    before = await _rows()
    simple = [
        ASK,
        {"id": "1", "type": "action", "data": {"action": "add_tag", "value": "vip"}},
        {"id": "2", "type": "ticket", "data": {"subject": "{{question}}"}},
        {"id": "3", "type": "note", "data": {"text": "Hello"}},
        {"id": "4", "type": "notify", "data": {"to": "everyone"}},
        {"id": "5", "type": "contact", "data": {"field": "phone", "value": "+919876543210"}},
        {"id": "6", "type": "assign", "data": {"assign_to": "asha"}},
        {"id": "7", "type": "handoff", "data": {}},
    ]
    ids = ["t", *(str(s["id"]) for s in simple)]
    graph = _graph(simple, [(a, "next", b) for a, b in zip(ids, ids[1:], strict=False)])
    res = await api_client.post(
        "/api/flows/test",
        json={"graph": graph, "trigger_type": "message_contains", "keyword": "price",
              "inputs": [{"text": "price"}, {"text": "a@b.co"}]},
    )
    assert res.status_code == 200
    texts = [e["text"] for e in res.json()["events"]]
    assert "Opens a ticket: “price”" in texts and texts[-1] == "The automation is finished."
    assert await _rows() == before
