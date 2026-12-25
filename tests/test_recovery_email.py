"""The main admin's recovery email: codes for changes, and Forgot password."""

import re
from typing import Any
from unittest.mock import AsyncMock

import fakeredis.aioredis
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes import auth
from app.core.config import get_settings
from app.core.security import hash_password
from app.models.audit import AuditLog
from app.models.team import TeamUser
from app.services import account_email, recovery

OWNER = "owner@example.com"
NEW = "brand-new-pass-1"
URL = "/api/auth/recovery-email"


@pytest.fixture
def mail(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    s = get_settings()
    monkeypatch.setattr(s, "SMTP_HOST", "smtp.example.test")
    monkeypatch.setattr(s, "SES_FROM_EMAIL", "hello@mail.bdatech.in")
    sent: list[dict[str, Any]] = []

    async def fake_send(to: str, subject: str, text: str, html: str, **kw: Any) -> None:
        sent.append({"to": to, "subject": subject, "text": text, "html": html})

    monkeypatch.setattr(account_email, "send_email", fake_send)
    monkeypatch.setattr(auth, "domain_accepts_mail", AsyncMock(return_value=True))
    return sent


def _code(email: dict[str, Any]) -> str:
    match = re.fullmatch(r"Your HelpAssist security code: (\d{6})", email["subject"])
    assert match and match[1] in email["html"] and f"Use this code:\n\n{match[1]}\n" in email["text"]
    return match[1]


def _not(code: str) -> str:
    return f"{(int(code) + 1) % 1_000_000:06d}"


def _pw() -> str:
    return get_settings().ADMIN_PASSWORD


async def _login(client: AsyncClient, password: str = "") -> int:
    client.cookies.clear()
    s = get_settings()
    body = {"username": s.ADMIN_USERNAME, "password": password or s.ADMIN_PASSWORD}
    return (await client.post("/api/auth/login", json=body)).status_code


async def _set(client: AsyncClient, mail: list[dict[str, Any]], email: str = OWNER) -> None:
    assert await _login(client) == 200
    r = await client.post(URL, json={"password": _pw(), "email": email})
    assert r.status_code == 200, r.text
    r = await client.post(f"{URL}/confirm", json={"code": _code(mail[-1])})
    assert r.status_code == 200, r.text
    mail.clear()


async def test_setting_it_needs_the_password_and_the_code(
    api_client: AsyncClient, db_session: AsyncSession, mail: list[dict[str, Any]]
) -> None:
    assert await _login(api_client) == 200
    assert (await api_client.get("/api/auth/me")).json()["main_admin"] is True
    assert (await api_client.get(URL)).json() == {"email": "", "can_send": True}
    r = await api_client.post(URL, json={"password": "nope", "email": OWNER})
    assert r.status_code == 400 and mail == []
    r = await api_client.post(URL, json={"password": _pw(), "email": "not an email"})
    assert r.status_code == 400 and mail == []
    r = await api_client.post(URL, json={"password": _pw(), "email": " Owner@Example.com "})
    assert r.json() == {"to": "ow•••@example.com", "old": ""} and mail[0]["to"] == OWNER
    code = _code(mail[0])
    r = await api_client.post(f"{URL}/confirm", json={"code": _not(code)})
    assert r.status_code == 400
    assert await recovery.get_email(db_session) == ""
    r = await api_client.post(f"{URL}/confirm", json={"code": code})
    assert r.status_code == 200 and await recovery.get_email(db_session) == OWNER
    assert (await api_client.get(URL)).json()["email"] == "ow•••@example.com"


async def test_the_password_alone_cannot_change_the_password(
    api_client: AsyncClient, db_session: AsyncSession, mail: list[dict[str, Any]]
) -> None:
    await _set(api_client, mail)
    body = {"current_password": _pw(), "new_password": NEW}
    r = await api_client.post("/api/auth/password", json=body)
    assert r.json() == {"status": "email_code", "to": "ow•••@example.com"}
    code = _code(mail[0])
    assert mail[0]["to"] == OWNER
    r = await api_client.post("/api/auth/password", json={**body, "email_code": _not(code)})
    assert r.status_code == 400
    # The code needs the right password too, and fits only this change.
    r = await api_client.post(
        "/api/auth/password", json={**body, "current_password": "x", "email_code": code})
    assert r.status_code == 400
    r = await api_client.post(
        "/api/auth/two-factor/setup", json={"password": _pw(), "email_code": code})
    assert r.status_code == 400
    assert await _login(api_client) == 200  # still the old password
    r = await api_client.post("/api/auth/password", json={**body, "email_code": code})
    assert r.json() == {"status": "ok"}
    assert "password was changed" in mail[-1]["text"] and mail[-1]["to"] == OWNER
    assert await _login(api_client) == 401 and await _login(api_client, NEW) == 200
    # Used once.
    r = await api_client.post("/api/auth/password", json={
        "current_password": NEW, "new_password": "another-pass-2", "email_code": code})
    assert r.status_code == 400


async def test_guessing_the_emailed_code(
    api_client: AsyncClient, mail: list[dict[str, Any]]
) -> None:
    await _set(api_client, mail)
    body = {"current_password": _pw(), "new_password": NEW}
    await api_client.post("/api/auth/password", json=body)
    code = _code(mail[0])
    for _ in range(5):
        r = await api_client.post("/api/auth/password", json={**body, "email_code": _not(code)})
        assert r.status_code == 400
    r = await api_client.post("/api/auth/password", json={**body, "email_code": code})
    assert r.status_code == 400  # five wrong ones ended it
    for _ in range(5):
        assert (await api_client.post("/api/auth/password", json=body)).status_code == 200
    assert (await api_client.post("/api/auth/password", json=body)).status_code == 429


async def test_moving_it_needs_both_mailboxes(
    api_client: AsyncClient, db_session: AsyncSession, mail: list[dict[str, Any]]
) -> None:
    await _set(api_client, mail)
    thief = "thief@example.com"
    r = await api_client.post(URL, json={"password": _pw(), "email": thief})
    assert r.status_code == 200 and [m["to"] for m in mail] == [OWNER, thief]
    old, new = _code(mail[0]), _code(mail[1])
    assert thief in mail[0]["text"]  # the owner sees where it would go
    for wrong in ({"code": new}, {"code": new, "old_code": new if new != old else _not(old)}):
        assert (await api_client.post(f"{URL}/confirm", json=wrong)).status_code == 400
    assert await recovery.get_email(db_session) == OWNER
    r = await api_client.post(f"{URL}/confirm", json={"code": new, "old_code": old})
    assert r.status_code == 200 and await recovery.get_email(db_session) == thief
    assert mail[-1]["to"] == OWNER and "recovery email was changed" in mail[-1]["text"]


async def test_the_phone_code_needs_the_email_too(
    api_client: AsyncClient, mail: list[dict[str, Any]]
) -> None:
    await _set(api_client, mail)
    r = await api_client.post("/api/auth/two-factor/setup", json={"password": _pw()})
    assert r.json()["status"] == "email_code" and "secret" not in r.json()
    r = await api_client.post(
        "/api/auth/two-factor/setup", json={"password": _pw(), "email_code": _code(mail[0])})
    assert r.json()["secret"]


async def test_forgot_password_works_for_the_main_admin(
    api_client: AsyncClient, db_session: AsyncSession, mail: list[dict[str, Any]],
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    async def ask(login: str) -> str:
        await fake_redis.flushall()
        api_client.cookies.clear()
        mail.clear()
        r = await api_client.post("/api/auth/forgot", json={"login": login})
        assert r.json() == {"status": "ok"}
        if not mail:
            return ""
        assert mail[0]["to"] in (OWNER, "second@example.com")
        return mail[0]["text"].split("#t=")[1].split()[0]

    name = get_settings().ADMIN_USERNAME
    await _login(api_client)
    assert await ask(name) == ""  # no recovery email yet
    await _set(api_client, mail)
    assert await ask("stranger@example.com") == ""
    old_link, by_email = await ask(name), await ask("OWNER@example.com")
    assert old_link and by_email

    # A link sent to the address before is worthless after it moves.
    await recovery.save_email(db_session, "second@example.com")
    r = await api_client.post("/api/auth/password-link", json={"token": old_link})
    assert r.status_code == 400
    link = await ask(name)
    r = await api_client.post("/api/auth/password-link", json={"token": link})
    assert r.json()["username"] == name and r.json()["purpose"] == "reset"
    body = {"token": link, "new_password": NEW}
    assert (await api_client.post("/api/auth/set-password", json=body)).status_code == 200
    assert await _login(api_client, NEW) == 200 and await _login(api_client) == 401
    assert (await api_client.post("/api/auth/set-password", json=body)).status_code == 400
    assert "reset from an email link" in mail[-1]["text"]


async def test_other_admins_cannot_touch_it(
    api_client: AsyncClient, db_session: AsyncSession, mail: list[dict[str, Any]]
) -> None:
    await _set(api_client, mail)
    db_session.add(TeamUser(username="second", display_name="Second", is_admin=True,
                            password_hash=hash_password(NEW)))
    await db_session.commit()
    api_client.cookies.clear()
    await api_client.post("/api/auth/login", json={"username": "second", "password": NEW})
    assert (await api_client.get("/api/auth/me")).json()["main_admin"] is False
    assert (await api_client.get(URL)).status_code == 403
    body = {"password": NEW, "email": "second@example.com"}
    assert (await api_client.post(URL, json=body)).status_code == 403
    assert (await api_client.post(f"{URL}/confirm", json={"code": "123456"})).status_code == 403
    # Their own password works as before: no email code.
    r = await api_client.post(
        "/api/auth/password", json={"current_password": NEW, "new_password": "second-pass-9"})
    assert r.json() == {"status": "ok"} and mail == []


async def test_a_failed_email_changes_nothing(
    api_client: AsyncClient, db_session: AsyncSession, mail: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _set(api_client, mail)
    monkeypatch.setattr(account_email, "send_email", AsyncMock(side_effect=OSError("down")))
    body = {"current_password": _pw(), "new_password": NEW}
    assert (await api_client.post("/api/auth/password", json=body)).status_code == 502
    monkeypatch.setattr(get_settings(), "SMTP_HOST", "")
    assert (await api_client.post("/api/auth/password", json=body)).status_code == 503
    assert await _login(api_client) == 200
    actions = (await db_session.scalars(select(AuditLog.action))).all()
    assert "Set the recovery email" in actions and "Changed their password" not in actions


def test_masked() -> None:
    assert recovery.masked("rudra@bda.in") == "ru•••@bda.in"
    assert recovery.masked("ab@x.co") == "a•••@x.co" and recovery.masked("") == ""
