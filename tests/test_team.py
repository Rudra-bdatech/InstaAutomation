"""Teammate (agent) accounts, project-scoped Inbox permissions, and widget avatar config."""

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.project import Project


async def _login_admin(client: AsyncClient) -> None:
    s = get_settings()
    resp = await client.post(
        "/api/auth/login",
        json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD},
    )
    assert resp.status_code == 200
    assert resp.json()["role"] == "admin"


async def test_teammate_sees_only_assigned_projects_and_inbox(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    p1 = Project(
        name="Brand A",
        widget_origins=["https://a.example"],
        widget_settings={"avatar_url": "https://a.example/logo.png"},
    )
    p2 = Project(name="Brand B")
    db_session.add_all([p1, p2])
    await db_session.commit()

    await _login_admin(api_client)
    created = await api_client.post(
        "/api/team",
        json={
            "username": "priya",
            "display_name": "Priya",
            "password": "secret-password",
            "project_ids": [p1.id],
        },
    )
    assert created.status_code == 201
    member = created.json()
    assert member["project_ids"] == [p1.id]

    # Log in as teammate
    await api_client.post("/api/auth/logout")
    login = await api_client.post(
        "/api/auth/login",
        json={"username": "priya", "password": "secret-password"},
    )
    assert login.status_code == 200
    assert login.json()["role"] == "agent"

    me = await api_client.get("/api/auth/me")
    me_data = me.json()
    assert me_data["username"] == "priya"
    assert me_data["role"] == "agent"
    assert me_data["display_name"] == "Priya"
    assert me_data["avatar_url"] is None

    # Sees only Brand A in /api/projects
    listed = await api_client.get("/api/projects")
    assert [p["id"] for p in listed.json()] == [p1.id]

    # Inbox works on Brand A, blocked on Brand B
    assert (
        await api_client.get("/api/inbox/threads", headers={"X-Project-Id": str(p1.id)})
    ).status_code == 200
    assert (
        await api_client.get("/api/inbox/threads", headers={"X-Project-Id": str(p2.id)})
    ).status_code == 403

    # Admin-only endpoints are blocked for teammates
    assert (
        await api_client.get("/api/flows", headers={"X-Project-Id": str(p1.id)})
    ).status_code == 403
    assert (
        await api_client.get("/api/analytics/summary", headers={"X-Project-Id": str(p1.id)})
    ).status_code == 403
    assert (await api_client.get("/api/team")).status_code == 403
    assert (await api_client.post("/api/projects", json={"name": "Nope"})).status_code == 403

    # Disabling teammate invalidates their session
    await _login_admin(api_client)
    off = await api_client.patch(f"/api/team/{member['id']}", json={"is_active": False})
    assert off.status_code == 200 and off.json()["is_active"] is False

    await api_client.post("/api/auth/logout")
    blocked = await api_client.post(
        "/api/auth/login",
        json={"username": "priya", "password": "secret-password"},
    )
    assert blocked.status_code == 401


async def test_widget_config_returns_clean_avatar_url(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    p = Project(
        name="Brand",
        widget_origins=["https://brand.example"],
        widget_settings={"avatar_url": "https://brand.example/avatar.png"},
    )
    bad = Project(
        name="Bad",
        widget_origins=["https://bad.example"],
        widget_settings={"avatar_url": "javascript:alert(1)"},
    )
    db_session.add_all([p, bad])
    await db_session.commit()

    ok = await api_client.get(
        f"/api/widget/{p.widget_key}/config",
        headers={"Origin": "https://brand.example"},
    )
    assert ok.status_code == 200
    assert ok.json()["avatar_url"] == "https://brand.example/avatar.png"

    sanitized = await api_client.get(
        f"/api/widget/{bad.widget_key}/config",
        headers={"Origin": "https://bad.example"},
    )
    assert sanitized.status_code == 200
    assert sanitized.json()["avatar_url"] == ""


async def test_team_avatars_and_agent_typing(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: Any
) -> None:
    p = Project(
        name="Brand",
        widget_origins=["https://brand.example"],
        widget_settings={"avatar_url": "https://brand.example/bot.png"},
    )
    db_session.add(p)
    await db_session.commit()

    await _login_admin(api_client)
    for idx, (uname, dname) in enumerate(
        [("rudra", "Rudra Kabiraj"), ("priya", "Priya"), ("aman", "Aman"), ("neha", "Neha")],
        start=1,
    ):
        res = await api_client.post(
            "/api/team",
            json={
                "username": uname,
                "display_name": dname,
                "password": "secret-password",
                "avatar_url": f"https://brand.example/u{idx}.png",
                "project_ids": [p.id],
            },
        )
        assert res.status_code == 201

    cfg = await api_client.get(
        f"/api/widget/{p.widget_key}/config",
        headers={"Origin": "https://brand.example"},
    )
    assert cfg.status_code == 200
    data = cfg.json()
    assert data["avatar_url"] == "https://brand.example/bot.png"
    assert len(data["team_avatars"]) == 3
    assert [t["name"] for t in data["team_avatars"]] == ["Rudra Kabiraj", "Priya", "Aman"]
    assert data["team_avatars"][0]["initials"] == "RK"

    await api_client.post("/api/auth/logout")
    login = await api_client.post(
        "/api/auth/login",
        json={"username": "rudra", "password": "secret-password"},
    )
    assert login.status_code == 200

    upd = await api_client.patch(
        "/api/auth/me/avatar",
        json={"avatar_url": "https://brand.example/rudra-new.png"},
    )
    assert upd.status_code == 200
    assert upd.json()["avatar_url"] == "https://brand.example/rudra-new.png"
    # Your own photo link gets the same check as the Team page: no script links.
    bad = await api_client.patch(
        "/api/auth/me/avatar", json={"avatar_url": "javascript:alert(1)"}
    )
    assert bad.status_code == 400
    cleared = await api_client.patch("/api/auth/me/avatar", json={"avatar_url": ""})
    assert cleared.status_code == 200 and cleared.json()["avatar_url"] is None

    db_session.add(Lead(project_id=p.id, subscriber_id="web_sub1", channel="web"))
    await db_session.commit()
    typing_res = await api_client.post(
        "/api/inbox/threads/web_sub1/typing",
        headers={"X-Project-Id": str(p.id)},
    )
    assert typing_res.status_code == 200
    assert typing_res.json() == {"status": "ok"}


async def test_inbox_team_includes_extra_admins_with_admin_role(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    p = Project(name="Brand")
    db_session.add(p)
    await db_session.commit()

    await _login_admin(api_client)
    boss = await api_client.post(
        "/api/team",
        json={
            "username": "boss",
            "display_name": "Boss Admin",
            "password": "secret-password",
            "is_admin": True,
        },
    )
    assert boss.status_code == 201

    agent = await api_client.post(
        "/api/team",
        json={
            "username": "asha",
            "display_name": "Asha Agent",
            "password": "secret-password",
            "project_ids": [p.id],
        },
    )
    assert agent.status_code == 201

    res = await api_client.get("/api/inbox/team", headers={"X-Project-Id": str(p.id)})
    assert res.status_code == 200
    by_user = {u["username"]: u for u in res.json()}
    assert by_user[get_settings().ADMIN_USERNAME]["role"] == "admin"
    assert by_user["boss"]["role"] == "admin"
    assert by_user["asha"]["role"] == "agent"


async def test_team_validation_and_deletion(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _login_admin(api_client)
    admin_name = get_settings().ADMIN_USERNAME

    # Reserved admin username (case-insensitive)
    reserved = await api_client.post(
        "/api/team",
        json={
            "username": admin_name.upper(),
            "display_name": "Fake Admin",
            "password": "secret-password",
        },
    )
    assert reserved.status_code == 409

    # Whitespace-only username or display_name
    bad_user = await api_client.post(
        "/api/team",
        json={"username": "   ", "display_name": "Ok", "password": "secret-password"},
    )
    assert bad_user.status_code == 400
    bad_name = await api_client.post(
        "/api/team",
        json={"username": "neha", "display_name": "   ", "password": "secret-password"},
    )
    assert bad_name.status_code == 400

    # Invalid avatar_url scheme rejected
    bad_avatar = await api_client.post(
        "/api/team",
        json={
            "username": "neha",
            "display_name": "Neha",
            "password": "secret-password",
            "avatar_url": "javascript:alert(1)",
        },
    )
    assert bad_avatar.status_code == 400

    created = await api_client.post(
        "/api/team",
        json={
            "username": "neha",
            "display_name": "Neha",
            "password": "secret-password",
            "avatar_url": "/media/neha.png",
            "is_admin": True,
        },
    )
    assert created.status_code == 201
    neha_id = created.json()["id"]

    # Case-insensitive duplicate username rejected
    dup = await api_client.post(
        "/api/team",
        json={"username": "NEHA", "display_name": "Neha 2", "password": "secret-password"},
    )
    assert dup.status_code == 409

    # Extra admin cannot delete themselves
    await api_client.post("/api/auth/logout")
    assert (
        await api_client.post(
            "/api/auth/login", json={"username": "neha", "password": "secret-password"}
        )
    ).status_code == 200
    neha_cookies = dict(api_client.cookies)
    assert (await api_client.delete(f"/api/team/{neha_id}")).status_code == 400

    # Main admin deletes neha; neha's existing session becomes invalid
    await _login_admin(api_client)
    assert (await api_client.delete(f"/api/team/{neha_id}")).status_code == 204
    api_client.cookies.clear()
    api_client.cookies.update(neha_cookies)
    assert (await api_client.get("/api/auth/me")).status_code == 401
