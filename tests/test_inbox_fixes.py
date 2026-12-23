"""Live Inbox fixes from the end-to-end test: the list never drops open chats, "Needs reply"
when the bot steps back, delete/notes permissions, quiet loads, and the live connection's
access checks."""

import time
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes import inbox as inbox_routes
from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.notification import Notification
from app.models.project import Project
from app.services.chat_routing import waiting_since, waiting_since_many

PW = "secret-password"


async def _login(client: AsyncClient, username: str, password: str = PW) -> None:
    await client.post("/api/auth/logout")
    resp = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200


async def _admin(client: AsyncClient) -> None:
    s = get_settings()
    await _login(client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)


async def _setup(client: AsyncClient, db: AsyncSession) -> tuple[Project, int]:
    project = Project(name="Brand", ai_enabled=False)
    db.add(project)
    await db.commit()
    client.headers["X-Project-Id"] = str(project.id)
    await _admin(client)
    made = await client.post("/api/team", json={
        "username": "ravi", "display_name": "Ravi", "password": PW,
        "project_ids": [project.id],
    })
    assert made.status_code == 201
    return project, made.json()["id"]


def _chat(db: AsyncSession, project: Project, sid: str, at: int, status: str = "open") -> None:
    db.add(Lead(project_id=project.id, subscriber_id=sid, channel="web", first_name=sid,
                conversation_status=status, last_inbound_at=at))
    db.add(Message(project_id=project.id, subscriber_id=sid, role="lead", text=f"hi {sid}",
                   created_at_ms=at))


