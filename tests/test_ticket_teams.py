"""Tickets can be given to a team: they start with the chat's team and follow it."""

from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.inbox_team import InboxTeam
from app.models.lead import Lead
from app.models.notification import Notification
from app.models.project import Project
from app.models.ticket import Ticket

PW = "secret-password"


async def _login(client: AsyncClient, username: str, password: str = PW) -> None:
    await client.post("/api/auth/logout")
    resp = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200


async def _admin(client: AsyncClient) -> None:
    s = get_settings()
    await _login(client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)


async def test_ticket_teams(api_client: AsyncClient, db_session: AsyncSession) -> None:
    project = Project(name="Brand")
    db_session.add(project)
    await db_session.commit()
    api_client.headers["X-Project-Id"] = str(project.id)
    await _admin(api_client)
    for name, scope in (("priya", "all"), ("tara", "teams")):
        made = await api_client.post("/api/team", json={
            "username": name, "display_name": name.title(), "password": PW,
            "project_ids": [project.id], "project_scopes": {str(project.id): scope},
        })
        assert made.status_code == 201
    billing = (await api_client.post("/api/inbox/teams", json={
        "name": "Billing", "members": ["priya", "tara"],
    })).json()
    # Udayan is in Billing but can't open this project: he must never get its bells.
    await api_client.post("/api/team", json={
        "username": "udayan", "display_name": "Udayan", "password": PW, "project_ids": [],
    })
    team_row = await db_session.get(InboxTeam, billing["id"])
    assert team_row is not None
    team_row.members = [*team_row.members, "udayan"]
    await db_session.commit()
    delivery = (await api_client.post("/api/inbox/teams", json={"name": "Delivery"})).json()
    db_session.add_all([
        Lead(project_id=project.id, subscriber_id="web:1", channel="web",
             metadata_json={"team_id": billing["id"]}),
        Lead(project_id=project.id, subscriber_id="web:2", channel="web"),
    ])
    await db_session.commit()

    # A ticket on a Billing chat starts in Billing, and Billing gets a bell.
    t1 = (await api_client.post(
        "/api/tickets", json={"subscriber_id": "web:1", "subject": "Refund"}
    )).json()
    assert t1["team_id"] == billing["id"]
    bells = (
        await db_session.scalars(select(Notification).where(Notification.kind == "ticket"))
    ).all()
    assert {n.username for n in bells} == {"priya", "tara"}
    assert bells[0].title == f"New ticket #{t1['number']} for Billing"

    # A ticket on a chat with no team has no team; moving the chat moves the ticket.
    t2 = (await api_client.post(
        "/api/tickets", json={"subscriber_id": "web:2", "subject": "Late"}
    )).json()
    assert t2["team_id"] is None
    await api_client.patch("/api/inbox/threads/web:2", json={"team_id": delivery["id"]})
    assert (await api_client.get(f"/api/tickets/{t2['id']}")).json()["team_id"] == delivery["id"]
    await api_client.post("/api/inbox/threads/bulk", json={
        "subscriber_ids": ["web:2"], "action": "team", "team_id": None,
    })
    assert (await api_client.get(f"/api/tickets/{t2['id']}")).json()["team_id"] is None

    # Set the team on the ticket itself; a bad team is refused.
    moved = await api_client.patch(f"/api/tickets/{t2['id']}", json={"team_id": billing["id"]})
    assert moved.status_code == 200 and moved.json()["team_id"] == billing["id"]
    assert (await api_client.patch(
        f"/api/tickets/{t2['id']}", json={"team_id": 99999}
    )).status_code == 400
    cleared = await api_client.patch(f"/api/tickets/{t2['id']}", json={"team_id": None})
    assert cleared.json()["team_id"] is None

    # Team filters.
    async def ids(query: str) -> set[int]:
        return {t["id"] for t in (await api_client.get(f"/api/tickets?{query}")).json()}

    assert await ids(f"team={billing['id']}") == {t1["id"]}
    assert await ids("team=none") == {t2["id"]}
    assert (await api_client.get("/api/tickets?team=abc")).status_code == 422

    # Team-only Tara sees the Billing ticket, even once its chat leaves Billing.
    await api_client.patch(f"/api/tickets/{t2['id']}", json={"team_id": billing["id"]})
    await _login(api_client, "tara")
    assert await ids("") == {t1["id"], t2["id"]}
    assert await ids("team=mine") == {t1["id"], t2["id"]}
    assert (await api_client.get(f"/api/tickets/{t2['id']}")).status_code == 200


