"""Automations on website, WhatsApp, Telegram and email chats."""

import time
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.models.flow import Flow, FlowRun, FlowStart
from app.models.inbox_team import InboxTeam
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.notification import Notification
from app.models.project import Project
from app.models.setting import ErrorLog
from app.models.ticket import Ticket
from app.services.chatbot_rules import apply_chatbot_rules
from app.services.conversations import delete_conversation
from app.services.flow.chat import picked_option
from app.services.flow.steps import render

NOW = int(time.time() * 1000)
ADMIN = get_settings().ADMIN_USERNAME


def _graph(steps: list[dict[str, Any]], edges: list[tuple[str, str, str]], **trigger: Any) -> dict:
    return {
        "nodes": [{"id": "t", "type": "trigger", "data": trigger}, *steps],
        "edges": [
            {"id": f"{a}-{port}", "source": a, "sourceHandle": port, "target": b}
            for a, port, b in edges
        ],
    }


def _msg(node_id: str, text: str, **data: Any) -> dict[str, Any]:
    return {"id": node_id, "type": "message", "data": {"text": text, **data}}


async def _setup(
    db: AsyncSession,
    graph: dict[str, Any],
    *,
    trigger: str = "message_contains",
    keyword: str | None = "price",
    channel: str = "web",
    **project: Any,
) -> tuple[Project, Lead, Flow]:
    p = Project(name="Shop", **project)
    db.add(p)
    await db.flush()
    lead = Lead(
        project_id=p.id, subscriber_id=f"{channel}:1", channel=channel,
        first_name="Website visitor ab12", last_inbound_at=NOW,
    )
    flow = Flow(
        project_id=p.id, name="Prices", trigger_type=trigger, keyword=keyword,
        status="published", enabled=True, draft_graph=graph, published_graph=graph,
    )
    db.add_all([lead, flow])
    await db.commit()
    return p, lead, flow


async def _say(
    db: AsyncSession, p: Project, lead: Lead, text: str, at: int = NOW,
    trigger: str = "message_contains",
) -> bool:
    db.add(Message(project_id=p.id, subscriber_id=lead.subscriber_id, role="lead", text=text,
                   created_at_ms=at))
    lead.last_inbound_at = at
    await db.commit()
    out = await apply_chatbot_rules(db, p, lead, trigger=trigger, text=text, now_ms=at)
    return bool(out["skip_ai"])


async def _bot(db: AsyncSession) -> list[str]:
    rows = await db.scalars(select(Message).where(Message.role == "bot").order_by(Message.id))
    return [m.text or "" for m in rows.all()]


def test_placeholder_names_and_custom_values() -> None:
    lead = Lead(subscriber_id="web:1", first_name="Website visitor ab12", email="a@b.co")
    assert render("Hi {{first_name}}, {{ Order ID }} {{email}} {{nope}}", lead, {"order id": "7"}) == (
        "Hi there, 7 a@b.co {{nope}}"
    )


def test_picked_option() -> None:
    options = [{"id": "a", "title": "Pricing"}, {"id": "b", "title": "Talk to us"}]
    assert picked_option(options, "pricing") == "a"
    assert picked_option(options, " 2. ") == "b"
    assert picked_option(options, "3") is None
    assert picked_option(options, "what is the pricing?") is None


