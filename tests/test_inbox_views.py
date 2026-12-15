"""Inbox views: saved Inbox filters, personal or shared with the team."""

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.project import Project


async def _login(client: AsyncClient, username: str, password: str) -> None:
    await client.post("/api/auth/logout")
    resp = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200


async def _admin(client: AsyncClient) -> None:
    s = get_settings()
    await _login(client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)


async def test_views_are_personal_unless_shared(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = Project(name="Brand")
    other = Project(name="Other")
    db_session.add_all([project, other])
    await db_session.commit()
    api_client.headers["X-Project-Id"] = str(project.id)

    await _admin(api_client)
    for name in ("priya", "ravi"):
        made = await api_client.post("/api/team", json={
            "username": name, "display_name": name.title(), "password": "secret-password",
            "project_ids": [project.id],
        })
        assert made.status_code == 201

    await _login(api_client, "priya", "secret-password")
    mine = await api_client.post("/api/inbox/views", json={
        "name": "  Refunds waiting  ",
        "filters": {
            "status": "open", "channels": ["web", "email", "web"],
            "tags": [" refund ", "refund", ""], "assignee": "__me__", "waiting": "waiting",
        },
    })
    assert mine.status_code == 201
    v = mine.json()
    assert (v["name"], v["shared"], v["mine"], v["can_edit"]) == (
        "Refunds waiting", False, True, True
    )
    assert v["filters"] == {
        "status": "open", "channels": ["web", "email"], "tags": ["refund"],
        "assignee": "__me__", "waiting": "waiting", "needs_human": False, "fields": {}, "team": "",
    }
    team = (await api_client.post("/api/inbox/views", json={
        "name": "Bot handoffs", "shared": True, "filters": {"needs_human": True, "status": "any"},
    })).json()

    bad = await api_client.post("/api/inbox/views", json={
        "name": "x", "filters": {"status": "deleted"},
    })
    assert bad.status_code == 422

    # Ravi sees only the shared view, and can't change it.
    await _login(api_client, "ravi", "secret-password")
    seen = (await api_client.get("/api/inbox/views")).json()
    assert [(x["name"], x["mine"], x["can_edit"]) for x in seen] == [
        ("Bot handoffs", False, False)
    ]
    assert (await api_client.patch(
        f"/api/inbox/views/{team['id']}", json={"name": "Mine now"}
    )).status_code == 403
    assert (await api_client.delete(f"/api/inbox/views/{v['id']}")).status_code == 404

    # An admin can tidy up shared views, but never sees personal ones.
    await _admin(api_client)
    admin_seen = (await api_client.get("/api/inbox/views")).json()
    assert [(x["name"], x["can_edit"]) for x in admin_seen] == [("Bot handoffs", True)]
    renamed = await api_client.patch(
        f"/api/inbox/views/{team['id']}", json={"name": "Handed to team"}
    )
    assert renamed.json()["name"] == "Handed to team"

    # Views belong to one project.
    api_client.headers["X-Project-Id"] = str(other.id)
    assert (await api_client.get("/api/inbox/views")).json() == []

    # The creator can unshare and delete their own view.
    api_client.headers["X-Project-Id"] = str(project.id)
    await _login(api_client, "priya", "secret-password")
    edited = await api_client.patch(f"/api/inbox/views/{v['id']}", json={
        "shared": True, "filters": {"status": "closed"},
    })
    assert edited.json()["shared"] is True and edited.json()["filters"]["status"] == "closed"
    assert (await api_client.delete(f"/api/inbox/views/{v['id']}")).status_code == 204
    names = [x["name"] for x in (await api_client.get("/api/inbox/views")).json()]
    assert names == ["Handed to team"]


async def test_view_limit_and_login_required(
    api_client: AsyncClient, project: Project
) -> None:
    api_client.headers["X-Project-Id"] = str(project.id)
    assert (await api_client.get("/api/inbox/views")).status_code == 401
    await _admin(api_client)
    for i in range(30):
        made = await api_client.post("/api/inbox/views", json={"name": f"v{i}"})
        assert made.status_code == 201
    full = await api_client.post("/api/inbox/views", json={"name": "one more"})
    assert full.status_code == 400
