"""Away mode, unread counts on every device, older-message pages, merging chats and linking
chats to tickets."""

import asyncio
import time

import fakeredis.aioredis
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.inbox_read import TicketLink
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser
from app.services import tickets as ticket_svc
from app.services.chat_routing import run_chat_routing
from app.services.tickets import mark_online, online_usernames, set_away, team_online

PW = "secret-password"
NOW = 10_000_000_000
MIN = 60_000


async def _login(client: AsyncClient, username: str, password: str = PW) -> None:
    await client.post("/api/auth/logout")
    resp = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200


async def _admin(client: AsyncClient) -> None:
    s = get_settings()
    await _login(client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)


async def _setup(client: AsyncClient, db: AsyncSession) -> Project:
    project = Project(name="Brand", ai_enabled=False)
    db.add(project)
    await db.commit()
    client.headers["X-Project-Id"] = str(project.id)
    await _admin(client)
    made = await client.post("/api/team", json={
        "username": "ravi", "display_name": "Ravi", "password": PW, "project_ids": [project.id],
    })
    assert made.status_code == 201
    return project


def _msg(db: AsyncSession, project: Project, sid: str, at: int, role: str = "lead") -> None:
    db.add(Message(project_id=project.id, subscriber_id=sid, role=role, text=f"{role} {at}",
                   created_at_ms=at))


# ---------------------------------------------------------------- Away mode

