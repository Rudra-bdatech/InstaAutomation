"""Manage tags: rename, merge and delete, and whatever uses them goes along."""

from typing import Any

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.flow import Flow
from app.models.inbox_view import InboxView
from app.models.lead import Lead, LeadTag
from app.models.project import Project
from app.models.saved_reply import SavedReply


def _graph(add: str, check: str) -> dict[str, Any]:
    return {
        "nodes": [
            {"id": "a", "type": "action", "data": {"action": "add_tag", "value": add}},
            {"id": "c", "type": "condition", "data": {"check": "tag", "tag": check}},
            {"id": "e", "type": "condition", "data": {"check": "email", "tag": ""}},
            {"id": "m", "type": "message", "data": {"text": add}},
        ],
        "edges": [{"id": "1", "source": "a", "target": "c"}],
    }


async def _setup(db: AsyncSession) -> tuple[int, int]:
    shop, other = Project(name="Shop"), Project(name="Other")
    shop.widget_settings = {
        "title": "Hi",
        "chatbot_rules": [{"id": "r", "name": "Money", "add_tag": "Refunds"}, {"id": "s"}],
    }
    db.add_all([shop, other])
    await db.flush()
    pid, oid = shop.id, other.id
    db.add_all([Lead(project_id=pid, subscriber_id=s, channel="web") for s in ("a", "b", "c")])
    db.add(Lead(project_id=oid, subscriber_id="a", channel="web"))
    await db.flush()
    for sub, tag in (("a", "Refunds"), ("a", "refund"), ("b", "Refunds"), ("c", "vip")):
        db.add(LeadTag(project_id=pid, subscriber_id=sub, tag=tag))
    db.add(LeadTag(project_id=oid, subscriber_id="a", tag="Refunds"))
    for project_id in (pid, oid):
        db.add(
            Flow(
                project_id=project_id, name="Money back", trigger_type="chat_message",
                draft_graph=_graph("Refunds", "REFUNDS"),
                published_graph=_graph("Refunds", "VIP"),
            )
        )
    db.add(SavedReply(project_id=pid, title="Sorry", text="x", add_tags=["refund", "Refunds"]))
    db.add(
        InboxView(
            project_id=pid, owner="priya", name="Secret", shared=False,
            filters={"status": "open", "tags": ["Refunds", "vip"]}, created_at_ms=1,
        )
    )
    await db.commit()
    return pid, oid


async def _tagged(db: AsyncSession, pid: int) -> set[tuple[str, str]]:
    rows = await db.execute(
        select(LeadTag.subscriber_id, LeadTag.tag).where(LeadTag.project_id == pid)
    )
    return {(s, t) for s, t in rows.all()}


async def _login(client: AsyncClient, pid: int) -> None:
    s = get_settings()
    client.headers["X-Project-Id"] = str(pid)
    await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )


async def test_tags_need_an_admin(api_client: AsyncClient, db_session: AsyncSession) -> None:
    pid, _ = await _setup(db_session)
    api_client.headers["X-Project-Id"] = str(pid)
    assert (await api_client.get("/api/tags")).status_code == 401
    for path, body in (("rename", {"tags": ["vip"], "to": "x"}), ("delete", {"tags": ["vip"]})):
        assert (await api_client.post(f"/api/tags/{path}", json=body)).status_code == 401
    assert ("c", "vip") in await _tagged(db_session, pid)


async def test_merge_goes_along_everywhere(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    pid, oid = await _setup(db_session)
    await _login(api_client, pid)

    listed = {t["tag"]: t for t in (await api_client.get("/api/tags")).json()}
    assert {t: listed[t]["count"] for t in listed} == {"Refunds": 2, "refund": 1, "vip": 1}
    assert listed["Refunds"]["used"] == [
        {"kind": "flow", "name": "Money back"},
        {"kind": "rule", "name": "Money"},
        {"kind": "reply", "name": "Sorry"},
        {"kind": "view", "name": ""},  # a teammate's own view keeps its name to itself
    ]
    assert {"kind": "flow", "name": "Money back"} in listed["vip"]["used"]

    done = await api_client.post(
        "/api/tags/rename", json={"tags": ["Refunds"], "to": " refund "}
    )
    assert done.json() == {"contacts": 2}
    db_session.expire_all()
    assert await _tagged(db_session, pid) == {("a", "refund"), ("b", "refund"), ("c", "vip")}

    flow = await db_session.scalar(select(Flow).where(Flow.project_id == pid))
    assert flow is not None
    # "REFUNDS" in a Check step meant the same tag; the message's words stay as written.
    expected = _graph("refund", "refund")
    expected["nodes"][3]["data"]["text"] = "Refunds"
    assert flow.draft_graph == expected
    expected["nodes"][1]["data"]["tag"] = "VIP"
    assert flow.published_graph == expected
    shop = await db_session.get(Project, pid)
    assert shop is not None and shop.widget_settings is not None
    assert shop.widget_settings["title"] == "Hi"
    assert shop.widget_settings["chatbot_rules"] == [
        {"id": "r", "name": "Money", "add_tag": "refund"}, {"id": "s"}
    ]
    reply = await db_session.scalar(select(SavedReply))
    view = await db_session.scalar(select(InboxView))
    assert reply is not None and reply.add_tags == ["refund"]
    assert view is not None and view.filters == {"status": "open", "tags": ["refund", "vip"]}

    # The other project has a tag of the same name: untouched.
    assert await _tagged(db_session, oid) == {("a", "Refunds")}
    theirs = await db_session.scalar(select(Flow).where(Flow.project_id == oid))
    assert theirs is not None and theirs.draft_graph == _graph("Refunds", "REFUNDS")


async def test_change_capitals_and_delete(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    pid, oid = await _setup(db_session)
    await _login(api_client, pid)
    await api_client.post("/api/tags/rename", json={"tags": ["vip"], "to": "VIP"})
    assert ("c", "VIP") in await _tagged(db_session, pid)
    blank = await api_client.post("/api/tags/rename", json={"tags": ["VIP"], "to": "  "})
    assert blank.status_code == 400
    same = await api_client.post("/api/tags/rename", json={"tags": ["VIP"], "to": "VIP"})
    assert same.json() == {"contacts": 0}

    gone = await api_client.post("/api/tags/delete", json={"tags": ["Refunds"]})
    assert gone.json() == {"contacts": 2}
    assert await _tagged(db_session, pid) == {("a", "refund"), ("c", "VIP")}
    assert await _tagged(db_session, oid) == {("a", "Refunds")}
