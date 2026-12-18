"""Round-robin auto-assignment and overdue alerts: both off unless a project turns them on."""

import fakeredis.aioredis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.inbox_team import InboxTeam
from app.models.lead import Lead
from app.models.message import Message
from app.models.notification import Notification
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser
from app.services.chat_routing import run_chat_routing
from app.services.tickets import mark_online

NOW = 10_000_000_000
MIN = 60_000


async def _setup(db: AsyncSession, settings: dict[str, object]) -> Project:
    shop = Project(name="Shop", ai_enabled=False, ticket_settings=settings)
    db.add(shop)
    await db.commit()
    for name in ("alice", "bob"):
        user = TeamUser(username=name, display_name=name.title(), password_hash="x")
        db.add(user)
        await db.flush()
        db.add(ProjectMember(user_id=user.id, project_id=shop.id))
        await mark_online(shop.id, f"{name}|conn")
    for i, sid in enumerate(("web:1", "web:2", "web:3")):
        db.add(Lead(project_id=shop.id, subscriber_id=sid, channel="web", last_inbound_at=i))
        db.add(
            Message(
                project_id=shop.id, subscriber_id=sid, role="lead", text="hi",
                created_at_ms=NOW - 20 * MIN,
            )
        )
    await db.commit()
    return shop


async def _assignees(db: AsyncSession, shop: Project) -> dict[str, str | None]:
    leads = (await db.scalars(select(Lead).where(Lead.project_id == shop.id))).all()
    for lead in leads:
        await db.refresh(lead)
    return {lead.subscriber_id: (lead.metadata_json or {}).get("assigned_to") for lead in leads}


async def test_off_by_default_does_nothing(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    shop = await _setup(db_session, {})
    assert await run_chat_routing(db_session, NOW) == {"assigned": 0, "alerted": 0}
    assert set((await _assignees(db_session, shop)).values()) == {None}


async def test_round_robin_and_overdue_alert(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    shop = await _setup(
        db_session, {"auto_assign": True, "overdue_alert": True, "reply_target_min": 10}
    )
    got = await run_chat_routing(db_session, NOW)
    assert got == {"assigned": 3, "alerted": 3}
    assert sorted(v or "" for v in (await _assignees(db_session, shop)).values()) == [
        "alice", "alice", "bob",
    ]
    overdue = (
        await db_session.scalars(select(Notification).where(Notification.kind == "overdue"))
    ).all()
    # Each alert goes only to the teammate the chat was just assigned to.
    assert len(overdue) == 3 and {n.username for n in overdue} <= {"alice", "bob"}

    # The next minute: nothing new, no repeated alerts.
    assert await run_chat_routing(db_session, NOW + MIN) == {"assigned": 0, "alerted": 0}


async def test_team_chats_go_only_to_team_members(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    shop = await _setup(
        db_session, {"auto_assign": True, "overdue_alert": True, "reply_target_min": 10}
    )
    billing = InboxTeam(project_id=shop.id, name="Billing", members=["bob"], created_at_ms=NOW)
    empty = InboxTeam(project_id=shop.id, name="Empty", members=[], created_at_ms=NOW)
    db_session.add_all([billing, empty])
    await db_session.commit()
    leads = {
        lead.subscriber_id: lead
        for lead in (await db_session.scalars(select(Lead).where(Lead.project_id == shop.id)))
    }
    leads["web:1"].metadata_json = {"team_id": billing.id}
    leads["web:2"].metadata_json = {"team_id": billing.id}
    leads["web:3"].metadata_json = {"team_id": empty.id}
    await db_session.commit()

    await run_chat_routing(db_session, NOW)
    got = await _assignees(db_session, shop)
    # Both Billing chats go to bob (alice isn't in Billing); nobody in "Empty" can take web:3.
    assert got == {"web:1": "bob", "web:2": "bob", "web:3": None}
    overdue = (
        await db_session.scalars(
            select(Notification).where(
                Notification.kind == "overdue", Notification.subscriber_id == "web:3"
            )
        )
    ).all()
    # The team has no members, so the whole project is alerted rather than nobody.
    assert {"alice", "bob"} <= {n.username for n in overdue}


async def test_team_only_teammates_get_only_their_teams_chats(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    shop = await _setup(db_session, {"auto_assign": True})
    bob = await db_session.scalar(select(TeamUser).where(TeamUser.username == "bob"))
    member = await db_session.scalar(select(ProjectMember).where(ProjectMember.user_id == bob.id))
    member.scope = "teams"
    billing = InboxTeam(project_id=shop.id, name="Billing", members=["bob"], created_at_ms=NOW)
    db_session.add(billing)
    await db_session.commit()
    web1 = await db_session.scalar(select(Lead).where(Lead.subscriber_id == "web:1"))
    web1.metadata_json = {"team_id": billing.id}
    await db_session.commit()

    await run_chat_routing(db_session, NOW)
    # bob only sees Billing, so the two no-team chats both go to alice.
    assert await _assignees(db_session, shop) == {
        "web:1": "bob", "web:2": "alice", "web:3": "alice",
    }
