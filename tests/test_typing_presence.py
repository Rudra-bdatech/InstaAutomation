"""Visitor typing reaches the Inbox; Home shows who is online and the real reply time."""

import time
from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser
from app.services import tickets as ticket_svc

SITE = "https://shop.example.com"
MIN = 60_000


async def test_visitor_typing_tells_the_inbox(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    db_session.add(Project(name="Shop", widget_key="key123", widget_origins=[SITE]))
    await db_session.commit()
    token = (
        await api_client.post(
            "/api/widget/key123/session", json={"token": None}, headers={"Origin": SITE}
        )
    ).json()["token"]
    fake = AsyncMock()
    with patch("app.api.routes.widget.publish_inbox_event", new=fake):
        res = await api_client.post(
            "/api/widget/typing", json={"token": token}, headers={"Origin": SITE}
        )
        bad = await api_client.post(
            "/api/widget/typing", json={"token": token}, headers={"Origin": "https://evil.com"}
        )
    assert res.status_code == 200
    assert bad.status_code == 403
    assert fake.await_count == 1
    assert fake.call_args.args[2] == "visitor.typing"
    assert fake.call_args.args[3] == {}  # never the text itself


def test_reply_time_wording() -> None:
    assert ticket_svc.reply_time_label(None) is None
    assert ticket_svc.reply_time_label(3) == "replies in a few minutes"
    assert ticket_svc.reply_time_label(40) == "replies in under an hour"
    assert ticket_svc.reply_time_label(180) == "replies in a few hours"
    assert ticket_svc.reply_time_label(900) == "replies within a day"


async def test_typical_reply_time_counts_people_not_the_bot(
    db_session: AsyncSession, fake_redis: object
) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    now = int(time.time() * 1000)
    start = now - 60 * MIN
    rows: list[tuple[str, str, int]] = []
    for i, gap in enumerate((2, 4, 30)):
        sub = f"web:{i}"
        db_session.add(Lead(project_id=project.id, subscriber_id=sub, channel="web"))
        rows += [
            (sub, "lead", start),
            (sub, "bot", start + MIN // 2),  # the bot's instant answer doesn't count
            (sub, "lead", start + MIN),  # a follow-up while waiting: still the first message
            (sub, "agent", start + gap * MIN),
        ]
    for sub, role, at in rows:
        db_session.add(
            Message(project_id=project.id, subscriber_id=sub, role=role, text="x", created_at_ms=at)
        )
    await db_session.commit()
    assert await ticket_svc.typical_reply_minutes(db_session, project.id, now) == 4
    assert await ticket_svc.reply_time(db_session, project.id, now) == "replies in a few minutes"


async def test_home_shows_online_teammates_first(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = Project(name="Shop", widget_key="key123", widget_origins=[SITE])
    db_session.add(project)
    await db_session.flush()
    for username, name in (("anna", "Anna"), ("ben", "Ben"), ("cara", "Cara"), ("dev", "Dev")):
        user = TeamUser(username=username, display_name=name, password_hash="x", is_active=True)
        db_session.add(user)
        await db_session.flush()
        db_session.add(ProjectMember(project_id=project.id, user_id=user.id))
    await db_session.commit()
    await ticket_svc.mark_online(project.id, "dev|tab1")

    res = await api_client.get("/api/widget/key123/config", headers={"Origin": SITE})
    avatars = res.json()["team_avatars"]
    assert [a["name"] for a in avatars] == ["Dev", "Anna", "Ben"]
    assert [a["online"] for a in avatars] == [True, False, False]
    assert await ticket_svc.online_usernames(project.id) == {"dev"}