async def test_ticket_counts_and_category(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.commit()
    api_client.headers["X-Project-Id"] = str(project.id)
    await _admin(api_client)
    me = get_settings().ADMIN_USERNAME
    billing = (await api_client.post("/api/inbox/teams", json={"name": "Billing"})).json()
    db_session.add_all([
        Lead(project_id=project.id, subscriber_id=f"web:{i}", channel="web",
             metadata_json={"team_id": billing["id"]} if i < 2 else {})
        for i in range(3)
    ])
    await db_session.commit()
    made = []
    for i in range(3):
        made.append((await api_client.post(
            "/api/tickets", json={"subscriber_id": f"web:{i}", "subject": f"Problem {i}"}
        )).json())
    await api_client.patch(f"/api/tickets/{made[0]['id']}", json={"category": "refund"})
    await api_client.patch(f"/api/tickets/{made[1]['id']}", json={"assignee": me})
    await api_client.patch(f"/api/tickets/{made[2]['id']}", json={"assignee": None})

    counts = (await api_client.get("/api/tickets/counts?status=active")).json()
    assert counts["all"] == 3
    assert counts["mine"] == 1
    assert counts["teams"] == {str(billing["id"]): 2}
    assert counts["none"] == 1
    # A ticket made by the admin is not auto-assigned (chats had no owner).
    assert counts["unassigned"] == 2

    refund = (await api_client.get("/api/tickets/counts?status=active&category=refund")).json()
    assert refund["all"] == 1 and refund["teams"] == {str(billing["id"]): 1}

    # Each status within the picked person or team, whatever status is picked now.
    assert counts["statuses"] == {"open": 3} and counts["overdue"] == 0
    await api_client.patch(f"/api/tickets/{made[1]['id']}", json={"status": "pending"})
    await db_session.execute(
        update(Ticket).where(Ticket.id == made[0]["id"]).values(due_at_ms=1)
    )
    await db_session.commit()

    async def count(query: str) -> tuple[dict[str, int], int]:
        got = (await api_client.get(f"/api/tickets/counts?{query}")).json()
        return got["statuses"], got["overdue"]

    assert await count("status=resolved") == ({"open": 2, "pending": 1}, 0)
    assert await count("status=active&mine=true") == ({"pending": 1}, 0)
    assert await count("status=active&unassigned=true") == ({"open": 2}, 1)
    assert await count(f"status=active&team={billing['id']}") == ({"open": 1, "pending": 1}, 1)
    assert await count("status=active&team=none") == ({"open": 1}, 0)
    assert await count("status=active&overdue=true") == ({"open": 1}, 1)

    async def ids(query: str) -> set[int]:
        return {t["id"] for t in (await api_client.get(f"/api/tickets?{query}")).json()}

    assert await ids(f"category=refund&team={billing['id']}") == {made[0]["id"]}
    # Older pages: newest first, then the ones before the last of those.
    newest = (await api_client.get("/api/tickets?limit=2")).json()
    assert [t["id"] for t in newest] == [made[2]["id"], made[1]["id"]]
    assert await ids(f"limit=2&before={newest[-1]['id']}") == {made[0]["id"]}
    assert await ids(f"before={made[0]['id']}") == set()
    assert (await api_client.get("/api/tickets?limit=5000")).status_code == 422
    assert await ids("unassigned=true") == {made[0]["id"], made[2]["id"]}
    assert (await api_client.get("/api/tickets?category=bogus")).status_code == 400


async def test_team_summary(api_client: AsyncClient, db_session: AsyncSession) -> None:
    project = Project(name="Desk")
    db_session.add(project)
    await db_session.commit()
    api_client.headers["X-Project-Id"] = str(project.id)
    await _admin(api_client)
    me = get_settings().ADMIN_USERNAME
    made = await api_client.post("/api/team", json={
        "username": "priya", "display_name": "Priya", "password": PW,
        "project_ids": [project.id],
    })
    assert made.status_code == 201
    billing = (await api_client.post("/api/inbox/teams", json={
        "name": "Billing", "members": [me, "priya"],
    })).json()
    db_session.add_all([
        Lead(project_id=project.id, subscriber_id=f"web:{i}", channel="web",
             metadata_json={"team_id": billing["id"]})
        for i in range(3)
    ])
    await db_session.commit()
    ids = []
    for i in range(3):
        ids.append((await api_client.post(
            "/api/tickets", json={"subscriber_id": f"web:{i}", "subject": f"Problem {i}"}
        )).json()["id"])
    await api_client.patch(f"/api/tickets/{ids[0]}", json={"assignee": "priya"})
    await api_client.patch(f"/api/tickets/{ids[1]}", json={"assignee": "priya"})
    await api_client.patch(f"/api/tickets/{ids[2]}", json={"status": "resolved"})

    summary = (await api_client.get(f"/api/tickets/teams/{billing['id']}/summary")).json()
    assert summary["name"] == "Billing"
    assert summary["open"] == 2 and summary["unassigned"] == 0
    people = {p["username"]: p for p in summary["members"]}
    assert people["priya"]["display_name"] == "Priya" and people["priya"]["open"] == 2
    assert people[me]["display_name"] == "Admin" and people[me]["open"] == 0
    assert people["priya"]["avatar_url"] is None

    # Profile pictures come along: a teammate's from their account, the admin's from settings.
    from app.models.setting import AppSetting
    from app.models.team import TeamUser

    priya = await db_session.scalar(select(TeamUser).where(TeamUser.username == "priya"))
    assert priya is not None
    priya.avatar_url = "https://example.com/priya.png"
    db_session.add(AppSetting(key=f"user_avatar:{me}", value="https://example.com/admin.png"))
    await db_session.commit()
    summary = (await api_client.get(f"/api/tickets/teams/{billing['id']}/summary")).json()
    photos = {p["username"]: p["avatar_url"] for p in summary["members"]}
    assert photos == {"priya": "https://example.com/priya.png", me: "https://example.com/admin.png"}
    assert all(p["has_access"] for p in people.values())
    assert (await api_client.get("/api/tickets/teams/99999/summary")).status_code == 404
