"""Reports split by team, and the report narrowed to one team."""

import time

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project

MIN = 60_000


async def test_reports_by_team(api_client: AsyncClient, db_session: AsyncSession) -> None:
    project = Project(name="Brand")
    db_session.add(project)
    await db_session.commit()
    api_client.headers["X-Project-Id"] = str(project.id)
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    billing = (await api_client.post("/api/inbox/teams", json={"name": "Billing"})).json()
    (await api_client.post("/api/inbox/teams", json={"name": "Delivery"})).json()

    now = int(time.time() * 1000)
    chats = [
        # (sub, team, first reply after N min, closed after N min, rating)
        ("web:b1", billing["id"], 2, 10, 5),
        ("web:b2", billing["id"], 6, None, None),
        ("web:n1", None, None, None, None),
    ]
    for sub, tid, reply_min, close_min, rating in chats:
        start = now - 60 * MIN
        meta: dict = {"team_id": tid} if tid else {}
        if rating:
            meta["conversation_rating"] = {"rating": rating, "rated_at_ms": now - MIN}
        db_session.add(Lead(
            project_id=project.id, subscriber_id=sub, channel="web", metadata_json=meta,
            conversation_status="closed" if close_min else "open",
            closed_at=start + close_min * MIN if close_min else None,
        ))
        db_session.add(Message(project_id=project.id, subscriber_id=sub, role="lead",
                               text="hi", created_at_ms=start))
        if reply_min:
            db_session.add(Message(project_id=project.id, subscriber_id=sub, role="agent",
                                   text="hello", author="admin",
                                   created_at_ms=start + reply_min * MIN))
    await db_session.commit()

    data = (await api_client.get("/api/reports?days=7")).json()
    rows = {r["name"]: r for r in data["teams"]}
    assert list(rows) == ["Billing", "Delivery", "No team"]
    b = rows["Billing"]
    assert (b["conversations"], b["open"], b["closed"], b["human_replies"]) == (2, 1, 1, 2)
    assert b["median_human_reply_ms"] == 4 * MIN  # median of 2 and 6 minutes
    assert b["median_close_ms"] == 10 * MIN
    assert (b["csat_average"], b["csat_count"]) == (5.0, 1)
    assert rows["Delivery"]["conversations"] == 0
    assert (rows["No team"]["conversations"], rows["No team"]["open"]) == (1, 1)

    # The whole report narrowed to one team (or to chats with no team).
    only = (await api_client.get(f"/api/reports?days=7&team={billing['id']}")).json()
    assert only["team_filter"] == str(billing["id"])
    assert only["summary"]["conversations"] == 2
    assert only["summary"]["human_replies"] == 2
    assert only["csat"]["count"] == 1
    none = (await api_client.get("/api/reports?days=7&team=none")).json()
    assert none["summary"]["conversations"] == 1 and none["csat"]["count"] == 0
    assert (await api_client.get("/api/reports?team=abc")).status_code == 422
