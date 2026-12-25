"""Admin password lives in the database, extra admins, and the login lockout."""

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import hash_password
from app.models.setting import AppSetting
from app.models.team import TeamUser


async def _login(client: AsyncClient, username: str, password: str) -> int:
    client.cookies.clear()
    res = await client.post("/api/auth/login", json={"username": username, "password": password})
    return res.status_code


async def test_admin_password_moves_into_the_database(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    s = get_settings()
    assert await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD) == 200
    row = await db_session.scalar(select(AppSetting).where(AppSetting.key == "admin_password_hash"))
    assert row is not None and row.value.startswith("$2") and s.ADMIN_PASSWORD not in row.value

    res = await api_client.post(
        "/api/auth/password",
        json={"current_password": s.ADMIN_PASSWORD, "new_password": "a-much-better-one"},
    )
    assert res.status_code == 200
    # The old password (still in the environment) no longer works; the new one does.
    assert await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD) == 401
    assert await _login(api_client, s.ADMIN_USERNAME, "a-much-better-one") == 200


async def test_change_password_checks_the_current_one(api_client: AsyncClient) -> None:
    s = get_settings()
    await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)
    res = await api_client.post(
        "/api/auth/password", json={"current_password": "wrong", "new_password": "whatever123"}
    )
    assert res.status_code == 400 and "current password" in res.json()["detail"]
    short = await api_client.post(
        "/api/auth/password", json={"current_password": s.ADMIN_PASSWORD, "new_password": "short"}
    )
    assert short.status_code == 422


async def test_five_wrong_passwords_lock_the_account(api_client: AsyncClient) -> None:
    s = get_settings()
    for _ in range(5):
        assert await _login(api_client, s.ADMIN_USERNAME, "guess") == 401
    # Locked now, even with the right password.
    api_client.cookies.clear()
    res = await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert res.status_code == 429
    assert res.json()["detail"] == "Too many attempts. Try again in 15 minutes."


async def test_a_good_login_resets_the_count(api_client: AsyncClient) -> None:
    s = get_settings()
    for _ in range(4):
        await _login(api_client, s.ADMIN_USERNAME, "guess")
    assert await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD) == 200
    for _ in range(4):
        await _login(api_client, s.ADMIN_USERNAME, "guess")
    assert await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD) == 200


async def test_extra_admin_gets_full_access_until_removed(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    s = get_settings()
    await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)
    res = await api_client.post(
        "/api/team",
        json={"username": "manager", "display_name": "Manager", "password": "manager-pass",
              "is_admin": True},
    )
    assert res.status_code == 201 and res.json()["is_admin"] is True
    manager_id = res.json()["id"]

    assert await _login(api_client, "manager", "manager-pass") == 200
    assert (await api_client.get("/api/auth/me")).json()["role"] == "admin"
    assert (await api_client.get("/api/team")).status_code == 200
    # They can't take away their own admin rights.
    own = await api_client.patch(f"/api/team/{manager_id}", json={"is_admin": False})
    assert own.status_code == 400
    # Nor remove themselves, nor get round their own password and phone code.
    assert (await api_client.delete(f"/api/team/{manager_id}")).status_code == 400
    own = await api_client.patch(f"/api/team/{manager_id}", json={"password": "another-pass"})
    assert own.status_code == 400
    assert (await api_client.post(f"/api/team/{manager_id}/reset-two-factor")).status_code == 400
    own = await api_client.patch(
        f"/api/team/{manager_id}",
        json={"display_name": "The Manager", "is_admin": True, "is_active": True},
    )
    assert own.status_code == 200 and own.json()["display_name"] == "The Manager"
    manager_cookies = dict(api_client.cookies)

    # The main admin removes it: the manager's existing session loses admin access at once.
    await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)
    await api_client.patch(f"/api/team/{manager_id}", json={"is_admin": False})
    api_client.cookies.clear()
    api_client.cookies.update(manager_cookies)
    assert (await api_client.get("/api/team")).status_code == 403


async def test_teammate_can_change_their_own_password(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    db_session.add(TeamUser(username="asha", display_name="Asha",
                            password_hash=hash_password("old-pass-1"), is_active=True))
    await db_session.commit()
    assert await _login(api_client, "asha", "old-pass-1") == 200
    res = await api_client.post(
        "/api/auth/password", json={"current_password": "old-pass-1", "new_password": "new-pass-22"}
    )
    assert res.status_code == 200
    assert await _login(api_client, "asha", "old-pass-1") == 401
    assert await _login(api_client, "asha", "new-pass-22") == 200


async def test_session_answers_null_when_signed_out(api_client: AsyncClient) -> None:
    """The login page asks who is signed in; nobody is a normal answer, not an error."""
    api_client.cookies.clear()
    res = await api_client.get("/api/auth/session")
    assert res.status_code == 200 and res.json() is None
    api_client.cookies.set("instaflow_session", "made-up")
    assert (await api_client.get("/api/auth/session")).json() is None
    assert (await api_client.get("/api/auth/me")).status_code == 401
