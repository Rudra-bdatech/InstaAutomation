"""@mentions in internal notes: only teammates on the project are picked up."""

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.project import Project


async def test_note_mentions_only_project_teammates(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    shop = Project(name="Shop")
    other = Project(name="Other")
    db_session.add_all([shop, other])
    await db_session.commit()
    db_session.add(Lead(project_id=shop.id, subscriber_id="web:m", channel="web"))
    await db_session.commit()

    s = get_settings()
    login = await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert login.status_code == 200
    for uname, pid in (("priya", shop.id), ("ravi", other.id)):
        made = await api_client.post(
            "/api/team",
            json={
                "username": uname,
                "display_name": uname.title(),
                "password": "secret-password",
                "project_ids": [pid],
            },
        )
        assert made.status_code in (200, 201)

    api_client.headers["X-Project-Id"] = str(shop.id)
    res = await api_client.post(
        "/api/inbox/threads/web:m/notes",
        json={"text": "@Priya can you check this? cc @ravi @nobody, also @admin"},
    )
    assert res.status_code == 200
    note = res.json()
    assert note["mentions"] == ["priya"]
    assert note["author"]

    def mentioned(threads: list[dict[str, object]]) -> bool:
        return next(t for t in threads if t["subscriber_id"] == "web:m")["mentioned_me"] is True

    assert not mentioned((await api_client.get("/api/inbox/threads")).json())

    await api_client.post("/api/auth/logout")
    login = await api_client.post(
        "/api/auth/login", json={"username": "priya", "password": "secret-password"}
    )
    assert login.status_code == 200
    assert mentioned((await api_client.get("/api/inbox/threads")).json())
    seen = await api_client.post("/api/inbox/threads/web:m/mentions/seen")
    assert seen.status_code == 200
    assert not mentioned((await api_client.get("/api/inbox/threads")).json())


async def test_bell_gets_mentions_and_assignments_and_clears_on_open(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    shop = Project(name="Shop")
    db_session.add(shop)
    await db_session.commit()
    db_session.add(
        Lead(project_id=shop.id, subscriber_id="web:b", channel="web", first_name="Ravi")
    )
    await db_session.commit()

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    await api_client.post(
        "/api/team",
        json={
            "username": "priya",
            "display_name": "Priya",
            "password": "secret-password",
            "project_ids": [shop.id],
        },
    )
    api_client.headers["X-Project-Id"] = str(shop.id)
    await api_client.post("/api/inbox/threads/web:b/notes", json={"text": "@priya look"})
    assert (
        await api_client.patch("/api/inbox/threads/web:b", json={"assigned_to": "priya"})
    ).status_code == 200
    assert (await api_client.get("/api/notifications")).json()["unread"] == 0

    await api_client.post("/api/auth/logout")
    await api_client.post(
        "/api/auth/login", json={"username": "priya", "password": "secret-password"}
    )
    bell = (await api_client.get("/api/notifications")).json()
    assert bell["unread"] == 2 and bell["unread_messages"] == 0
    assert {n["kind"] for n in bell["items"]} == {"mention", "chat"}
    assert all(n["subscriber_id"] == "web:b" and n["project_name"] == "Shop" for n in bell["items"])

    await api_client.post("/api/inbox/threads/web:b/mentions/seen")
    assert (await api_client.get("/api/notifications")).json()["unread"] == 0


async def test_new_message_entries_merge_per_chat(db_session: AsyncSession) -> None:
    from sqlalchemy import select

    from app.models.notification import Notification
    from app.services.notifications import add_notifications

    shop = Project(name="Shop")
    db_session.add(shop)
    await db_session.commit()
    for text in ("hi", "anyone there?"):
        await add_notifications(db_session, shop.id, ["admin"], "message", "web:c", "New", text)
        await db_session.commit()
    rows = (await db_session.scalars(select(Notification))).all()
    assert len(rows) == 1 and rows[0].body == "anyone there?"