async def test_open_chats_never_drop_off_the_list(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project, _ = await _setup(api_client, db_session)
    monkeypatch.setattr(inbox_routes, "MAX_CLOSED_THREADS", 2)
    for i in range(5):
        _chat(db_session, project, f"web:closed{i}", 5000 + i, status="closed")
    for i in range(3):
        _chat(db_session, project, f"web:old-open{i}", 100 + i)  # older than every closed one
    await db_session.commit()

    threads = (await api_client.get("/api/inbox/threads")).json()
    subs = [t["subscriber_id"] for t in threads]
    assert {"web:old-open0", "web:old-open1", "web:old-open2"} <= set(subs)
    assert sum(1 for t in threads if t["conversation_status"] == "closed") == 2
    assert subs[:2] == ["web:closed4", "web:closed3"]  # newest activity first
    first = next(t for t in threads if t["subscriber_id"] == "web:old-open0")
    assert first["last_message"] == "hi web:old-open0"
    assert first["waiting_since_ms"] == 100  # bot off: the customer waits for a person


async def test_only_the_changed_chats_can_be_asked_for(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, _ = await _setup(api_client, db_session)
    for i in range(3):
        _chat(db_session, project, f"web:{i}", 100 + i, status="closed" if i == 2 else "open")
    other = Project(name="Other")
    db_session.add(other)
    await db_session.flush()
    _chat(db_session, other, "web:theirs", 500)
    await db_session.commit()

    async def asked(*ids: str) -> list[dict]:
        res = await api_client.get("/api/inbox/threads", params={"ids": list(ids)})
        assert res.status_code == 200
        return res.json()

    whole = {t["subscriber_id"]: t for t in (await api_client.get("/api/inbox/threads")).json()}
    part = await asked("web:2", "web:0", "web:gone", "web:theirs")
    assert [t["subscriber_id"] for t in part] == ["web:2", "web:0"]
    clock = {"wait_clock_ms", "wait_paused_ms", "window_remaining_ms"}  # these keep counting
    for t in part:
        same = whole[t["subscriber_id"]]
        assert {k: v for k, v in t.items() if k not in clock} == {
            k: v for k, v in same.items() if k not in clock
        }
    too_many = await api_client.get("/api/inbox/threads", params={"ids": ["x"] * 51})
    assert too_many.status_code == 422


async def test_batched_wait_times_match_the_single_check(db_session: AsyncSession) -> None:
    project = Project(name="Brand", ai_enabled=False)
    db_session.add(project)
    await db_session.commit()
    _chat(db_session, project, "web:a", 10)  # waiting since 10
    _chat(db_session, project, "web:b", 20)
    db_session.add(Message(project_id=project.id, subscriber_id="web:b", role="agent",
                           text="done", created_at_ms=30))  # answered: not waiting
    _chat(db_session, project, "web:c", 40)
    db_session.add(Message(project_id=project.id, subscriber_id="web:c", role="agent",
                           text="hi", created_at_ms=50))
    db_session.add(Message(project_id=project.id, subscriber_id="web:c", role="lead",
                           text="and?", created_at_ms=60))  # waiting again since 60
    db_session.add(Message(project_id=project.id, subscriber_id="web:c", role="lead",
                           text="hello?", created_at_ms=70))
    _chat(db_session, project, "web:d", 80, status="closed")
    await db_session.commit()

    leads = list((await db_session.scalars(select(Lead))).all())
    many = await waiting_since_many(db_session, project, leads, 1000)
    assert many == {"web:a": 10, "web:c": 60}
    for lead in leads:
        assert many.get(lead.subscriber_id) == await waiting_since(db_session, project, lead, 1000)


async def test_customer_writing_while_the_bot_stands_back_needs_a_reply(
    db_session: AsyncSession, fake_redis: Any
) -> None:
    from app.services.bot.respond import run_bot

    now = int(time.time() * 1000)
    project = Project(name="Brand", ai_enabled=True)
    db_session.add(project)
    await db_session.commit()
    lead = Lead(project_id=project.id, subscriber_id="web:x", channel="web",
                bot_paused_at=now - 60_000)  # a teammate replied a minute ago
    db_session.add(lead)
    await db_session.commit()
    await run_bot(db_session, project, lead, "any update?", now)
    assert lead.needs_human is True

    project.ai_enabled = False  # bot switched off: every message needs a person
    lead.needs_human = False
    lead.bot_paused_at = None
    await db_session.commit()
    await run_bot(db_session, project, lead, "hello?", now)
    assert lead.needs_human is True


async def test_only_an_admin_deletes_a_conversation(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, _ = await _setup(api_client, db_session)
    _chat(db_session, project, "web:spam", 100)
    db_session.add(Notification(project_id=project.id, username="admin", kind="mention",
                                subscriber_id="web:spam", title="x", created_at_ms=1))
    await db_session.commit()

    await _login(api_client, "ravi")
    resp = await api_client.delete("/api/inbox/threads/web:spam")
    assert resp.status_code == 403 and "admin" in resp.json()["detail"]

    await _admin(api_client)
    assert (await api_client.delete("/api/inbox/threads/web:spam")).status_code == 204
    assert (await db_session.scalars(select(Notification))).all() == []


async def test_a_note_is_deleted_by_its_author_or_an_admin(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, _ = await _setup(api_client, db_session)
    _chat(db_session, project, "web:n", 100)
    await db_session.commit()

    admin_note = (await api_client.post(
        "/api/inbox/threads/web:n/notes", json={"text": "admin's note"}
    )).json()
    await _login(api_client, "ravi")
    ravi_note = (await api_client.post(
        "/api/inbox/threads/web:n/notes", json={"text": "ravi's note"}
    )).json()

    assert (await api_client.delete(
        f"/api/inbox/threads/web:n/notes/{admin_note['id']}"
    )).status_code == 403
    assert (await api_client.delete(
        f"/api/inbox/threads/web:n/notes/{ravi_note['id']}"
    )).status_code == 200
    await _admin(api_client)
    assert (await api_client.delete(
        f"/api/inbox/threads/web:n/notes/{admin_note['id']}"
    )).status_code == 200
    assert (await api_client.delete("/api/inbox/threads/web:n/notes/nope")).status_code == 404


async def test_typing_and_viewing_need_a_real_chat(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _setup(api_client, db_session)
    assert (await api_client.post("/api/inbox/threads/web:ghost/typing")).status_code == 404
    assert (await api_client.post("/api/inbox/threads/web:ghost/viewing")).status_code == 404


async def test_background_tab_loads_a_chat_without_marking_it_seen(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, _ = await _setup(api_client, db_session)
    _chat(db_session, project, "web:s", 100)
    await db_session.commit()

    assert (await api_client.get("/api/inbox/threads/web:s?seen=false")).status_code == 200
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "web:s"))
    assert lead is not None
    await db_session.refresh(lead)
    assert "agent_seen_at_ms" not in (lead.metadata_json or {})

    await api_client.get("/api/inbox/threads/web:s")
    await db_session.refresh(lead)
    assert (lead.metadata_json or {}).get("agent_seen_at_ms")


async def test_live_connection_follows_password_changes_and_access(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project, ravi_id = await _setup(api_client, db_session)

    class _Session:
        async def __aenter__(self) -> AsyncSession:
            return db_session

        async def __aexit__(self, *_: Any) -> None:
            return None

    monkeypatch.setattr(inbox_routes, "AsyncSessionLocal", _Session)
    await _login(api_client, "ravi")
    cookie = api_client.cookies.get("instaflow_session")
    assert cookie
    assert await inbox_routes._ws_access(cookie, project.id) is None
    assert await inbox_routes._ws_access(cookie, project.id + 99) == 4404
    assert await inbox_routes._ws_access("forged", project.id) == 4401

    other = Project(name="Other")
    db_session.add(other)
    await db_session.commit()
    assert await inbox_routes._ws_access(cookie, other.id) == 4403  # not their project

    await _admin(api_client)
    changed = await api_client.patch(f"/api/team/{ravi_id}", json={"password": "new-password-1"})
    assert changed.status_code == 200
    assert await inbox_routes._ws_access(cookie, project.id) == 4401  # old session is over


async def test_priority_star_shows_in_the_list_and_the_chat(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, _ = await _setup(api_client, db_session)
    _chat(db_session, project, "web:vip", 100)
    await db_session.commit()

    on = await api_client.patch("/api/inbox/threads/web:vip", json={"priority": True})
    assert on.status_code == 200 and on.json()["priority"] is True
    listed = {t["subscriber_id"]: t for t in (await api_client.get("/api/inbox/threads")).json()}
    assert listed["web:vip"]["priority"] is True
    detail = (await api_client.get("/api/inbox/threads/web:vip")).json()
    assert detail["lead"]["priority"] is True

    # Changing something else leaves the star alone; unstarring removes it.
    await api_client.patch("/api/inbox/threads/web:vip", json={"stage": "Opener"})
    assert (await api_client.get("/api/inbox/threads/web:vip")).json()["lead"]["priority"] is True
    off = await api_client.patch("/api/inbox/threads/web:vip", json={"priority": False})
    assert off.json()["priority"] is False
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "web:vip"))
    assert lead is not None
    await db_session.refresh(lead)
    assert "priority" not in (lead.metadata_json or {})


async def test_only_the_writer_edits_a_note_and_new_mentions_are_told(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project, _ = await _setup(api_client, db_session)
    _chat(db_session, project, "web:e", 100)
    await db_session.commit()

    await _login(api_client, "ravi")
    note = (await api_client.post(
        "/api/inbox/threads/web:e/notes", json={"text": "refund approvd"}
    )).json()
    url = f"/api/inbox/threads/web:e/notes/{note['id']}"

    edited = await api_client.patch(url, json={"text": "refund approved, @admin please check"})
    assert edited.status_code == 200
    body = edited.json()
    assert body["text"] == "refund approved, @admin please check"
    assert body["edited_at_ms"] and body["mentions"] == ["admin"]
    assert body["created_at_ms"] == note["created_at_ms"]
    bell = (await db_session.scalars(select(Notification))).all()
    assert [n.username for n in bell] == ["admin"]

    assert (await api_client.patch(url, json={"text": "  "})).status_code == 400
    assert (await api_client.patch(
        "/api/inbox/threads/web:e/notes/nope", json={"text": "x"}
    )).status_code == 404

    await _admin(api_client)  # even an admin can't rewrite someone else's words
    refused = await api_client.patch(url, json={"text": "changed by admin"})
    assert refused.status_code == 403
    notes = (await api_client.get("/api/inbox/threads/web:e")).json()["lead"]["notes"]
    assert notes[0]["text"] == "refund approved, @admin please check"
