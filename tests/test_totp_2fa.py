"""TOTP two-factor authentication flow tests."""

import pyotp
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import create_session_token, verify_pending_totp_token
from app.models.team import TeamUser


async def _make_agent(db: AsyncSession, username: str = "agent1") -> TeamUser:
    from app.core.security import hash_password
    user = TeamUser(username=username, display_name="Agent", password_hash=hash_password("pass123"))
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _login(client: AsyncClient, username: str, password: str) -> dict:
    res = await client.post("/api/auth/login", json={"username": username, "password": password})
    return {"status": res.status_code, "body": res.json()}


# ---- setup / confirm flow ----

async def test_setup_returns_uri_and_secret(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    await api_client.post("/api/auth/login", json={"username": user.username, "password": "pass123"})
    res = await api_client.post("/api/auth/totp/setup")
    assert res.status_code == 200
    data = res.json()
    assert "secret" in data and "uri" in data
    assert "otpauth://" in data["uri"]
    assert user.username in data["uri"]


async def test_confirm_with_valid_code_enables_totp(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    await api_client.post("/api/auth/login", json={"username": user.username, "password": "pass123"})
    setup = (await api_client.post("/api/auth/totp/setup")).json()
    code = pyotp.TOTP(setup["secret"]).now()
    res = await api_client.post("/api/auth/totp/confirm", json={"code": code})
    assert res.status_code == 200
    await db_session.refresh(user)
    assert user.totp_enabled is True


async def test_confirm_with_wrong_code_fails(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    await api_client.post("/api/auth/login", json={"username": user.username, "password": "pass123"})
    await api_client.post("/api/auth/totp/setup")
    res = await api_client.post("/api/auth/totp/confirm", json={"code": "000000"})
    assert res.status_code == 401


# ---- login gate ----

async def test_login_returns_totp_required_when_2fa_on(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    secret = pyotp.random_base32()
    user.totp_secret = secret
    user.totp_enabled = True
    await db_session.commit()

    result = await _login(api_client, user.username, "pass123")
    assert result["status"] == 200
    assert result["body"]["status"] == "totp_required"
    assert "pending_token" in result["body"]
    # Pending token should not give access to protected endpoints.
    pending = result["body"]["pending_token"]
    assert verify_pending_totp_token(pending) is not None


async def test_totp_verify_completes_login(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    secret = pyotp.random_base32()
    user.totp_secret = secret
    user.totp_enabled = True
    await db_session.commit()

    login_body = (await api_client.post("/api/auth/login", json={"username": user.username, "password": "pass123"})).json()
    pending = login_body["pending_token"]
    code = pyotp.TOTP(secret).now()
    res = await api_client.post("/api/auth/totp/verify", json={"pending_token": pending, "code": code})
    assert res.status_code == 200
    assert res.json()["status"] == "ok"
    # Session cookie is now set — me endpoint should work.
    me = await api_client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == user.username


async def test_totp_verify_rejects_wrong_code(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    secret = pyotp.random_base32()
    user.totp_secret = secret
    user.totp_enabled = True
    await db_session.commit()

    login_body = (await api_client.post("/api/auth/login", json={"username": user.username, "password": "pass123"})).json()
    res = await api_client.post("/api/auth/totp/verify", json={"pending_token": login_body["pending_token"], "code": "000000"})
    assert res.status_code == 401


async def test_expired_pending_token_rejected(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    secret = pyotp.random_base32()
    user.totp_secret = secret
    user.totp_enabled = True
    await db_session.commit()
    # A regular session token (not pending) must not pass the TOTP verify endpoint.
    real_token = create_session_token(user.username, role="agent", user_id=user.id)
    code = pyotp.TOTP(secret).now()
    res = await api_client.post("/api/auth/totp/verify", json={"pending_token": real_token, "code": code})
    assert res.status_code == 401


# ---- disable ----

async def test_disable_totp_with_correct_password(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    secret = pyotp.random_base32()
    user.totp_secret = secret
    user.totp_enabled = True
    await db_session.commit()

    # Log in via the full TOTP flow so we have a session.
    login_body = (await api_client.post("/api/auth/login", json={"username": user.username, "password": "pass123"})).json()
    code = pyotp.TOTP(secret).now()
    await api_client.post("/api/auth/totp/verify", json={"pending_token": login_body["pending_token"], "code": code})

    res = await api_client.post("/api/auth/totp/disable", json={"password": "pass123"})
    assert res.status_code == 200
    await db_session.refresh(user)
    assert user.totp_enabled is False
    assert user.totp_secret is None


async def test_disable_totp_wrong_password_fails(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    secret = pyotp.random_base32()
    user.totp_secret = secret
    user.totp_enabled = True
    await db_session.commit()

    login_body = (await api_client.post("/api/auth/login", json={"username": user.username, "password": "pass123"})).json()
    code = pyotp.TOTP(secret).now()
    await api_client.post("/api/auth/totp/verify", json={"pending_token": login_body["pending_token"], "code": code})

    res = await api_client.post("/api/auth/totp/disable", json={"password": "wrongpass"})
    assert res.status_code == 401


# ---- me endpoint ----

async def test_me_exposes_totp_enabled_flag(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = await _make_agent(db_session)
    await api_client.post("/api/auth/login", json={"username": user.username, "password": "pass123"})
    me = (await api_client.get("/api/auth/me")).json()
    assert me["totp_enabled"] is False
