"""Ready-made automations: each one is complete, and its paths do what they say."""

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import Project
from app.services.flow.dryrun import DryRun
from app.services.flow.templates import BY_ID, TEMPLATES, Template, unfilled
from tests.test_chat_flows import NOW, _graph, _msg, _say, _setup
from tests.test_flow_history import _login

PORTS = {"condition": {"yes", "no"}, "ask": {"next", "no"}, "answer": {"next", "no"}}
CLOSED = {"hours_enabled": True, "days": []}


async def _play(
    db: AsyncSession, template_id: str, *said: str, found: dict[str, Any] | None = None,
    closed: bool = False,
) -> list[str]:
    template = BY_ID[template_id]

    async def _answer(question: str, use_ai: bool) -> dict[str, Any]:
        return found or {"outcome": "missing"}

    project = Project(id=1, name="P", ticket_settings=CLOSED if closed else None)
    run = DryRun(
        db, project, template.graph(["web"]), trigger=template.trigger, keyword=template.keyword,
        channel=template.channels[0], seed=1, answer=_answer,
    )
    out = await run.play(
        [{"kind": "skip"} if s == ">>" else {"kind": "text", "text": s} for s in said]
    )
    assert not [e for e in out["events"] if e["who"] == "problem"]
    return [e["text"] for e in out["events"] if e["who"] != "them"]


@pytest.mark.parametrize("template", TEMPLATES, ids=lambda t: t.id)
def test_every_card_is_joined(template: Template) -> None:
    graph = template.graph(["web", "telegram"])
    nodes = {n["id"]: n for n in graph["nodes"]}
    assert len(nodes) == len(graph["nodes"])
    assert len({e["id"] for e in graph["edges"]}) == len(graph["edges"])
    for edge in graph["edges"]:
        source = nodes[edge["source"]]
        choices = {q["id"] for q in source["data"].get("quickReplies") or []}
        assert edge["sourceHandle"] in (choices or PORTS.get(source["type"], {"next"}))
        assert edge["target"] in nodes
    assert {e["target"] for e in graph["edges"]} == set(nodes) - {"trigger"}
    spots = [(n["position"]["x"], n["position"]["y"]) for n in graph["nodes"]]
    assert len(set(spots)) == len(spots)
    assert nodes["trigger"]["data"]["channels"] in (["web"], [])


async def test_email_then_answer(db_session: AsyncSession) -> None:
    found = {"outcome": "answered", "text": "Yes, we do."}
    lines = await _play(db_session, "email-then-answer", "Do you ship?", "a@b.co", found=found)
    assert "Yes, we do." in lines
    lines = await _play(db_session, "email-then-answer", "Do you ship?", ">>")
    assert "Opens a ticket: “Do you ship?”" in lines and "#TEST-1" in lines[-2]


async def test_out_of_hours(db_session: AsyncSession) -> None:
    lines = await _play(db_session, "out-of-hours", "hello", "a@b.co", closed=True)
    assert "Adds the tag “out of hours”" in lines and "#TEST-1" in lines[-2]
    # During working hours it says nothing.
    assert "Removes the tag “out of hours”" in await _play(db_session, "out-of-hours", "hello")


async def test_the_other_templates(db_session: AsyncSession) -> None:
    menu = await _play(db_session, "welcome-menu", "hi", "2", "Do you ship?")
    assert "Hands the chat to a person. The bot stays quiet." in menu
    prices = await _play(db_session, "welcome-menu", "hi", "1")
    assert "Here are our prices: [your prices]" in prices
    assert "Hi again" in (await _play(db_session, "price-follow-up", "price?", ">>"))[-2]
    quiet = await _play(db_session, "price-follow-up", "price?", "thanks", ">>")
    assert not any("Hi again" in line for line in quiet)
    refund = await _play(db_session, "refund", "I want a refund", "1234")
    assert "Adds a team note: “Order: 1234”" in refund
    assert "Opens a ticket: “Refund: I want a refund”" in refund
    assert any("shortly" in line for line in await _play(db_session, "person", "human please"))
    away = await _play(db_session, "person", "human please", closed=True)
    assert any("away right now" in line for line in away)
    assert "#TEST-1" in (await _play(db_session, "ticket-received", "Broken"))[1]
    assert "Thanks for your comment! Here is the link:" in await _play(
        db_session, "comment-link", "link please"
    )


async def test_create_and_publish(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    await _login(api_client, project)
    listed = {t["id"]: t for t in (await api_client.get("/api/flows/templates")).json()}
    assert len(listed) == len(TEMPLATES)
    assert listed["out-of-hours"]["needs"] == ["hours", "knowledge"]

    async def _create(template: str, channels: list[str]) -> tuple[int, dict[str, Any]]:
        body = {"name": "X", "template": template, "channels": channels}
        flow_id = (await api_client.post("/api/flows", json=body)).json()["id"]
        return flow_id, (await api_client.get(f"/api/flows/{flow_id}")).json()

    flow_id, flow = await _create("price-follow-up", ["web"])
    assert (flow["trigger_type"], flow["status"]) == ("message_contains", "draft")
    refused = await api_client.post(f"/api/flows/{flow_id}/publish")
    assert refused.status_code == 400 and "[your prices]" in refused.json()["detail"]
    graph = flow["draft_graph"]
    graph["nodes"][1]["data"]["text"] = "It costs $9."
    await api_client.patch(f"/api/flows/{flow_id}", json={"draft_graph": graph})
    assert (await api_client.post(f"/api/flows/{flow_id}/publish")).status_code == 200

    refund_id, _ = await _create("refund", ["web"])
    assert (await api_client.post(f"/api/flows/{refund_id}/publish")).status_code == 200
    _, comment = await _create("comment-link", [])
    assert comment["public_replies"] and unfilled(comment["draft_graph"]) == "[your link]"
    missing = await api_client.post("/api/flows", json={"name": "X", "template": "nope"})
    assert missing.status_code == 404


async def test_any_message_comes_last(db_session: AsyncSession, fake_redis: Any) -> None:
    """An older "any message" automation must not keep the ones with words from running."""
    p, lead, catch_all = await _setup(
        db_session, _graph([_msg("m", "Any")], [("t", "next", "m")])
    )
    catch_all.keyword = "*"
    words = type(catch_all)(
        project_id=p.id, name="Words", trigger_type="message_contains", keyword="price",
        status="published", enabled=True, public_replies=[], draft_graph={},
        published_graph=_graph([_msg("m", "Words")], [("t", "next", "m")], channels=["web"]),
    )
    db_session.add(words)
    await db_session.commit()
    await _say(db_session, p, lead, "price", NOW)
    from app.services.flow.history import runs

    assert len((await runs(db_session, words))["runs"]) == 1
    assert (await runs(db_session, catch_all))["runs"] == []
