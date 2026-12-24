"""Several tickets changed at once from the Tickets page."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import hash_password
from app.models.handover import HandedOver
from app.models.inbox_read import TicketLink
from app.models.lead import Lead
from app.models.message import Message
from app.models.notification import Notification
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser
from app.models.ticket import Ticket, TicketEvent
from app.services import tickets as svc
from app.services.bot import ticket_flow

PW = "secret-password"


async def _login(client: AsyncClient, username: str, password: str = PW) -> None:
    await client.post("/api/auth/logout")
    resp = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200


async def _admin(client: AsyncClient) -> None:
    s = get_settings()
    await _login(client, s.ADMIN_USERNAME, s.ADMIN_PASSWORD)


async def _shop(client: AsyncClient, db: AsyncSession, chats: int = 3) -> tuple[Project, list[int]]:
    """A project with one ticket in each of its chats."""
    project = Project(name="Shop")
    db.add(project)
    await db.commit()
    client.headers["X-Project-Id"] = str(project.id)
    await _admin(client)
    leads = [
        Lead(project_id=project.id, subscriber_id=f"web:{i}", channel="web") for i in range(chats)
    ]
    db.add_all(leads)
    await db.commit()
    made = [
        await svc.create_ticket(
            db, project, lead, subject=f"Problem {i}", source="agent", actor="agent:a",
            at_ms=svc.now_ms(),
        )
        for i, lead in enumerate(leads)
    ]
    return project, [t.id for t in made]


async def _bulk(client: AsyncClient, ids: list[int], **change: Any) -> Any:
    return await client.post("/api/tickets/bulk", json={"ids": ids, **change})


async def _statuses(db: AsyncSession) -> list[str]:
    rows = await db.scalars(
        select(Ticket).order_by(Ticket.id).execution_options(populate_existing=True)
    )
    return [t.status for t in rows]


async def _bot(db: AsyncSession) -> list[str]:
    rows = await db.scalars(select(Message).where(Message.role == "bot").order_by(Message.id))
    return [m.subscriber_id for m in rows]


async def test_resolve_several_tells_each_customer_once(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, ids = await _shop(api_client, db_session)
    transport: Any = api_client._transport
    transport.app.state.arq = pool = MagicMock(enqueue_job=AsyncMock())

    done = await _bulk(api_client, ids[:2], status="resolved")
    assert done.status_code == 200 and done.json() == {"updated": 2, "skipped": []}
    assert await _statuses(db_session) == ["resolved", "resolved", "open"]
    leads = await db_session.scalars(
        select(Lead).order_by(Lead.subscriber_id).execution_options(populate_existing=True)
    )
    assert [lead.conversation_status for lead in leads] == ["closed", "closed", "open"]

    # Nobody is written to while the teammate waits: a background job does it.
    assert await _bot(db_session) == []
    name, *args = pool.enqueue_job.await_args.args
    assert name == "tell_ticket_customers_job"
    project_id, changes, status, at = args
    assert project_id == project.id and changes == [(ids[0], "open"), (ids[1], "open")]
    assert await ticket_flow.tell_customers(db_session, project, changes, status, at) == 2
    assert await _bot(db_session) == ["web:0", "web:1"]
    # A restarted job doesn't write to anyone twice.
    assert await ticket_flow.tell_customers(db_session, project, changes, status, at) == 0
    assert len(await _bot(db_session)) == 2

    # The same press again changes nothing and tells nobody.
    pool.enqueue_job.reset_mock()
    again = await _bulk(api_client, ids[:2], status="resolved")
    assert again.json() == {"updated": 0, "skipped": []}
    pool.enqueue_job.assert_not_awaited()


async def test_job_leaves_out_changed_tickets_and_survives_errors(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, ids = await _shop(api_client, db_session)
    transport: Any = api_client._transport
    transport.app.state.arq = MagicMock(enqueue_job=AsyncMock())
    await _bulk(api_client, ids, status="resolved")
    # Reopened before its turn came: that customer must not read "resolved".
    ticket = await db_session.get(Ticket, ids[0])
    assert ticket is not None
    ticket.status = "open"
    await db_session.commit()
    real = ticket_flow.deliver_bot_message
    calls = 0

    async def flaky(*args: Any, **kwargs: Any) -> bool:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("mail server down")
        return await real(*args, **kwargs)

    changes = [(i, "open") for i in ids]
    with patch.object(ticket_flow, "deliver_bot_message", flaky):
        told = await ticket_flow.tell_customers(db_session, project, changes, "resolved", 1)
    assert told == 1
    assert await _bot(db_session) == ["web:2"]


async def test_reopen_skips_a_customer_with_another_open_ticket(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, ids = await _shop(api_client, db_session, chats=2)
    await _bulk(api_client, ids, status="closed")
    lead = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "web:0"))
    assert lead is not None
    newer = await svc.create_ticket(
        db_session, project, lead, subject="New", source="agent", actor="agent:a",
        at_ms=svc.now_ms(),
    )
    done = (await _bulk(api_client, ids, status="open")).json()
    assert done["updated"] == 1
    assert done["skipped"] == [{
        "id": ids[0], "number": f"TKT-{ids[0]}", "open_number": f"TKT-{newer.id}",
    }]
    assert await _statuses(db_session) == ["closed", "open", "open"]


async def test_assign_team_and_category_ring_once(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, ids = await _shop(api_client, db_session)
    for name in ("priya", "tara"):
        made = await api_client.post("/api/team", json={
            "username": name, "display_name": name.title(), "password": PW,
            "project_ids": [project.id],
        })
        assert made.status_code == 201
    await api_client.post("/api/team", json={
        "username": "outsider", "display_name": "Out", "password": PW, "project_ids": [],
    })
    billing = (await api_client.post("/api/inbox/teams", json={
        "name": "Billing", "members": ["priya", "tara"],
    })).json()
    me = get_settings().ADMIN_USERNAME

    assert (await _bulk(api_client, ids, assignee="priya")).json()["updated"] == 3
    assert (await _bulk(api_client, ids, team_id=billing["id"])).json()["updated"] == 3
    assert (await _bulk(api_client, ids[:1], category="refund")).json()["updated"] == 1
    bells = list(await db_session.scalars(select(Notification).order_by(Notification.id)))
    assert [(b.username, b.kind, b.title, b.subscriber_id) for b in bells] == [
        ("priya", "handover_tickets", f"{me} assigned you 3 tickets", ""),
        ("priya", "team_tickets", f"{me} sent Billing 3 tickets", f"team:{billing['id']}"),
        ("tara", "team_tickets", f"{me} sent Billing 3 tickets", f"team:{billing['id']}"),
    ]
    rows = (await api_client.get("/api/tickets")).json()
    assert {t["assignee"] for t in rows} == {"priya"}
    assert {t["team_id"] for t in rows} == {billing["id"]}
    assert sorted(t["category"] for t in rows) == ["other", "other", "refund"]
    # A field that isn't sent stays as it is; null clears it.
    await _bulk(api_client, ids[:2], assignee=None)
    rows = (await api_client.get("/api/tickets")).json()
    assert [t["assignee"] for t in rows] == ["priya", None, None]
    assert {t["team_id"] for t in rows} == {billing["id"]}
    kinds = await db_session.scalars(select(TicketEvent.kind).where(TicketEvent.kind == "assigned"))
    assert len(kinds.all()) == 5

    for bad in (
        {"assignee": "outsider"}, {"assignee": "nobody"}, {"team_id": 99999},
        {"status": "gone"}, {"category": "gone"},
    ):
        assert (await _bulk(api_client, ids, **bad)).status_code == 400
    assert (await _bulk(api_client, [], status="open")).status_code == 422
    assert (await _bulk(api_client, list(range(1, 202)), status="open")).status_code == 422


async def test_only_tickets_you_can_see(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, ids = await _shop(api_client, db_session)
    other = Project(name="Other")
    db_session.add(other)
    await db_session.flush()
    lead = Lead(project_id=other.id, subscriber_id="web:x", channel="web")
    db_session.add(lead)
    await db_session.commit()
    foreign = await svc.create_ticket(
        db_session, other, lead, subject="Theirs", source="agent", actor="agent:a",
        at_ms=svc.now_ms(),
    )
    await api_client.post("/api/team", json={
        "username": "tara", "display_name": "Tara", "password": PW,
        "project_ids": [project.id], "project_scopes": {str(project.id): "teams"},
    })
    await _bulk(api_client, ids[:1], assignee="tara")
    await _login(api_client, "tara")
    done = await _bulk(api_client, [*ids, foreign.id], status="pending")
    assert done.json() == {"updated": 1, "skipped": []}
    assert await _statuses(db_session) == ["pending", "open", "open", "open"]


async def test_admin_deletes_tickets_and_only_those(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, ids = await _shop(api_client, db_session)
    other = Project(name="Other")
    db_session.add(other)
    await db_session.commit()
    lead = Lead(project_id=other.id, subscriber_id="web:x", channel="web")
    db_session.add(lead)
    await db_session.commit()
    theirs = await svc.create_ticket(
        db_session, other, lead, subject="Theirs", source="agent", actor="agent:a",
        at_ms=svc.now_ms(),
    )
    theirs_id = theirs.id
    db_session.add_all([
        HandedOver(
            project_id=project.id, subscriber_id=f"web:{i}", ticket_id=ids[i], owner="sam", at_ms=1
        )
        for i in (0, 2)
    ])
    db_session.add(TicketLink(
        project_id=project.id, subscriber_id="web:2", ticket_id=ids[0],
        linked_by="sam", created_at_ms=1
    ))
    last = await db_session.get(Ticket, ids[2])
    assert last is not None
    last.previous_ticket_id = ids[0]
    await db_session.commit()

    done = await api_client.post("/api/tickets/delete", json={"ids": [*ids[:2], theirs_id, 99999]})
    assert done.status_code == 200 and done.json() == {"deleted": 2}
    db_session.expire_all()
    assert set((await db_session.scalars(select(Ticket.id))).all()) == {ids[2], theirs_id}
    assert set((await db_session.scalars(select(TicketEvent.ticket_id))).all()) == {
        ids[2], theirs_id,
    }
    assert (await db_session.scalars(select(HandedOver.ticket_id))).all() == [ids[2]]
    assert (await db_session.scalars(select(TicketLink.ticket_id))).all() == []
    assert await db_session.scalar(
        select(Ticket.previous_ticket_id).where(Ticket.id == ids[2])
    ) is None
    # The chats stay, and no customer hears about it.
    assert len((await db_session.scalars(select(Lead.subscriber_id))).all()) == 4
    assert await _bot(db_session) == []


async def test_teammate_cannot_delete_tickets(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project, ids = await _shop(api_client, db_session)
    sam = TeamUser(
        username="sam", display_name="Sam", password_hash=hash_password(PW)
    )
    db_session.add(sam)
    await db_session.commit()
    db_session.add(ProjectMember(project_id=project.id, user_id=sam.id))
    await db_session.commit()
    await _login(api_client, "sam")
    refused = await api_client.post("/api/tickets/delete", json={"ids": ids})
    assert refused.status_code == 403
    assert len(await _statuses(db_session)) == 3
