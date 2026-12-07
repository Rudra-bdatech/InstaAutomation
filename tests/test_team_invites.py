"""Invite links for new teammates and the Forgot password flow."""

import re
from typing import Any
from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes import auth, team
from app.core.config import get_settings
from app.core.security import create_password_link_token, hash_password
from app.models.team import TeamUser
from app.services import account_email


@pytest.fixture
def mail(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Turn email on and capture what would be sent (no network, no DNS)."""
    s = get_settings()
    monkeypatch.setattr(s, "SMTP_HOST", "smtp.example.test")
    monkeypatch.setattr(s, "SES_FROM_EMAIL", "hello@mail.bdatech.in")
    sent: list[dict[str, Any]] = []

    async def fake_send(to: str, subject: str, text: str, html: str, **kw: Any) -> None:
        sent.append({"to": to, "subject": subject, "text": text, "html": html})

    monkeypatch.setattr(account_email, "send_email", fake_send)
    for module in (team, auth):
        monkeypatch.setattr(module, "domain_accepts_mail", AsyncMock(return_value=True))
    return sent


def _token(email: dict[str, Any]) -> str:
    match = re.search(r"/set-password#t=(\S+)", email["text"])
    assert match, email["text"]
    return match.group(1)


async def _login(client: AsyncClient, username: str, password: str) -> int:
    client.cookies.clear()
    res = await client.post("/api/auth/login", json={"username": username, "password": password})
    return res.status_code


async def _admin(client: AsyncClient) -> None:
    s = get_settings()
    assert await _login(client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD) == 200


async def test_invite_lets_the_teammate_pick_a_password_once(
    api_client: AsyncClient, mail: list[dict[str, Any]]
) -> None:
    await _admin(api_client)
    res = await api_client.post(
        "/api/team",
        json={"username": "priya", "display_name": "Priya", "email": "Priya@Example.com"},
    )
    assert res.status_code == 201
    body = res.json()
    assert body["invite_sent"] is True and body["invite_pending"] is True
    assert body["email"] == "priya@example.com"
    assert len(mail) == 1 and mail[0]["to"] == "priya@example.com"
    assert "priya" in mail[0]["text"]
    token = _token(mail[0])

    api_client.cookies.clear()
    check = await api_client.post("/api/auth/password-link", json={"token": token})
    assert check.json() == {"username": "priya", "display_name": "Priya", "purpose": "invite"}

    done = await api_client.post(
        "/api/auth/set-password", json={"token": token, "new_password": "priya-pass-1"}
    )
    assert done.status_code == 200
    assert await _login(api_client, "priya", "priya-pass-1") == 200

    # The same link can't be used a second time.
    again = await api_client.post(
        "/api/auth/set-password", json={"token": token, "new_password": "hijack-pass"}
    )
    assert again.status_code == 400
    await _admin(api_client)
    listed = {m["username"]: m for m in (await api_client.get("/api/team")).json()}
    assert listed["priya"]["invite_pending"] is False


async def test_invite_needs_an_email_and_working_mail(
    api_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _admin(api_client)
    no_email = await api_client.post("/api/team", json={"username": "a1", "display_name": "A"})
    assert no_email.status_code == 400
    monkeypatch.setattr(get_settings(), "SMTP_HOST", "")
    no_mail = await api_client.post(
        "/api/team", json={"username": "a2", "display_name": "A", "email": "a@example.com"}
    )
    assert no_mail.status_code == 400 and "set a password" in no_mail.json()["detail"]


async def test_forgot_password_emails_a_one_hour_link(
    api_client: AsyncClient, db_session: AsyncSession, mail: list[dict[str, Any]]
) -> None:
    db_session.add(TeamUser(username="ravi", display_name="Ravi", email="ravi@example.com",
                            password_hash=hash_password("old-pass-1"), is_active=True))
    await db_session.commit()

    res = await api_client.post("/api/auth/forgot", json={"login": "ravi@example.com"})
    assert res.status_code == 200 and len(mail) == 1
    assert mail[0]["subject"] == "Reset your HelpAssist password"
    # Unknown accounts get the same answer and no email.
    unknown = await api_client.post("/api/auth/forgot", json={"login": "nobody"})
    assert unknown.json() == res.json() and len(mail) == 1

    token = _token(mail[0])
    check = await api_client.post("/api/auth/password-link", json={"token": token})
    assert check.json()["purpose"] == "reset"
    await api_client.post(
        "/api/auth/set-password", json={"token": token, "new_password": "new-pass-22"}
    )
    assert await _login(api_client, "ravi", "old-pass-1") == 401
    assert await _login(api_client, "ravi", "new-pass-22") == 200


async def test_forgot_password_is_rate_limited_per_account(
    api_client: AsyncClient, db_session: AsyncSession, mail: list[dict[str, Any]]
) -> None:
    db_session.add(TeamUser(username="meera", display_name="Meera", email="meera@example.com",
                            password_hash=hash_password("pass-1234"), is_active=True))
    await db_session.commit()
    for _ in range(5):
        res = await api_client.post("/api/auth/forgot", json={"login": "meera"})
        assert res.status_code == 200
    assert len(mail) == 3


async def test_bad_or_stale_links_are_refused(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    user = TeamUser(username="dev", display_name="Dev", password_hash=hash_password("pass-1234"),
                    is_active=True)
    db_session.add(user)
    await db_session.commit()
    token = create_password_link_token(user.id, user.password_hash, "reset")

    tampered = await api_client.post("/api/auth/password-link", json={"token": token + "x"})
    assert tampered.status_code == 400

    # Changing the password some other way kills the old link.
    user.password_hash = hash_password("changed-123")
    await db_session.commit()
    stale = await api_client.post("/api/auth/password-link", json={"token": token})
    assert stale.status_code == 400

    # So does disabling the account.
    fresh = create_password_link_token(user.id, user.password_hash, "reset")
    user.is_active = False
    await db_session.commit()
    disabled = await api_client.post("/api/auth/password-link", json={"token": fresh})
    assert disabled.status_code == 400


async def test_admin_can_send_a_reset_link(
    api_client: AsyncClient, db_session: AsyncSession, mail: list[dict[str, Any]]
) -> None:
    db_session.add(TeamUser(username="kiran", display_name="Kiran", email="kiran@example.com",
                            password_hash=hash_password("pass-1234"), is_active=True))
    db_session.add(TeamUser(username="noemail", display_name="No Email",
                            password_hash=hash_password("pass-1234"), is_active=True))
    await db_session.commit()
    kiran = await db_session.scalar(select(TeamUser).where(TeamUser.username == "kiran"))
    noemail = await db_session.scalar(select(TeamUser).where(TeamUser.username == "noemail"))
    assert kiran and noemail

    await _admin(api_client)
    res = await api_client.post(f"/api/team/{kiran.id}/send-link")
    assert res.json() == {"status": "ok", "kind": "reset"} and len(mail) == 1
    missing = await api_client.post(f"/api/team/{noemail.id}/send-link")
    assert missing.status_code == 400

    taken = await api_client.patch(f"/api/team/{noemail.id}", json={"email": "KIRAN@example.com"})
    assert taken.status_code == 409
