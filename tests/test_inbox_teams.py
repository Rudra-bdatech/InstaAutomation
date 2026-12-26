"""Teams: admins make groups of teammates; chats can be given to a team."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes import inbox
from app.core.config import get_settings
from app.models.lead import Lead
from app.models.project import Project
from app.models.ticket import Ticket
from app.services.tickets import (
    app_usernames,
    mark_app_closed,
    mark_app_open,
    online_usernames,
    set_away,
)


async def _login(client: AsyncClient, username: str, password: str) -> None:
    await client.post("/api/auth/logout")
    resp = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200


async def _admin(client: AsyncClient) -> None:
    s = get_settings()
    await _login(client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)


async def _setup(client: AsyncClient, db: AsyncSession) -> tuple[Project, Project]:
    project = Project(name="Brand")
    other = Project(name="Other")
    db.add_all([project, other])
    await db.commit()
    client.headers["X-Project-Id"] = str(project.id)
    await _admin(client)
    for name, pid in (("priya", project.id), ("ravi", project.id), ("omar", other.id)):
        made = await client.post("/api/team", json={
            "username": name, "display_name": name.title(), "password": "secret-password",
            "project_ids": [pid],
        })
        assert made.status_code == 201
    return project, other


async def test_admin_manages_teams(api_client: AsyncClient, db_session: AsyncSession) -> None:
    project, other = await _setup(api_client, db_session)

    made = await api_client.post("/api/inbox/teams", json={
        "name": "  Billing   team ", "members": ["priya", "priya", " ravi "],
    })
    assert made.status_code == 201
    billing = made.json()
    assert (billing["name"], billing["members"]) == ("Billing team", ["priya", "ravi"])

    dup = await api_client.post("/api/inbox/teams", json={"name": "billing TEAM"})
    assert dup.status_code == 400 and "already" in dup.json()["detail"]
    outsider = await api_client.post("/api/inbox/teams", json={"name": "X", "members": ["omar"]})
    assert outsider.status_code == 400  # omar is on another project
    blank = await api_client.post("/api/inbox/teams", json={"name": "  "})
    assert blank.status_code in (400, 422)

    renamed = await api_client.patch(f"/api/inbox/teams/{billing['id']}", json={
        "name": "Billing", "members": ["ravi"],
    })
    assert renamed.json()["members"] == ["ravi"]
    assert (renamed.json()["icon"], renamed.json()["color"]) == (None, None)

    # Icon and colour: set, kept when other fields change, cleared with null.
    styled = await api_client.patch(f"/api/inbox/teams/{billing['id']}", json={
        "icon": "credit-card", "color": "emerald",
    })
    assert (styled.json()["icon"], styled.json()["color"]) == ("credit-card", "emerald")
    kept = await api_client.patch(f"/api/inbox/teams/{billing['id']}", json={"name": "Billing"})
    assert (kept.json()["icon"], kept.json()["color"]) == ("credit-card", "emerald")
    for bad in ({"icon": "<b>x</b>"}, {"color": "#ff0000"}):
        refused = await api_client.patch(f"/api/inbox/teams/{billing['id']}", json=bad)
        assert refused.status_code == 422
    cleared = await api_client.patch(f"/api/inbox/teams/{billing['id']}", json={"icon": None})
    assert (cleared.json()["icon"], cleared.json()["color"]) == (None, "emerald")
    made2 = await api_client.post(
        "/api/inbox/teams", json={"name": "Delivery", "icon": "truck", "color": "amber"}
    )
    assert (made2.json()["icon"], made2.json()["color"]) == ("truck", "amber")
    assert (await api_client.delete(f"/api/inbox/teams/{made2.json()['id']}")).status_code == 204

    # Teams belong to one project.
    api_client.headers["X-Project-Id"] = str(other.id)
    assert (await api_client.get("/api/inbox/teams")).json() == []
    assert (await api_client.delete(f"/api/inbox/teams/{billing['id']}")).status_code == 404
    api_client.headers["X-Project-Id"] = str(project.id)

    # Teammates see teams (with "mine") but can't change them.
    await _login(api_client, "ravi", "secret-password")
    seen = (await api_client.get("/api/inbox/teams")).json()
    assert [(t["name"], t["mine"]) for t in seen] == [("Billing", True)]
    assert (await api_client.post("/api/inbox/teams", json={"name": "Mine"})).status_code == 403
    assert (
        await api_client.patch(f"/api/inbox/teams/{billing['id']}", json={"name": "Z"})
    ).status_code == 403

    await _admin(api_client)
    assert (await api_client.delete(f"/api/inbox/teams/{billing['id']}")).status_code == 204
    assert (await api_client.get("/api/inbox/teams")).json() == []


async def test_chat_can_be_given_to_a_team(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, other = await _setup(api_client, db_session)
    team = (await api_client.post("/api/inbox/teams", json={
        "name": "Delivery", "members": ["priya", "ravi"],
    })).json()
    elsewhere = await api_client.post(
        "/api/inbox/teams", json={"name": "Theirs"}, headers={"X-Project-Id": str(other.id)}
    )
    db_session.add(Lead(project_id=project.id, subscriber_id="web:1", channel="web",
                        first_name="Asha"))
    await db_session.commit()

    await _login(api_client, "priya", "secret-password")
    resp = await api_client.patch("/api/inbox/threads/web:1", json={"team_id": team["id"]})
    assert resp.status_code == 200 and resp.json()["team_id"] == team["id"]
    wrong = await api_client.patch(
        "/api/inbox/threads/web:1", json={"team_id": elsewhere.json()["id"]}
    )
    assert wrong.status_code == 400  # another project's team

    threads = (await api_client.get("/api/inbox/threads")).json()
    assert threads[0]["team_id"] == team["id"]
    detail = (await api_client.get("/api/inbox/threads/web:1")).json()
    assert detail["lead"]["team_id"] == team["id"]

    # Ravi (in the team) is told; Priya (who sent it) isn't.
    await _login(api_client, "ravi", "secret-password")
    items = (await api_client.get("/api/notifications")).json()["items"]
    assert any(i["title"] == "Priya sent a chat to Delivery" for i in items)
    await _login(api_client, "priya", "secret-password")
    items = (await api_client.get("/api/notifications")).json()["items"]
    assert not any("sent a chat to" in i["title"] for i in items)

    # Setting a stage doesn't touch the team; null clears it.
    await api_client.patch("/api/inbox/threads/web:1", json={"stage": "lead"})
    assert (await api_client.get("/api/inbox/threads")).json()[0]["team_id"] == team["id"]
    cleared = await api_client.patch("/api/inbox/threads/web:1", json={"team_id": None})
    assert cleared.json()["team_id"] is None

    # A deleted team no longer shows on its chats.
    await api_client.patch("/api/inbox/threads/web:1", json={"team_id": team["id"]})
    await _admin(api_client)
    await api_client.delete(f"/api/inbox/teams/{team['id']}")
    assert (await api_client.get("/api/inbox/threads")).json()[0]["team_id"] is None


async def test_views_can_filter_by_team(api_client: AsyncClient, db_session: AsyncSession) -> None:
    await _setup(api_client, db_session)
    for team in ("__mine__", "__none__", "12"):
        resp = await api_client.post("/api/inbox/views", json={
            "name": f"t{team}", "filters": {"team": team},
        })
        assert resp.status_code == 201 and resp.json()["filters"]["team"] == team
    bad = await api_client.post("/api/inbox/views", json={"name": "x", "filters": {"team": "abc"}})
    assert bad.status_code == 422


async def test_admin_adds_someone_from_another_project(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, other = await _setup(api_client, db_session)
    team = {u["username"]: u for u in (await api_client.get("/api/team")).json()}

    people = {p["username"]: p for p in (await api_client.get("/api/inbox/teams/people")).json()}
    assert people["priya"]["has_access"] and not people["omar"]["has_access"]
    assert people[get_settings().ADMIN_USERNAME]["has_access"]

    # Listed in grant_access but not picked for the team: nothing changes.
    made = await api_client.post("/api/inbox/teams", json={
        "name": "Billing", "members": ["priya"], "grant_access": ["omar"],
    })
    assert made.status_code == 201
    people = {p["username"]: p for p in (await api_client.get("/api/inbox/teams/people")).json()}
    assert not people["omar"]["has_access"]

    # Picked and granted: omar gets access to this project and joins the team.
    added = await api_client.patch(f"/api/inbox/teams/{made.json()['id']}", json={
        "members": ["priya", "omar"], "grant_access": ["omar"],
    })
    assert added.status_code == 200 and added.json()["members"] == ["priya", "omar"]
    omar = next(u for u in (await api_client.get("/api/team")).json() if u["username"] == "omar")
    assert sorted(omar["project_ids"]) == sorted([project.id, other.id])

    # A turned-off account can't be given access.
    await api_client.patch(f"/api/team/{team['ravi']['id']}", json={"is_active": False})
    off = await api_client.patch(f"/api/inbox/teams/{made.json()['id']}", json={
        "members": ["priya", "ravi"], "grant_access": ["ravi"],
    })
    assert off.status_code == 400 and "turned off" in off.json()["detail"]

    # Extra admins can open every project, so they can join without a grant.
    boss = await api_client.post("/api/team", json={
        "username": "boss", "display_name": "Boss", "password": "secret-password",
        "is_admin": True,
    })
    assert boss.status_code == 201
    with_boss = await api_client.patch(f"/api/inbox/teams/{made.json()['id']}", json={
        "members": ["priya", "omar", "boss"],
    })
    assert with_boss.status_code == 200

    # Only admins see the people list.
    await _login(api_client, "priya", "secret-password")
    assert (await api_client.get("/api/inbox/teams/people")).status_code == 403


async def test_team_page_shows_who_is_there_and_their_teams(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, other = await _setup(api_client, db_session)
    made = await api_client.post("/api/inbox/teams", json={
        "name": "Billing", "members": ["priya"], "color": "emerald",
    })
    assert made.status_code == 201
    for name in ("priya", "ravi", "omar"):
        await mark_app_open(f"{name}|tab1")
    await set_away("ravi", True)

    async def people() -> dict[str, dict]:
        rows = (await api_client.get("/api/inbox/team")).json()
        return {p["username"]: p for p in rows}

    team = await people()
    assert "omar" not in team  # Only this project's people.
    assert (team["priya"]["online"], team["priya"]["away"]) == (True, False)
    assert (team["ravi"]["online"], team["ravi"]["away"]) == (False, True)
    # Whoever is looking has the app open, and the others see that too.
    boss = get_settings().ADMIN_USERNAME
    assert team[boss]["online"] is True
    assert [(t["name"], t["color"]) for t in team["priya"]["teams"]] == [("Billing", "emerald")]
    assert team["ravi"]["teams"] == []

    # Agents have the same page.
    await _login(api_client, "priya", "secret-password")
    team = await people()
    assert (team["priya"]["online"], team[boss]["online"]) == (True, True)
    # Closing one of two tabs changes nothing; closing the last one does.
    await mark_app_open("ravi|tab2")
    await set_away("ravi", False)
    await mark_app_closed("ravi|tab1")
    assert (await people())["ravi"]["online"] is True
    await mark_app_closed("ravi|tab2")
    assert (await people())["ravi"]["online"] is False


async def test_any_open_page_is_online_for_the_team_only(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Reports open: the team sees "online". The website and auto-assign need the Inbox open."""
    project, _ = await _setup(api_client, db_session)
    seen: dict[str, tuple[set[str], set[str]]] = {}

    async def allowed(_session: str, _pid: int) -> None:
        return None

    async def relay(ws: SimpleNamespace, _channel: str, _forward: object) -> None:
        await asyncio.sleep(0.05)
        page = ws.query_params["presence"]
        seen[page] = (await app_usernames(), await online_usernames(project.id))

    monkeypatch.setattr(inbox, "_ws_access", allowed)
    monkeypatch.setattr(inbox, "relay_channel", relay)
    monkeypatch.setattr(
        inbox, "verify_session_token", lambda _s: {"sub": "priya", "role": "agent"}
    )
    for presence in ("0", "1"):
        await inbox.inbox_websocket(SimpleNamespace(  # type: ignore[arg-type]
            headers={}, cookies={inbox.SESSION_COOKIE_NAME: "x"}, accept=AsyncMock(),
            query_params={"project_id": str(project.id), "presence": presence},
        ))
    assert seen == {"0": ({"priya"}, set()), "1": ({"priya"}, {"priya"})}
    assert await app_usernames() == set() and await online_usernames(project.id) == set()


