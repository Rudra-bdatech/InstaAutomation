"""Bells and phone pop-ups reach only people who can open that project and that chat."""

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.lead import Lead
from app.models.project import Project
from app.models.push import PushSubscription
from app.services.notifications import add_notifications, project_usernames
from app.services.push import project_recipients
from tests.test_chat_access import PW, _admin, _login, _setup

ALL = ["admin", "boss", "maya", "nina", "off", "ravi", "tara"]


async def _people(client: AsyncClient, db: AsyncSession) -> tuple[Project, Project, dict[str, int]]:
    """tara: teams only, ravi: agent, maya: manager, boss: extra admin, off: account turned off,
    nina: only on the other project."""
    project, ids = await _setup(client, db)
    other = Project(name="Other")
    db.add(other)
    await db.commit()
    db.add(Lead(project_id=other.id, subscriber_id="web:other", channel="web", first_name="Olga"))
    await db.commit()
    for name, extra in (
        ("maya", {"project_ids": [project.id], "project_scopes": {str(project.id): "manager"}}),
        ("boss", {"is_admin": True}),
        ("off", {"project_ids": [project.id]}),
        ("nina", {"project_ids": [other.id]}),
    ):
        made = await client.post(
            "/api/team", json={"username": name, "display_name": name, "password": PW, **extra}
        )
        assert made.status_code == 201
        ids[name] = made.json()["id"]
    await client.patch(f"/api/team/{ids['off']}", json={"is_active": False})
    for name in ALL:
        db.add(PushSubscription(
            username=name, endpoint=f"https://fcm.googleapis.com/{name}", p256dh="k" * 12,
            auth="a" * 8, role="agent",
        ))
    await db.commit()
    return project, other, ids


async def _ring(db: AsyncSession, project: Project, sid: str, kind: str = "message") -> None:
    await add_notifications(db, project.id, ALL, kind, sid, "New message", sid)
    await db.commit()


async def _bell(client: AsyncClient) -> tuple[set[str], int, int]:
    data = (await client.get("/api/notifications")).json()
    return {i["subscriber_id"] for i in data["items"]}, data["unread"], data["unread_messages"]


async def test_each_project_reaches_only_its_own_people(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, other, _ = await _people(api_client, db_session)
    here = ["admin", "boss", "maya", "ravi", "tara"]
    there = ["admin", "boss", "nina"]
    for p, expected in ((project, here), (other, there)):
        assert sorted(await project_usernames(db_session, p.id)) == expected
        subs = await project_recipients(db_session, p.id)
        assert sorted(s.username for s in subs) == expected  # phones too, extra admins included

    await _ring(db_session, project, "web:none")
    await _ring(db_session, other, "web:other")
    for name, seen in (
        ("tara", set()), ("ravi", {"web:none"}), ("maya", {"web:none"}),
        ("nina", {"web:other"}), ("boss", {"web:none", "web:other"}),
    ):
        await _login(api_client, name)
        assert await _bell(api_client) == (seen, len(seen), len(seen)), name


async def test_leaving_or_being_limited_hides_old_entries(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, other, ids = await _people(api_client, db_session)
    for sid in ("web:none", "web:billing"):
        await _ring(db_session, project, sid)
    await _login(api_client, "ravi")
    assert (await _bell(api_client))[1] == 2

    # Limited to their teams' chats: previews of other chats go, their own team's stay.
    await _admin(api_client)
    await api_client.patch(f"/api/team/{ids['ravi']}", json={
        "project_ids": [project.id], "project_scopes": {str(project.id): "teams"},
    })
    await _login(api_client, "ravi")
    assert await _bell(api_client) == ({"web:billing"}, 1, 1)

    # Moved to another project: nothing of the first one is left.
    await _admin(api_client)
    await api_client.patch(f"/api/team/{ids['ravi']}", json={"project_ids": [other.id]})
    await _login(api_client, "ravi")
    assert await _bell(api_client) == (set(), 0, 0)


async def test_ticket_given_to_a_team_only_teammate_rings(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _setup(api_client, db_session)
    made = await api_client.post(
        "/api/tickets", json={"subscriber_id": "web:none", "subject": "Broken"}
    )
    await api_client.patch(f"/api/tickets/{made.json()['id']}", json={"assignee": "tara"})
    await _login(api_client, "tara")
    items = (await api_client.get("/api/notifications")).json()["items"]
    assert [(i["kind"], i["body"]) for i in items] == [("ticket", "Broken")]


async def test_bell_can_show_one_project(api_client: AsyncClient, db_session: AsyncSession) -> None:
    project, other, _ = await _people(api_client, db_session)
    await _ring(db_session, project, "web:none")
    await _ring(db_session, project, "web:mine")
    await _ring(db_session, other, "web:other")
    await _login(api_client, "boss")

    async def bell(query: str = "") -> tuple[int, int, int]:
        data = (await api_client.get(f"/api/notifications{query}")).json()
        return len(data["items"]), data["unread"], data["unread_messages"]

    # Every project in the bell, but the dot on Inbox only counts the selected one.
    assert await bell(f"?current={other.id}") == (3, 3, 1)
    assert await bell(f"?project_id={project.id}&current={project.id}") == (2, 2, 2)

    # Mark read and Clear only touch what the bell shows.
    await api_client.post(f"/api/notifications/read-all?project_id={project.id}")
    assert await bell() == (3, 1, 1)
    await api_client.delete(f"/api/notifications?project_id={project.id}")
    assert await bell() == (1, 1, 1)

    # Asking for a project that isn't yours shows nothing.
    await _login(api_client, "nina")
    assert await bell(f"?project_id={project.id}&current={project.id}") == (0, 0, 0)
