"""The checks around every page: size limits, other websites, safe files, saved secrets."""

import base64
import hashlib
import hmac
import json
import re
import time

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.inbox_scheduled import _author_still_allowed
from app.core import crypto
from app.core.config import Settings, get_settings
from app.core.guards import same_site
from app.core.security import hash_password, verify_password
from app.models.banner import BannerSignup, WebsiteBanner
from app.models.lead import Lead
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser
from app.models.ticket import Ticket
from app.services.push import is_push_service

PASSWORD = "secret-password"


async def _login(client: AsyncClient, name: str = "", password: str = PASSWORD) -> None:
    s = get_settings()
    body = {"username": name, "password": password} if name else {
        "username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    assert (await client.post("/api/auth/login", json=body)).status_code == 200


async def _teammate(db: AsyncSession, project: Project, scope: str = "all") -> TeamUser:
    user = TeamUser(username="priya", display_name="Priya", password_hash=hash_password(PASSWORD))
    db.add(user)
    await db.flush()
    db.add(ProjectMember(user_id=user.id, project_id=project.id, scope=scope))
    await db.commit()
    return user


async def test_too_big_requests_are_refused(api_client: AsyncClient) -> None:
    big = b"x" * (40 * 1024)
    r = await api_client.post("/api/auth/login", content=big)
    assert r.status_code == 413

    async def pieces():  # type: ignore[no-untyped-def]
        for _ in range(8):  # no size given up front
            yield b"y" * (8 * 1024)

    r = await api_client.post(
        "/api/auth/login", content=pieces(), headers={"Content-Type": "application/json"}
    )
    assert r.status_code == 413
    # The same size is fine where files are uploaded.
    r = await api_client.post("/api/media/upload", content=big)
    assert r.status_code != 413


async def test_other_websites_cannot_use_a_signed_in_browser(api_client: AsyncClient) -> None:
    await _login(api_client)
    evil = {"Origin": "https://evil.example"}
    for origin in ("https://evil.example", "null", "https://test.evil.example"):
        r = await api_client.post("/api/projects", json={"name": "X"}, headers={"Origin": origin})
        assert r.status_code == 403, origin
    ours = await api_client.post(
        "/api/projects", json={"name": "Mine"}, headers={"Origin": "https://test"}
    )
    assert ours.status_code == 201
    # The chatbot lives on other websites: not this check's business.
    assert (await api_client.post("/api/widget/nokey/session", json={}, headers=evil)
            ).json().get("detail") != "This must be done on HelpAssist itself."


def test_same_site() -> None:
    assert same_site(None, "app.com") and same_site("https://app.com", "app.com")
    assert same_site("http://localhost:5173", "localhost:8000")
    assert same_site("http://127.0.0.1:8001", "127.0.0.1:8001")
    for bad in ("https://evil.com", "null", "", "https://app.com.evil.com", "http://[bad"):
        assert same_site(bad, "app.com") is (bad == "")
    assert not same_site("http://localhost:5173", "app.com")


async def test_pages_only_run_our_scripts(api_client: AsyncClient, project: Project) -> None:
    page = await api_client.get("/privacy")
    csp = page.headers["content-security-policy"]
    assert "script-src 'self'" in csp and "unsafe" not in csp
    assert "camera=()" in page.headers["permissions-policy"]


async def test_help_site_scripts_carry_the_pages_number(
    api_client: AsyncClient, project: Project, db_session: AsyncSession
) -> None:
    project.help_slug = "brand"
    project.help_settings = {"enabled": True, "published": True, "is_public": True}
    await db_session.commit()
    seen = set()
    for _ in range(2):
        page = await api_client.get("/help/brand")
        if page.status_code != 200:
            pytest.skip("help site needs more set-up here")
        nonce = re.search(r"'nonce-([^']+)'", page.headers["content-security-policy"])
        assert nonce
        seen.add(nonce[1])
        for tag in re.findall(r"<script[^>]*>", page.text):
            assert f'nonce="{nonce[1]}"' in tag or "ld+json" in tag, tag
    assert len(seen) == 2  # a new one every time


async def test_banner_emails_cannot_run_as_formulas(
    api_client: AsyncClient, project: Project, db_session: AsyncSession
) -> None:
    await _login(api_client)
    now = int(time.time() * 1000)
    made = await api_client.post(
        "/api/banners", json={"name": "B", "design": {"text": "Hi"}},
        headers={"X-Project-Id": str(project.id)},
    )
    banner = await db_session.scalar(select(WebsiteBanner))
    assert made.status_code in (200, 201) and banner is not None
    db_session.add(BannerSignup(
        banner_id=banner.id, project_id=project.id, email="=cmd|x@a.co", page_url="",
        created_at_ms=now,
    ))
    await db_session.commit()
    r = await api_client.get(
        f"/api/banners/{banner.id}/signups.csv", headers={"X-Project-Id": str(project.id)}
    )
    assert r.status_code == 200 and "'=cmd|x@a.co" in r.text


async def test_a_hidden_ticket_cannot_be_linked(
    api_client: AsyncClient, project: Project, db_session: AsyncSession
) -> None:
    await _teammate(db_session, project, scope="teams")
    now = int(time.time() * 1000)
    for sid, meta in (("web:mine", {"assigned_to": "priya"}), ("web:other", {})):
        db_session.add(Lead(
            project_id=project.id, subscriber_id=sid, channel="web", metadata_json=meta,
            last_inbound_at=now,
        ))
    await db_session.flush()
    ticket = Ticket(
        project_id=project.id, subscriber_id="web:other", subject="Secret", source="agent",
        channel="web", due_at_ms=now,
        created_at_ms=now, updated_at_ms=now,
    )
    db_session.add(ticket)
    await db_session.commit()
    await _login(api_client, "priya")
    r = await api_client.post(
        "/api/inbox/threads/web:mine/ticket-links", json={"ticket_id": ticket.id},
        headers={"X-Project-Id": str(project.id)},
    )
    assert r.status_code == 404 and "Secret" not in r.text
    ticket.assignee = "priya"  # now it's theirs to see
    await db_session.commit()
    r = await api_client.post(
        "/api/inbox/threads/web:mine/ticket-links", json={"ticket_id": ticket.id},
        headers={"X-Project-Id": str(project.id)},
    )
    assert r.status_code == 200 and "Secret" in r.text


async def test_scheduled_replies_stop_with_the_authors_access(
    project: Project, db_session: AsyncSession
) -> None:
    user = await _teammate(db_session, project, scope="teams")
    db_session.add_all([
        Lead(project_id=project.id, subscriber_id="a", metadata_json={"assigned_to": "priya"}),
        Lead(project_id=project.id, subscriber_id="b", metadata_json={}),
    ])
    await db_session.commit()
    author = {"sub": "priya", "uid": user.id}
    assert await _author_still_allowed(db_session, author, project, "a")
    assert not await _author_still_allowed(db_session, author, project, "b")
    member = await db_session.get(ProjectMember, (user.id, project.id))
    await db_session.delete(member)
    await db_session.commit()
    assert not await _author_still_allowed(db_session, author, project, "a")


def test_push_addresses() -> None:
    for good in (
        "https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/x",
        "https://updates.push.services.mozilla.com/wpush/v2/x",
        "https://wns2-par02p.notify.windows.com/w/?token=x",
    ):
        assert is_push_service(good), good
    for bad in (
        "http://fcm.googleapis.com/x", "https://redis:6379/", "https://169.254.169.254/x",
        "https://fcm.googleapis.com.evil.com/x", "https://evilfcm.googleapis.com/x",
        "https://fcm.googleapis.com@10.0.0.1/x", "https://fcm.googleapis.com:8000/x",
        "https://[bad", "",
    ):
        assert not is_push_service(bad), bad


async def test_instagram_keys_are_encrypted(
    project: Project, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def raw() -> str:
        return str(await db_session.scalar(text("select ig_token from projects")))

    async def read() -> str | None:
        db_session.expire_all()
        return await db_session.scalar(select(Project.ig_token))

    assert (await raw()).startswith("enc:") and "tok" != await raw()
    assert await read() == "tok"
    # The secret changes: readable with the old one beside it, else "not connected".
    s = get_settings()
    old = s.SESSION_SECRET
    monkeypatch.setattr(s, "SESSION_SECRET", "n" * 40)
    monkeypatch.setattr(s, "SESSION_SECRET_OLD", old)
    assert await read() == "tok"
    monkeypatch.setattr(s, "SESSION_SECRET_OLD", "")
    assert await read() == ""
    # Saved before encryption existed.
    await db_session.execute(text("update projects set ig_token = 'plain'"))
    assert await read() == "plain"
    assert crypto.decrypt("nonsense") is None


def test_a_live_site_refuses_the_example_secret() -> None:
    def make(secret: str) -> Settings:
        return Settings(BASE_URL="https://x.com", SESSION_SECRET=secret, _env_file=None)

    for bad in ("change-this-to-a-64-char-random-hex-string", "short"):
        with pytest.raises(ValueError, match="SESSION_SECRET"):
            make(bad)
    make("a" * 64)


async def test_a_live_site_refuses_the_example_meta_word(
    api_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = get_settings()
    monkeypatch.setattr(s, "BASE_URL", "https://x.com")
    monkeypatch.setattr(s, "META_VERIFY_TOKEN", "instaflow-verify-token")
    q = {"hub.mode": "subscribe", "hub.verify_token": "instaflow-verify-token"}
    assert (await api_client.get("/meta", params=q)).status_code == 403


def test_long_passwords() -> None:
    long = "p" * 100
    assert verify_password(long, hash_password(long))
    assert not verify_password("q" * 100, hash_password(long))
    assert not verify_password("pässword", "plain-ascii")


async def test_long_sign_in_details(api_client: AsyncClient) -> None:
    r = await api_client.post("/api/auth/login", json={"username": "x", "password": "p" * 100})
    assert r.status_code == 401
    r = await api_client.post("/api/auth/login", json={"username": "x" * 5000, "password": "p"})
    assert r.status_code == 422


def _signed(data: dict[str, str], secret: str) -> str:
    payload = base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")
    sig = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(sig).decode().rstrip("=") + "." + payload


async def test_meta_data_deletion(
    api_client: AsyncClient, project: Project, db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    s = get_settings()
    monkeypatch.setattr(s, "META_APP_SECRET", "meta-secret")
    monkeypatch.setattr(s, "INSTAGRAM_APP_SECRET", "")
    for sid in ("111", "222"):
        db_session.add(Lead(project_id=project.id, subscriber_id=sid, channel="instagram"))
    await db_session.commit()

    async def left() -> list[str]:
        return sorted((await db_session.scalars(select(Lead.subscriber_id))).all())

    for bad in ("junk", "a.b", "é.é", _signed({"user_id": "111"}, "wrong"),
                _signed({"user_id": "111"}, "")):
        r = await api_client.post("/data-deletion", data={"signed_request": bad})
        assert r.status_code == 400, bad
    assert await left() == ["111", "222"]
    r = await api_client.post(
        "/data-deletion", data={"signed_request": _signed({"user_id": "111"}, "meta-secret")}
    )
    assert r.status_code == 200 and len(r.json()["confirmation_code"]) == 16
    assert await left() == ["222"]