async def test_team_numbers_match_the_lists_they_open(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, _ = await _setup(api_client, db_session)

    def chat(sub: str, state: str, status: str = "active", owner: str = "priya") -> Lead:
        return Lead(
            project_id=project.id, subscriber_id=f"web:{sub}", channel="web", status=status,
            conversation_status=state, metadata_json={"assigned_to": owner},
        )

    def ticket(state: str, owner: str = "priya") -> Ticket:
        return Ticket(
            project_id=project.id, subscriber_id="web:a", subject=f"{state} {owner}",
            status=state, assignee=owner, source="agent", channel="web",
            created_at_ms=1, updated_at_ms=1, due_at_ms=1,
        )

    db_session.add_all([
        chat("a", "open"), chat("b", "snoozed"), chat("c", "closed"),
        chat("d", "open", status="blocked"), chat("e", "open", owner="ravi"),
        ticket("open"), ticket("pending"), ticket("resolved"), ticket("open", "ravi"),
    ])
    await db_session.commit()

    rows = (await api_client.get("/api/inbox/team")).json()
    priya = next(p for p in rows if p["username"] == "priya")
    # The Tickets page opens on Open; "Waiting on customer" is a list of its own.
    assert (priya["open_chats"], priya["open_tickets"]) == (2, 1)
    listed = (await api_client.get("/api/tickets?status=open&assignee=priya")).json()
    assert [t["subject"] for t in listed] == ["open priya"]
