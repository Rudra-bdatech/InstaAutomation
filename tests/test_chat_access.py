"""Team-only teammates see only their teams' chats (and chats/tickets given to them)."""

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.notification import Notification
from app.models.project import Project
from app.services.notifications import add_notifications

PW = "secret-password"


async def _login(client: AsyncClient, username: str, password: str = PW) -> None:
    await client.post("/api/auth/logout")
    resp = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200


async def _admin(client: AsyncClient) -> None:
    s = get_settings()
    await _login(client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)


async def _setup(client: AsyncClient, db: AsyncSession) -> tuple[Project, dict[str, int]]:
    project = Project(name="Brand")
    db.add(project)
    await db.commit()
    client.headers["X-Project-Id"] = str(project.id)
    await _admin(client)
    ids = {}
    for name, scope in (("tara", "teams"), ("ravi", "all")):
        made = await client.post("/api/team", json={
            "username": name, "display_name": name.title(), "password": PW,
            "project_ids": [project.id], "project_scopes": {str(project.id): scope},
        })
        assert made.status_code == 201
        assert made.json()["project_scopes"] == {str(project.id): scope}
        ids[name] = made.json()["id"]
    billing = (await client.post("/api/inbox/teams", json={
        "name": "Billing", "members": ["tara", "ravi"],
    })).json()
    delivery = (await client.post("/api/inbox/teams", json={
        "name": "Delivery", "members": ["ravi"],
    })).json()
    chats = {
        "web:billing": {"team_id": billing["id"]},
        "web:none": {},
        "web:mine": {"assigned_to": "tara"},
        "web:delivery": {"team_id": delivery["id"]},
    }
    for i, (sid, meta) in enumerate(chats.items()):
        db.add(Lead(project_id=project.id, subscriber_id=sid, channel="web",
                    first_name=sid, metadata_json=meta, last_inbound_at=1000 + i))
        db.add(Message(project_id=project.id, subscriber_id=sid, role="lead",
                       text=f"refund please {sid}", created_at_ms=1000 + i))
    await db.commit()
    return project, ids


async def _subs(client: AsyncClient) -> set[str]:
    return {t["subscriber_id"] for t in (await client.get("/api/inbox/threads")).json()}


async def test_team_only_teammate_sees_only_team_chats(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, ids = await _setup(api_client, db_session)
    everything = {"web:billing", "web:none", "web:mine", "web:delivery"}
    assert await _subs(api_client) == everything  # admin

    await _login(api_client, "ravi")
    assert await _subs(api_client) == everything  # all-chats teammate

    await _login(api_client, "tara")
    assert await _subs(api_client) == {"web:billing", "web:mine"}
    assert (await api_client.get("/api/inbox/threads/web:billing")).status_code == 200
    for hidden in ("web:none", "web:delivery"):
        assert (await api_client.get(f"/api/inbox/threads/{hidden}")).status_code == 404
        assert (await api_client.post(
            f"/api/inbox/threads/{hidden}/notes", json={"text": "hi"}
        )).status_code == 404
        assert (await api_client.post(
            f"/api/inbox/threads/{hidden}/fields", json={"values": {}}
        )).status_code == 404
        assert (await api_client.get(
            f"/api/exports/transcript/{hidden}.txt"
        )).status_code == 404
        assert (await api_client.post(
            "/api/tickets", json={"subscriber_id": hidden, "subject": "x"}
        )).status_code == 404

    found = {r["subscriber_id"] for r in (
        await api_client.get("/api/inbox/search", params={"q": "refund"})
    ).json()}
    assert found == {"web:billing", "web:mine"}

    bulk = await api_client.post("/api/inbox/threads/bulk", json={
        "subscriber_ids": ["web:billing", "web:none"], "action": "close",
    })
    assert bulk.status_code == 200
    await _admin(api_client)
    statuses = {
        t["subscriber_id"]: t["conversation_status"]
        for t in (await api_client.get("/api/inbox/threads")).json()
    }
    assert statuses["web:billing"] == "closed" and statuses["web:none"] != "closed"

    # A chat assigned to her shows up even without a team.
    await api_client.patch("/api/inbox/threads/web:none", json={"assigned_to": "tara"})
    await _login(api_client, "tara")
    assert "web:none" in await _subs(api_client)


async def test_team_only_tickets_and_bells(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, ids = await _setup(api_client, db_session)
    made = {}
    for sid in ("web:billing", "web:none", "web:delivery"):
        resp = await api_client.post("/api/tickets", json={"subscriber_id": sid, "subject": sid})
        assert resp.status_code == 201
        made[sid] = resp.json()["id"]
    # A ticket given to her is hers to see, even on a chat she can't open.
    await api_client.patch(f"/api/tickets/{made['web:delivery']}", json={"assignee": "tara"})

    await _login(api_client, "tara")
    seen = {t["id"] for t in (await api_client.get("/api/tickets")).json()}
    assert seen == {made["web:billing"], made["web:delivery"]}
    assert (await api_client.get(f"/api/tickets/{made['web:none']}")).status_code == 404
    assert (await api_client.get(f"/api/tickets/{made['web:billing']}")).status_code == 200
    assert (await api_client.get("/api/tickets/trending")).json() == []

    # Bells only reach people who can open the chat.
    await db_session.execute(Notification.__table__.delete())
    for sid in ("web:none", "web:billing"):
        await add_notifications(db_session, project.id, ["tara", "ravi"], "message", sid, "t", "b")
    await db_session.commit()
    rows = (await db_session.scalars(select(Notification))).all()
    assert sorted((n.username, n.subscriber_id) for n in rows) == [
        ("ravi", "web:billing"), ("ravi", "web:none"), ("tara", "web:billing"),
    ]


async def test_access_level_is_kept_and_changed(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, ids = await _setup(api_client, db_session)
    other = Project(name="Other")
    db_session.add(other)
    await db_session.commit()

    # Re-ticking projects keeps each one's level unless a new one is sent.
    kept = await api_client.patch(f"/api/team/{ids['tara']}", json={
        "project_ids": [project.id, other.id],
    })
    assert kept.json()["project_scopes"] == {str(project.id): "teams", str(other.id): "all"}
    changed = await api_client.patch(f"/api/team/{ids['tara']}", json={
        "project_scopes": {str(project.id): "all"},
    })
    assert changed.json()["project_scopes"][str(project.id)] == "all"
    await _login(api_client, "tara")
    assert len(await _subs(api_client)) == 4

    # Brought in from the Teams editor: only their teams' chats.
    await _admin(api_client)
    api_client.headers["X-Project-Id"] = str(other.id)
    team = (await api_client.post("/api/inbox/teams", json={"name": "Help"})).json()
    await api_client.patch(f"/api/inbox/teams/{team['id']}", json={
        "members": ["ravi"], "grant_access": ["ravi"],
    })
    people = {p["username"]: p for p in (await api_client.get("/api/inbox/teams/people")).json()}
    assert people["ravi"]["team_chats_only"] and not people["tara"]["team_chats_only"]
    ravi = next(u for u in (await api_client.get("/api/team")).json() if u["username"] == "ravi")
    assert ravi["project_scopes"] == {str(project.id): "all", str(other.id): "teams"}
