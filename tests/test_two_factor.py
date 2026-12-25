"""The phone code at sign-in, signing out for real, and the Activity list."""

import time

import fakeredis.aioredis
import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import hash_password
from app.models.audit import AuditLog
from app.models.project import Project
from app.models.team import TeamUser
from app.services import audit, two_factor

COOKIE = "instaflow_session"
PASSWORD = "secret-password"


def _admin() -> dict[str, str]:
    s = get_settings()
    return {"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}


async def _priya(db: AsyncSession) -> dict[str, str]:
    db.add(TeamUser(username="priya", display_name="Priya", password_hash=hash_password(PASSWORD)))
    await db.commit()
    return {"username": "priya", "password": PASSWORD}


def _code(secret: str, ahead: int = 0) -> str:
    return two_factor.code_at(secret, int(time.time()) // 30 + ahead)


async def _turn_on(client: AsyncClient, who: dict[str, str]) -> tuple[str, list[str]]:
    assert (await client.post("/api/auth/login", json=who)).status_code == 200
    r = await client.post("/api/auth/two-factor/setup", json={"password": who["password"]})
    secret = r.json()["secret"]
    assert f"secret={secret}" in r.json()["uri"]
    r = await client.post("/api/auth/two-factor/enable", json={"code": _code(secret, -1)})
    assert r.status_code == 200
    return secret, r.json()["backup_codes"]


def test_codes_match_the_standard() -> None:
    # The example numbers printed in RFC 6238 (last six digits).
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    for seconds, code in ((59, "287082"), (1111111109, "081804"), (20000000000, "353130")):
        assert two_factor.code_at(secret, seconds // 30) == code


@pytest.mark.parametrize("main_admin", [True, False])
async def test_sign_in_with_a_phone_code(
    api_client: AsyncClient, db_session: AsyncSession, main_admin: bool
) -> None:
    who = _admin() if main_admin else await _priya(db_session)
    secret, backup = await _turn_on(api_client, who)
    assert len(backup) == 8
    # Neither the key nor the backup codes can be read from the database.
    dump = str((await db_session.execute(text("select * from settings"))).all()) + str(
        (await db_session.execute(text("select * from team_users"))).all())
    assert secret not in dump and backup[0] not in dump and backup[0].replace("-", "") not in dump

    await api_client.post("/api/auth/logout")
    r = await api_client.post("/api/auth/login", json=who)
    assert r.json() == {"status": "code"} and COOKIE not in r.headers.get("set-cookie", "")
    assert (await api_client.get("/api/auth/me")).status_code == 401
    # A wrong password never says that a code is wanted.
    r = await api_client.post("/api/auth/login", json={**who, "password": "no", "code": "1"})
    assert r.status_code == 401
    assert (await api_client.post("/api/auth/login", json={**who, "code": "000"})).status_code == 400

    code = _code(secret)
    r = await api_client.post("/api/auth/login", json={**who, "code": f"{code[:3]} {code[3:]}"})
    assert r.status_code == 200 and r.json()["status"] == "ok"
    # Someone who saw the code can't use it again.
    r = await api_client.post("/api/auth/login", json={**who, "code": code})
    assert r.status_code == 400
    # A backup code works once.
    for expected in (200, 400):
        r = await api_client.post("/api/auth/login", json={**who, "code": backup[0].upper()})
        assert r.status_code == expected
    assert (await api_client.get("/api/auth/two-factor")).json() == {
        "enabled": True, "backup_left": 7}

    # Turning it off needs the password and a code.
    off = "/api/auth/two-factor/disable"
    r = await api_client.post(off, json={"password": "no", "code": backup[1]})
    assert r.status_code == 400
    r = await api_client.post(off, json={"password": who["password"], "code": "123456789"})
    assert r.status_code == 400
    r = await api_client.post(off, json={"password": who["password"], "code": backup[1]})
    assert r.status_code == 200
    r = await api_client.post("/api/auth/login", json=who)
    assert r.json()["status"] == "ok"


async def test_guessing_codes_is_locked(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    who = await _priya(db_session)
    secret, _ = await _turn_on(api_client, who)
    for i in range(10):  # each guess from another address
        await fake_redis.delete("instaflow:login-fail:user-ip:priya:127.0.0.1")
        r = await api_client.post("/api/auth/login", json={**who, "code": f"99999{i}x"})
        assert r.status_code == 400
    await fake_redis.delete("instaflow:login-fail:user-ip:priya:127.0.0.1")
    r = await api_client.post("/api/auth/login", json={**who, "code": _code(secret)})
    assert r.status_code == 429


async def test_an_admin_helps_a_teammate_who_lost_the_phone(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    who = await _priya(db_session)
    await _turn_on(api_client, who)
    uid = await db_session.scalar(select(TeamUser.id))
    assert (await api_client.post(f"/api/team/{uid}/reset-two-factor")).status_code == 403
    await api_client.post("/api/auth/login", json=_admin())
    assert (await api_client.get("/api/team")).json()[0]["two_factor"] is True
    r = await api_client.post(f"/api/team/{uid}/reset-two-factor")
    assert r.status_code == 200 and r.json()["two_factor"] is False
    assert (await api_client.post("/api/auth/login", json=who)).json()["status"] == "ok"


async def test_new_backup_codes_replace_the_old(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    who = await _priya(db_session)
    secret, old = await _turn_on(api_client, who)
    r = await api_client.post(
        "/api/auth/two-factor/backup-codes", json={"code": _code(secret)})
    new = r.json()["backup_codes"]
    assert len(new) == 8 and not set(new) & set(old)
    for code, expected in ((old[0], 400), (new[0], 200)):
        r = await api_client.post("/api/auth/login", json={**who, "code": code})
        assert r.status_code == expected


async def test_unreadable_key_never_opens_the_door(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    who = await _priya(db_session)
    secret, _ = await _turn_on(api_client, who)
    monkeypatch.setattr(get_settings(), "SESSION_SECRET", "n" * 40)
    monkeypatch.setattr(get_settings(), "SESSION_SECRET_OLD", "")
    assert (await api_client.post("/api/auth/login", json=who)).json() == {"status": "code"}
    r = await api_client.post("/api/auth/login", json={**who, "code": _code(secret)})
    assert r.status_code == 400


async def test_signing_out_ends_a_copied_cookie(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    await api_client.post("/api/auth/login", json=_admin())
    stolen = api_client.cookies[COOKIE]
    api_client.cookies.clear()
    await api_client.post("/api/auth/login", json=_admin())
    other_device = api_client.cookies[COOKIE]
    api_client.cookies.clear()

    async def works(cookie: str) -> bool:
        r = await api_client.get("/api/auth/me", headers={"Cookie": f"{COOKIE}={cookie}"})
        return r.status_code == 200

    assert await works(stolen)
    await api_client.post("/api/auth/logout", headers={"Cookie": f"{COOKIE}={stolen}"})
    # The last letter of the signature can be written in a few ways: none may work.
    letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    for letter in letters:
        assert not await works(stolen[:-1] + letter)
    assert await works(other_device)


async def test_activity_list(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    who = await _priya(db_session)
    for _ in range(5):
        await api_client.post("/api/auth/login", json={**who, "password": "wrong"})
    await api_client.post("/api/auth/login", json=_admin())
    for name in ("One", "Two"):  # settings save as you go: one line, not two
        r = await api_client.patch(f"/api/projects/{project.id}", json={"name": name})
        assert r.status_code == 200
    uid = await db_session.scalar(select(TeamUser.id))
    assert (await api_client.delete("/api/team/9999")).status_code == 404  # nothing happened
    assert (await api_client.delete(f"/api/team/{uid}")).status_code == 204
    rows = (await api_client.get("/api/audit")).json()
    admin = _admin()["username"]
    assert [(r["username"], r["action"], r["detail"]) for r in rows][0] == (
        admin, "Removed a teammate", "Priya")
    actions = [r["action"] for r in rows]
    assert actions.count("Removed a teammate") == 1
    assert "Locked for 15 minutes" in actions and "Signed in" in actions
    older = (await api_client.get("/api/audit", params={"before": rows[0]["id"]})).json()
    assert older == rows[1:]

    await audit.prune(db_session, rows[0]["at_ms"] + audit.KEEP_MS + 1000)
    assert (await db_session.scalars(select(AuditLog))).all() == []


async def test_only_the_main_admin_sees_the_activity(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    assert (await api_client.get("/api/audit")).status_code == 401
    who = await _priya(db_session)
    await api_client.post("/api/auth/login", json=who)
    assert (await api_client.get("/api/audit")).status_code == 403
    # Being made an admin isn't enough: other pages open, this list doesn't.
    user = await db_session.scalar(select(TeamUser))
    assert user is not None
    user.is_admin = True
    await db_session.commit()
    await api_client.post("/api/auth/login", json=who)
    assert (await api_client.get("/api/team")).status_code == 200
    assert (await api_client.get("/api/audit")).status_code == 403
    await api_client.post("/api/auth/login", json=_admin())
    assert (await api_client.get("/api/audit")).status_code == 200