async def test_away_switch_is_shown_and_leaves_you_offline(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = await _setup(api_client, db_session)
    await mark_online(project.id, "ravi|c1")
    assert await online_usernames(project.id) == {"ravi"}

    await _login(api_client, "ravi")
    assert (await api_client.get("/api/inbox/away")).json()["away"] is False
    put = await api_client.put("/api/inbox/away", json={"away": True})
    assert put.status_code == 200 and put.json()["since_ms"]
    assert (await api_client.get("/api/inbox/away")).json()["away"] is True
    team = {m["username"]: m for m in (await api_client.get("/api/inbox/team")).json()}
    assert team["ravi"]["away"] is True and team[get_settings().ADMIN_USERNAME]["away"] is False
    # Away: not "online" for the website or for handing out chats.
    assert await online_usernames(project.id) == set()
    assert await team_online(project.id) is False

    await api_client.put("/api/inbox/away", json={"away": False})
    assert await online_usernames(project.id) == {"ravi"}


async def test_chats_skip_away_teammates_and_move_off_them(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    shop = Project(name="Shop", ai_enabled=False, ticket_settings={"auto_assign": True})
    db_session.add(shop)
    await db_session.commit()
    for name in ("alice", "bob"):
        user = TeamUser(username=name, display_name=name.title(), password_hash="x")
        db_session.add(user)
        await db_session.flush()
        db_session.add(ProjectMember(user_id=user.id, project_id=shop.id))
        await mark_online(shop.id, f"{name}|conn")
    db_session.add(Lead(project_id=shop.id, subscriber_id="web:new", channel="web"))
    db_session.add(Lead(project_id=shop.id, subscriber_id="web:hers", channel="web",
                        metadata_json={"assigned_to": "alice"}))
    _msg(db_session, shop, "web:new", NOW - MIN)
    _msg(db_session, shop, "web:hers", NOW - MIN)
    await db_session.commit()

    await set_away("alice", True)
    got = await run_chat_routing(db_session, NOW)
    assert got["assigned"] == 2
    leads = {
        ld.subscriber_id: ld
        for ld in (await db_session.scalars(select(Lead).where(Lead.project_id == shop.id))).all()
    }
    for ld in leads.values():
        await db_session.refresh(ld)
    assert leads["web:new"].metadata_json["assigned_to"] == "bob"
    # Alice went away with a customer waiting on her: it moves to someone available.
    assert leads["web:hers"].metadata_json["assigned_to"] == "bob"
    assert leads["web:hers"].metadata_json["reassigned_from"] == "alice"


# ---------------------------------------------------------------- unread on every device

async def test_unread_counts_are_per_person_and_shared_across_devices(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = await _setup(api_client, db_session)
    db_session.add(Lead(project_id=project.id, subscriber_id="web:u", channel="web",
                        last_inbound_at=5))
    for at in (100, 200, 300):
        _msg(db_session, project, "web:u", at)
    _msg(db_session, project, "web:u", 400, role="bot")  # only customer messages count
    await db_session.commit()

    async def unread() -> int:
        rows = (await api_client.get("/api/inbox/threads")).json()
        return next(t for t in rows if t["subscriber_id"] == "web:u")["unread_count"]

    assert await unread() == 3  # admin
    await _login(api_client, "ravi")
    assert await unread() == 3
    await api_client.get("/api/inbox/threads/web:u?seen=false")  # background tab: still unread
    assert await unread() == 3
    await api_client.get("/api/inbox/threads/web:u")  # Ravi reads it (on any device)
    assert await unread() == 0

    _msg(db_session, project, "web:u", int(time.time() * 1000) + 5)
    await db_session.commit()
    assert await unread() == 1
    await asyncio.sleep(0.02)
    await api_client.post("/api/inbox/threads/web:u/seen")
    assert await unread() == 0
    await _admin(api_client)
    assert await unread() == 4  # the admin hasn't read any of it


async def test_a_chat_can_be_marked_unread_and_read_for_yourself_only(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = await _setup(api_client, db_session)
    for sub in ("web:u", "web:silent"):
        db_session.add(Lead(project_id=project.id, subscriber_id=sub, channel="web",
                            last_inbound_at=5))
    for at in (100, 200):
        _msg(db_session, project, "web:u", at)
    _msg(db_session, project, "web:u", 300, role="bot")
    _msg(db_session, project, "web:silent", 300, role="bot")
    await db_session.commit()

    async def count() -> int:
        rows = (await api_client.get("/api/inbox/threads")).json()
        return next(t for t in rows if t["subscriber_id"] == "web:u")["unread_count"]

    async def mark(unread: bool, sub: str = "web:u") -> int:
        res = await api_client.post(f"/api/inbox/threads/{sub}/unread", json={"unread": unread})
        assert res.status_code == 200
        return res.json()["unread_count"]

    assert await mark(False) == await count() == 0
    chat = (await api_client.get("/api/inbox/threads/web:u?seen=false")).json()
    assert not chat["lead"].get("agent_seen_at_ms")  # the visitor isn't told it was seen
    assert await mark(True) == await count() == 1  # their last message is new again
    assert await mark(True, "web:silent") == 0  # nothing from the customer to read
    await _login(api_client, "ravi")
    assert await count() == 2  # someone else's marks don't change
    res = await api_client.post("/api/inbox/threads/web:nobody/unread", json={"unread": True})
    assert res.status_code == 404


# ---------------------------------------------------------------- older messages

async def test_long_chats_load_in_pages(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = await _setup(api_client, db_session)
    db_session.add(Lead(project_id=project.id, subscriber_id="web:long", channel="web"))
    for at in range(1, 8):
        _msg(db_session, project, "web:long", at, role="lead" if at % 2 else "agent")
    await db_session.commit()

    first = (await api_client.get("/api/inbox/threads/web:long?limit=3")).json()
    assert [m["created_at_ms"] for m in first["messages"]] == [5, 6, 7]
    assert first["has_more"] is True
    assert first["lead"]["first_reply_at"] == 2  # from the whole chat, not just this page
    older = (await api_client.get(
        f"/api/inbox/threads/web:long?limit=3&before_id={first['messages'][0]['id']}"
    )).json()
    assert [m["created_at_ms"] for m in older["messages"]] == [2, 3, 4]
    last = (await api_client.get(
        f"/api/inbox/threads/web:long?limit=3&before_id={older['messages'][0]['id']}"
    )).json()
    assert [m["created_at_ms"] for m in last["messages"]] == [1]
    assert last["has_more"] is False


# ---------------------------------------------------------------- merge

async def test_merging_a_chat_moves_its_history_for_the_team_only(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = await _setup(api_client, db_session)
    db_session.add(Lead(project_id=project.id, subscriber_id="web:main", channel="web",
                        first_name="Asha", metadata_json={"notes": [
                            {"id": "n1", "author": "Team", "text": "main note", "created_at_ms": 50}
                        ]}))
    db_session.add(Lead(project_id=project.id, subscriber_id="web:dup", channel="web",
                        first_name="Asha", metadata_json={"notes": [
                            {"id": "n2", "author": "Team", "text": "dup note", "created_at_ms": 60}
                        ]}))
    db_session.add(LeadTag(project_id=project.id, subscriber_id="web:dup", tag="refund"))
    _msg(db_session, project, "web:main", 10)
    _msg(db_session, project, "web:dup", 20)
    await db_session.commit()
    dup = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "web:dup"))
    assert dup is not None
    ticket = await ticket_svc.create_ticket(
        db_session, project, dup, subject="broken", source="agent", actor="agent:admin", at_ms=NOW
    )

    res = await api_client.post("/api/inbox/threads/web:main/merge",
                                json={"from_subscriber_id": "web:dup"})
    assert res.status_code == 200
    main = (await api_client.get("/api/inbox/threads/web:main")).json()
    assert [(m["created_at_ms"], m["merged_from"]) for m in main["messages"]] == [
        (10, None), (20, "web:dup"),
    ]
    assert main["lead"]["merged_from"] == [{"subscriber_id": "web:dup", "name": "Asha"}]
    assert [n["text"] for n in main["lead"]["notes"]] == ["dup note", "main note"]
    assert "refund" in main["lead"]["tags"]
    assert [t["id"] for t in main["lead"]["linked_tickets"]] == [ticket.id]

    other = (await api_client.get("/api/inbox/threads/web:dup")).json()
    assert other["lead"]["merged_into"] == "web:main"
    assert other["lead"]["conversation_status"] == "closed"
    # The customer's own chat keeps only its own messages.
    assert [m["created_at_ms"] for m in other["messages"]] == [20]

    again = await api_client.post("/api/inbox/threads/web:main/merge",
                                  json={"from_subscriber_id": "web:dup"})
    assert again.status_code == 400
    self_merge = await api_client.post("/api/inbox/threads/web:main/merge",
                                       json={"from_subscriber_id": "web:main"})
    assert self_merge.status_code == 400


# ---------------------------------------------------------------- link to a ticket

async def test_link_a_chat_to_another_chats_ticket(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = await _setup(api_client, db_session)
    first = Lead(project_id=project.id, subscriber_id="web:first", channel="web", first_name="Ana")
    db_session.add(first)
    db_session.add(Lead(project_id=project.id, subscriber_id="web:second", channel="web",
                        first_name="Ben"))
    await db_session.commit()
    ticket = await ticket_svc.create_ticket(
        db_session, project, first, subject="site down", source="agent", actor="agent:admin",
        at_ms=NOW,
    )

    own = await api_client.post("/api/inbox/threads/web:first/ticket-links",
                                json={"ticket_id": ticket.id})
    assert own.status_code == 400
    assert (await api_client.post("/api/inbox/threads/web:second/ticket-links",
                                  json={"ticket_id": 99999})).status_code == 404
    linked = await api_client.post("/api/inbox/threads/web:second/ticket-links",
                                   json={"ticket_id": ticket.id})
    assert linked.status_code == 200 and [t["id"] for t in linked.json()] == [ticket.id]
    # Linking twice keeps one link.
    await api_client.post(
        "/api/inbox/threads/web:second/ticket-links", json={"ticket_id": ticket.id}
    )
    assert len((await db_session.scalars(select(TicketLink))).all()) == 1

    info = (await api_client.get(f"/api/tickets/{ticket.id}/insights")).json()
    assert info["linked_chats"][0]["subscriber_id"] == "web:second"
    assert info["linked_chats"][0]["name"] == "Ben"
    detail = (await api_client.get(f"/api/tickets/{ticket.id}")).json()
    assert [c["name"] for c in detail["linked_chats"]] == ["Ben"]

    gone = await api_client.delete(f"/api/inbox/threads/web:second/ticket-links/{ticket.id}")
    assert gone.status_code == 200 and gone.json() == []