async def test_message_starts_once_and_silences_the_bot(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    p, lead, _ = await _setup(
        db_session, _graph([_msg("m", "Hi {{first_name}}!")], [("t", "next", "m")])
    )
    assert await _say(db_session, p, lead, "hello") is False
    assert await _say(db_session, p, lead, "What are your prices?", NOW + 1) is True
    assert await _bot(db_session) == ["Hi there!"]
    # Once per person by default: next time the bot answers as usual.
    assert await _say(db_session, p, lead, "price?", NOW + 2) is False
    assert len(await _bot(db_session)) == 1


async def test_repeat_lets_them_through_again_but_not_during_a_wait(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    wait = {"id": "w", "type": "delay", "data": {"seconds": 3600}}
    p, lead, _ = await _setup(
        db_session,
        _graph([_msg("m", "Hi"), wait, _msg("n", "Still there?")],
               [("t", "next", "m"), ("m", "next", "w"), ("w", "next", "n")], repeat=True),
    )
    assert await _say(db_session, p, lead, "price", NOW) is True
    assert await _say(db_session, p, lead, "price", NOW + 1) is False  # Wait still running
    run = (await db_session.scalars(select(FlowRun))).one()
    run.status = "done"
    await db_session.commit()
    assert await _say(db_session, p, lead, "price", NOW + 2) is True
    assert await _bot(db_session) == ["Hi", "Hi"]


async def test_channel_filter(db_session: AsyncSession, fake_redis: Any) -> None:
    p, lead, _ = await _setup(
        db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")], channels=["whatsapp"])
    )
    assert await _say(db_session, p, lead, "price") is False
    assert await _bot(db_session) == []


@pytest.mark.parametrize(
    ("channel", "picked", "runs"),
    [("web", [], True), ("whatsapp", [], True), ("instagram", [], True), ("email", [], False),
     ("telegram", [], False), ("email", ["email"], True), ("web", ["email"], False)],
)
async def test_email_runs_only_when_picked(
    db_session: AsyncSession, fake_redis: Any, monkeypatch: pytest.MonkeyPatch,
    channel: str, picked: list[str], runs: bool,
) -> None:
    started: list[int] = []

    async def _begin(db: Any, flow: Flow, *a: Any, **k: Any) -> bool:
        started.append(flow.id)
        return True

    monkeypatch.setattr("app.services.flow.chat.begin_flow", _begin)
    p, lead, _ = await _setup(
        db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")], channels=picked),
        channel=channel,
    )
    assert await _say(db_session, p, lead, "price") is runs
    assert bool(started) is runs


async def test_first_message_runs_one_automation_only(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    p, lead, _ = await _setup(
        db_session, _graph([_msg("m", "Welcome")], [("t", "next", "m")]),
        trigger="first_message", keyword=None,
    )
    second = _graph([_msg("m", "Prices")], [("t", "next", "m")])
    db_session.add(Flow(project_id=p.id, name="B", trigger_type="message_contains",
                        keyword="price", status="published", enabled=True,
                        draft_graph=second, published_graph=second))
    await db_session.commit()
    assert await _say(db_session, p, lead, "price", NOW, "first_message") is True
    assert await _say(db_session, p, lead, "price", NOW) is False
    assert await _bot(db_session) == ["Welcome"]


async def test_quick_replies_take_their_own_path(db_session: AsyncSession, fake_redis: Any) -> None:
    ask = _msg("q", "What do you need?", quickReplies=[
        {"id": "a", "title": "Pricing"}, {"id": "b", "title": "Support"}])
    p, lead, _ = await _setup(
        db_session,
        _graph([ask, _msg("x", "From $9"), _msg("y", "We will help")],
               [("t", "next", "q"), ("q", "a", "x"), ("q", "b", "y")]),
    )
    assert await _say(db_session, p, lead, "price") is True
    sent = (await db_session.scalars(select(Message).where(Message.role == "bot"))).one()
    assert sent.attachments == [
        {"type": "actions", "kind": "choices", "options": ["Pricing", "Support"], "links": []}
    ]
    assert await _say(db_session, p, lead, "something else", NOW + 1) is False
    assert await _say(db_session, p, lead, "Support", NOW + 2) is True
    assert (await _bot(db_session))[-1] == "We will help"
    assert "flow_wait" not in lead.metadata_json


async def test_whatsapp_gets_choices_as_text_and_old_joins_still_work(
    db_session: AsyncSession, fake_redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    texts: list[str] = []

    async def _send(_db: Any, project: Any, lead: Any, text: str, now_ms: int) -> str:
        texts.append(text)
        return f"mid{len(texts)}"

    monkeypatch.setattr("app.services.whatsapp.send_text", _send)
    ask = _msg("q", "Pick one", quickReplies=[{"id": "a", "title": "Yes"}, {"id": "b", "title": "No"}])
    p, lead, _ = await _setup(
        db_session,
        _graph([ask, _msg("x", "Done")], [("t", "next", "q"), ("q", "next", "x")]),
        channel="whatsapp",
    )
    await _say(db_session, p, lead, "price")
    assert texts == ["Pick one\n\nReply with a number:\n1. Yes\n2. No"]
    assert await _say(db_session, p, lead, "2", NOW + 1) is True
    assert texts[-1] == "Done"


async def test_quiet_while_a_teammate_chats(db_session: AsyncSession, fake_redis: Any) -> None:
    p, lead, _ = await _setup(db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")]))
    lead.bot_paused_at = NOW - 1000
    await db_session.commit()
    assert await _say(db_session, p, lead, "price") is False
    assert await _bot(db_session) == []


async def test_every_simple_step(db_session: AsyncSession, fake_redis: Any) -> None:
    team = InboxTeam(name="Sales", members=[ADMIN], created_at_ms=NOW)
    order = ["tag", "assign", "contact", "field", "ticket", "note", "notify", "untag", "hand"]
    p, lead, flow = await _setup(
        db_session, {}, trigger="message_contains",
        custom_fields=[{"id": "plan", "label": "Plan", "type": "text", "applies_to": "chat"}],
    )
    team.project_id = p.id
    db_session.add_all([team, LeadTag(project_id=p.id, subscriber_id=lead.subscriber_id, tag="old")])
    await db_session.flush()
    nodes = [
        {"id": "tag", "type": "action", "data": {"action": "add_tag", "value": "vip"}},
        {"id": "assign", "type": "assign", "data": {"assign_to": ADMIN, "team_id": team.id}},
        {"id": "contact", "type": "contact", "data": {"field": "email", "value": "not an email"}},
        {"id": "field", "type": "contact", "data": {"field": "field:plan", "value": "Gold"}},
        {"id": "ticket", "type": "ticket", "data": {"subject": "About: {{message}}",
                                                    "category": "payment"}},
        {"id": "note", "type": "note", "data": {"text": "On {{plan}}, {{ticket}}"}},
        {"id": "notify", "type": "notify", "data": {"to": "everyone", "text": "Look at this"}},
        {"id": "untag", "type": "action", "data": {"action": "remove_tag", "value": "old"}},
        {"id": "hand", "type": "handoff", "data": {}},
        _msg("bye", "A person will reply on {{ticket}}"),
    ]
    path = ["t", *order, "bye"]
    flow.published_graph = _graph(nodes, [(a, "next", b) for a, b in zip(path, path[1:], strict=False)])
    await db_session.commit()

    assert await _say(db_session, p, lead, "price please") is True
    tags = (await db_session.scalars(select(LeadTag.tag))).all()
    assert list(tags) == ["vip"]
    ticket = (await db_session.scalars(select(Ticket))).one()
    assert (ticket.subject, ticket.category, ticket.assignee, ticket.team_id) == (
        "About: price please", "payment", ADMIN, team.id)
    await db_session.refresh(lead)
    meta = lead.metadata_json
    assert meta["assigned_to"] == ADMIN and meta["team_id"] == team.id
    assert meta["fields"] == {"plan": "Gold"}
    assert meta["notes"][0]["text"] == f"On Gold, #TKT-{ticket.id}"
    assert lead.email is None  # a bad address is logged, never saved
    errors = (await db_session.scalars(select(ErrorLog))).all()
    assert [e.kind for e in errors] == ["flow_step"]
    assert lead.needs_human and (lead.bot_paused_at or 0) >= NOW
    titles = (await db_session.scalars(select(Notification.title))).all()
    assert "Look at this" in titles
    # The message after "Hand to human" in the same run still goes out.
    assert await _bot(db_session) == [f"A person will reply on #TKT-{ticket.id}"]


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        ({"tag": "VIP"}, "yes"),  # made before there were other checks
        ({"check": "tag", "tag": "other"}, "no"),
        ({"check": "channel", "channels": ["web"]}, "yes"),
        ({"check": "channel", "channels": ["email"]}, "no"),
        ({"check": "message", "words": "refund, price"}, "yes"),
        ({"check": "email"}, "no"),
        ({"check": "phone"}, "yes"),
        ({"check": "assigned"}, "no"),
        ({"check": "hours"}, "yes"),
        ({"check": "field", "field": "plan"}, "yes"),
        ({"check": "field", "field": "plan", "value": "gold"}, "yes"),
        ({"check": "field", "field": "plan", "value": "silver"}, "no"),
        ({"check": "field", "field": "gone"}, "no"),
        ({"check": "nonsense"}, "no"),
    ],
)
async def test_checks(
    db_session: AsyncSession, fake_redis: Any, data: dict[str, Any], expected: str
) -> None:
    p, lead, _ = await _setup(
        db_session,
        _graph([{"id": "c", "type": "condition", "data": data}, _msg("y", "yes"), _msg("n", "no")],
               [("t", "next", "c"), ("c", "yes", "y"), ("c", "no", "n")]),
        custom_fields=[{"id": "plan", "label": "Plan", "type": "text", "applies_to": "chat"}],
    )
    lead.metadata_json = {"phone": "+919876543210", "fields": {"plan": "Gold"}}
    db_session.add(LeadTag(project_id=p.id, subscriber_id=lead.subscriber_id, tag="vip"))
    await db_session.commit()
    await _say(db_session, p, lead, "price")
    assert await _bot(db_session) == [expected]


@pytest.mark.parametrize(("answers_first", "expected"), [(True, "Great"), (False, "Still there?")])
async def test_wait_then_check_if_they_replied(
    db_session: AsyncSession, fake_redis: Any, monkeypatch: pytest.MonkeyPatch,
    answers_first: bool, expected: str,
) -> None:
    from app.workers import tasks

    factory = async_sessionmaker(bind=db_session.bind, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(tasks, "AsyncSessionLocal", factory)
    p, lead, _ = await _setup(
        db_session,
        _graph([_msg("m", "Hi"), {"id": "w", "type": "delay", "data": {"seconds": 60}},
                {"id": "c", "type": "condition", "data": {"check": "replied"}},
                _msg("y", "Great"), _msg("n", "Still there?")],
               [("t", "next", "m"), ("m", "next", "w"), ("w", "next", "c"),
                ("c", "yes", "y"), ("c", "no", "n")]),
    )
    await _say(db_session, p, lead, "price")
    await tasks.run_due_flows({})
    assert await _bot(db_session) == ["Hi"]  # not due yet
    if answers_first:
        await _say(db_session, p, lead, "ok thanks", NOW + 60_000 * 60)
    run = (await db_session.scalars(select(FlowRun))).one()
    run.run_at_ms = int(time.time() * 1000) - 1
    await db_session.commit()
    await tasks.run_due_flows({})
    await tasks.run_due_flows({})  # never twice
    assert await _bot(db_session) == ["Hi", expected]


async def test_very_late_follow_ups_are_dropped(
    db_session: AsyncSession, fake_redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.workers import tasks

    factory = async_sessionmaker(bind=db_session.bind, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(tasks, "AsyncSessionLocal", factory)
    _, lead, flow = await _setup(db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")]))
    db_session.add(FlowRun(flow_id=flow.id, subscriber_id=lead.subscriber_id, next_node_id="m",
                           run_at_ms=NOW - 25 * 3600 * 1000, created_at_ms=NOW))
    await db_session.commit()
    await tasks.run_due_flows({})
    assert await _bot(db_session) == []


async def test_a_broken_automation_never_loses_the_message(
    db_session: AsyncSession, fake_redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def _boom(*_: Any, **__: Any) -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr("app.services.flow.steps.run_step", _boom)
    p, lead, _ = await _setup(
        db_session, _graph([{"id": "n", "type": "note", "data": {"text": "x"}}],
                           [("t", "next", "n")]))
    assert await _say(db_session, p, lead, "price") is False
    assert lead.subscriber_id == "web:1"  # still usable by the caller
    assert (await db_session.scalars(select(ErrorLog))).one().kind == "flow_step"


async def test_deleting_the_chat_forgets_the_automation(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    p, lead, _ = await _setup(db_session, _graph([_msg("m", "Hi")], [("t", "next", "m")]))
    await _say(db_session, p, lead, "price")
    await delete_conversation(db_session, p.id, lead.subscriber_id)
    assert (await db_session.scalars(select(FlowStart))).all() == []


async def test_simple_rule_tags_but_does_not_reply_twice(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    rule = {"id": "r1", "name": "R", "trigger": "message_contains", "keywords": "price",
            "auto_reply": "Rule reply", "internal_note": "From the rule"}
    p, lead, _ = await _setup(
        db_session, _graph([_msg("m", "Flow reply")], [("t", "next", "m")]),
        widget_settings={"chatbot_rules": [rule]},
    )
    assert await _say(db_session, p, lead, "price") is True
    assert await _bot(db_session) == ["Flow reply"]
    assert lead.metadata_json["notes"][0]["text"] == "From the rule"


async def test_options_endpoint(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    db_session.add(Lead(project_id=project.id, subscriber_id="web:1", channel="web"))
    await db_session.flush()
    db_session.add(LeadTag(project_id=project.id, subscriber_id="web:1", tag="vip"))
    await db_session.commit()
    res = await api_client.get("/api/flows/options", headers={"X-Project-Id": str(project.id)})
    assert res.status_code == 200
    data = res.json()
    assert data["tags"] == ["vip"]
    assert data["people"] == [{"username": ADMIN, "name": "Admin"}]
    assert "refund" in data["categories"]


async def test_new_automation_keeps_its_channel_tab(
    api_client: AsyncClient, project: Project
) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    for body in (
        {"name": "A", "trigger_type": "message_contains", "channels": ["email", "nope"]},
        {"name": "B", "trigger_type": "message_contains"},
        {"name": "C", "trigger_type": "comment"},
    ):
        assert (await api_client.post("/api/flows", json=body)).status_code == 201
    listed = {f["name"]: f["channels"] for f in (await api_client.get("/api/flows")).json()}
    assert listed == {
        "A": ["email"], "B": [], "C": ["instagram"],
    }


async def test_publishing_needs_a_channel(api_client: AsyncClient, project: Project) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    for channels, code in (([], 400), (["whatsapp"], 200)):
        body = {"name": "A", "trigger_type": "message_contains", "channels": channels}
        flow = (await api_client.post("/api/flows", json=body)).json()
        assert (await api_client.post(f"/api/flows/{flow['id']}/publish")).status_code == code
