"""Inbox chat themes are saved per person, on the server, and never leak between people."""

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import hash_password
from app.models.team import TeamUser

TINY_JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w=="


async def _login(client: AsyncClient, username: str, password: str) -> None:
    res = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text


async def test_chat_theme_is_saved_per_person(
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
    assert (await api_client.get("/api/auth/me/chat-theme")).json() == {
        "theme": "default",
        "dim": 0.0,
        "image": None,
        "chats": {},
    }
    res = await api_client.put(
        "/api/auth/me/chat-theme", json={"theme": "doodle-green", "dim": 0.2}
    )
    assert res.status_code == 200, res.text
    assert (await api_client.get("/api/auth/me/chat-theme")).json() == {
        "theme": "doodle-green",
        "dim": 0.2,
        "image": None,
        "chats": {},
    }
    res = await api_client.put(
        "/api/auth/me/chat-theme", json={"theme": "custom", "dim": 0.4, "image": TINY_JPEG}
    )
    assert res.status_code == 200
    assert (await api_client.get("/api/auth/me/chat-theme")).json()["image"] == TINY_JPEG

    # A teammate on the same browser has their own theme.
    await api_client.post("/api/auth/logout")
    await _login(api_client, "udayan", "agent-pass-123")
    assert (await api_client.get("/api/auth/me/chat-theme")).json()["theme"] == "default"

    await api_client.post("/api/auth/logout")
    await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)
    assert (await api_client.get("/api/auth/me/chat-theme")).json()["theme"] == "custom"


async def test_chat_theme_rejects_bad_input(api_client: AsyncClient) -> None:
    s = get_settings()
    await _login(api_client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)
    bad = [
        {"theme": "Bad Theme!"},
        {"theme": "plain-navy", "dim": 0.95},
        {"theme": "custom", "image": "javascript:alert(1)"},
        {"theme": "custom", "image": "data:image/svg+xml;base64,PHN2Zz4="},
    ]
    for body in bad:
        res = await api_client.put("/api/auth/me/chat-theme", json=body)
        assert res.status_code in (400, 422), (body, res.status_code)


async def test_chat_theme_needs_sign_in(api_client: AsyncClient) -> None:
    assert (await api_client.get("/api/auth/me/chat-theme")).status_code == 401
    assert (
        await api_client.put("/api/auth/me/chat-theme", json={"theme": "default"})
    ).status_code == 401


async def test_chat_theme_per_chat(api_client: AsyncClient) -> None:
    """A theme can be saved for single chats on top of the all-chats theme."""
    client = api_client
    s = get_settings()
    await _login(client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)
    body = {
        "theme": "doodle-blue",
        "dim": 0.1,
        "image": None,
        "chats": {
            "web:demo-1": {"theme": "grad-sunset", "dim": 0.3},
            "1789": {"theme": "default", "dim": 0},
        },
    }
    r = await client.put("/api/auth/me/chat-theme", json=body)
    assert r.status_code == 200
    got = (await client.get("/api/auth/me/chat-theme")).json()
    assert got["theme"] == "doodle-blue"
    assert got["chats"]["web:demo-1"] == {"theme": "grad-sunset", "dim": 0.3}
    assert got["chats"]["1789"]["theme"] == "default"

    bad = {**body, "chats": {"web:demo-1": {"theme": "<script>", "dim": 0}}}
    assert (await client.put("/api/auth/me/chat-theme", json=bad)).status_code == 400
    too_dim = {**body, "chats": {"web:demo-1": {"theme": "plain-plum", "dim": 0.99}}}
    assert (await client.put("/api/auth/me/chat-theme", json=too_dim)).status_code == 422
