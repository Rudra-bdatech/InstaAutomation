"""Security hardening: file serving, secrets, lockout, headers, password-bound sessions."""

from types import SimpleNamespace

import pytest
from httpx import AsyncClient

from app.core.client_ip import client_ip
from app.core.config import DEFAULT_SESSION_SECRET, Settings, get_settings


def test_production_refuses_default_session_secret() -> None:
    with pytest.raises(ValueError):
        Settings(BASE_URL="https://app.example.com", SESSION_SECRET=DEFAULT_SESSION_SECRET)
    with pytest.raises(ValueError):
        Settings(BASE_URL="https://app.example.com", SESSION_SECRET="short")
    assert Settings(BASE_URL="https://app.example.com", SESSION_SECRET="x" * 40).is_public


def test_client_ip_ignores_spoofed_forwarded_for() -> None:
    req = SimpleNamespace(
        headers={"x-forwarded-for": "1.2.3.4, 203.0.113.9"},
        client=SimpleNamespace(host="10.0.0.2"),
    )
    assert client_ip(req) == "203.0.113.9"  # type: ignore[arg-type]
    req.headers = {}
    assert client_ip(req) == "10.0.0.2"  # type: ignore[arg-type]


async def test_security_headers(api_client: AsyncClient) -> None:
    r = await api_client.get("/health")
    assert r.headers["x-frame-options"] == "SAMEORIGIN"
    assert r.headers["x-content-type-options"] == "nosniff"


async def test_strangers_cannot_lock_out_the_admin(api_client: AsyncClient) -> None:
    s = get_settings()
    for _ in range(6):
        await api_client.post(
            "/api/auth/login",
            json={"username": s.ADMIN_USERNAME, "password": "wrong"},
            headers={"x-forwarded-for": "198.51.100.7"},
        )
    blocked = await api_client.post(
        "/api/auth/login",
        json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD},
        headers={"x-forwarded-for": "198.51.100.7"},
    )
    assert blocked.status_code == 429
    ok = await api_client.post(
        "/api/auth/login",
        json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD},
        headers={"x-forwarded-for": "192.0.2.50"},
    )
    assert ok.status_code == 200


async def test_password_change_signs_out_other_sessions(api_client: AsyncClient) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    old_cookie = api_client.cookies.get("instaflow_session")
    assert (await api_client.get("/api/auth/me")).status_code == 200
    r = await api_client.post(
        "/api/auth/password",
        json={"current_password": s.ADMIN_PASSWORD, "new_password": "a-new-password-1"},
    )
    assert r.status_code == 200
    assert (await api_client.get("/api/auth/me")).status_code == 200  # this device stays in
    api_client.cookies.set("instaflow_session", old_cookie or "")
    assert (await api_client.get("/api/auth/me")).status_code == 401  # the old cookie is dead


async def test_crawler_refuses_internal_hosts() -> None:
    from app.services.bot.crawler import fetch_url_text, validate_public_url
    from app.services.bot.ingest import IngestError

    for bad in ("http://169.254.169.254/", "http://10.0.0.5/", "http://[::ffff:127.0.0.1]/"):
        with pytest.raises(ValueError):
            validate_public_url(bad)
    # "localhost.localdomain"-style names pass the text check but resolve to loopback.
    with pytest.raises(IngestError):
        await fetch_url_text("http://127.0.0.1.nip.io.invalid.localhost/")
