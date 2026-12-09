"""Round-robin auto-assignment and overdue alerts: both off unless a project turns them on."""

import fakeredis.aioredis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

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
