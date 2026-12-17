"""Guided tours are remembered per person, on every device, not per browser."""

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import hash_password
from app.models.team import TeamUser


async def _login(client: AsyncClient, username: str, password: str) -> None:
    res = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text


async def test_tours_are_remembered_per_person(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    db_session.add(
        TeamUser(
            username="udayan",
            display_name="Udayan",
            password_hash=hash_password("agent-pass-123"),
            is_active=True,
        )
    )
    await db_session.commit()
    s = get_settings()

    await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)
    assert (await api_client.get("/api/auth/me/tours")).json() == {"seen": []}
    res = await api_client.post("/api/auth/me/tours/inbox")
    assert res.json() == {"seen": ["inbox"]}
    await api_client.post("/api/auth/me/tours/inbox")  # twice is fine
    await api_client.post("/api/auth/me/tours/banner-editor")
    assert (await api_client.get("/api/auth/me/tours")).json() == {
        "seen": ["inbox", "banner-editor"]
    }
    assert (await api_client.post("/api/auth/me/tours/Bad%20Id!")).status_code == 400

    # A teammate on the same browser still gets their own tours.
    await api_client.post("/api/auth/logout")
    await _login(api_client, "udayan", "agent-pass-123")
    assert (await api_client.get("/api/auth/me/tours")).json() == {"seen": []}
    await api_client.post("/api/auth/me/tours/tickets")
    assert (await api_client.get("/api/auth/me/tours")).json() == {"seen": ["tickets"]}

    # And the admin's list is untouched.
    await api_client.post("/api/auth/logout")
    await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)
    assert (await api_client.get("/api/auth/me/tours")).json()["seen"] == ["inbox", "banner-editor"]


async def test_tours_need_sign_in(api_client: AsyncClient) -> None:
    assert (await api_client.get("/api/auth/me/tours")).status_code == 401
