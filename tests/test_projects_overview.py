"""The Projects page overview: each project's numbers at a glance."""

import time

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.knowledge import BotReplyLog
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project


async def test_overview_counts_per_project(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    now = int(time.time() * 1000)
    old = now - 10 * 24 * 60 * 60 * 1000  # outside the 7-day window
    shop = Project(
        name="Shop",
        widget_origins=["https://shop.example.com"],
        widget_settings={"color": "#ff0066", "avatar_url": "https://cdn.example.com/a.png"},
    )
    quiet = Project(name="Quiet")
    db_session.add_all([shop, quiet])
    await db_session.flush()

    db_session.add_all(
        [
            Lead(project_id=shop.id, subscriber_id="web:1", channel="web", needs_human=True),
            Lead(project_id=shop.id, subscriber_id="web:2", channel="web"),
            Lead(
                project_id=shop.id,
                subscriber_id="web:3",
                channel="web",
                needs_human=True,
                conversation_status="closed",  # closed: doesn't need a reply
            ),
            Lead(project_id=quiet.id, subscriber_id="ig1", channel="instagram"),
        ]
    )
    await db_session.flush()
    db_session.add_all(
        [
            Message(
                project_id=shop.id,
                subscriber_id="web:1",
                role="lead",
                text="hi",
                created_at_ms=now - 1000,
            ),
            Message(
                project_id=shop.id,
                subscriber_id="web:1",
                role="bot",
                text="hello",
                created_at_ms=now,
            ),
            Message(
                project_id=quiet.id, subscriber_id="ig1", role="lead", text="old", created_at_ms=old
            ),
        ]
    )
    for kind in ("answer", "answer", "answer", "handoff"):
        db_session.add(
            BotReplyLog(
                project_id=shop.id, kind=kind, source="qa", channel="web", created_at_ms=now
            )
        )
    db_session.add(
        BotReplyLog(
            project_id=shop.id, kind="handoff", source="handoff", channel="web", created_at_ms=old
        )
    )
    await db_session.commit()

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    rows = {r["name"]: r for r in (await api_client.get("/api/projects/overview")).json()}

    assert rows["Shop"]["contacts"] == 3
    assert rows["Shop"]["needs_reply"] == 1
    assert rows["Shop"]["answer_rate"] == 75  # 3 of 4 this week; the old handoff doesn't count
    assert rows["Shop"]["last_activity_ms"] == now
    assert rows["Shop"]["website_live"] is True and rows["Shop"]["website_set_up"] is True
    assert (rows["Shop"]["color"], rows["Shop"]["avatar_url"]) == (
        "#ff0066",
        "https://cdn.example.com/a.png",
    )

    assert rows["Quiet"]["contacts"] == 1
    assert rows["Quiet"]["needs_reply"] == 0
    assert rows["Quiet"]["answer_rate"] is None
    assert rows["Quiet"]["website_live"] is False and rows["Quiet"]["website_set_up"] is False


async def test_reject_whitespace_only_project_name(
    api_client: AsyncClient, project: Project
) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )

    assert (await api_client.post("/api/projects", json={"name": "   "})).status_code == 422
    assert (await api_client.post("/api/projects", json={"name": "\t\n"})).status_code == 422
    assert (
        await api_client.patch(f"/api/projects/{project.id}", json={"name": "   "})
    ).status_code == 422

    created = await api_client.post("/api/projects", json={"name": "  Trimmed Brand  "})
    assert created.status_code == 201
    assert created.json()["name"] == "Trimmed Brand"


async def test_patch_project_merges_widget_settings(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    p = Project(
        name="MergeCo",
        widget_settings={"color": "#112233", "banners_enabled": True, "greeting": "Old"},
    )
    db_session.add(p)
    await db_session.commit()
    await db_session.refresh(p)

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )

    resp = await api_client.patch(
        f"/api/projects/{p.id}",
        json={"widget_settings": {"greeting": "New", "help_tab": 1}},
    )
    assert resp.status_code == 200
    ws = resp.json()["widget_settings"]
    assert ws["color"] == "#112233"
    assert ws["banners_enabled"] is True
    assert ws["greeting"] == "New"
    assert ws["help_tab"] is True
