"""Teammate replies remember who sent them; the widget shows their name and face."""

from typing import Any

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser

SITE = "https://shop.example.com"


async def _post(client: AsyncClient, path: str, body: dict[str, Any]) -> Any:
    return await client.post(path, json=body, headers={"Origin": SITE})


async def test_reply_author_reaches_the_widget(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = Project(name="Shop", widget_key="key123", widget_origins=[SITE])
    db_session.add(project)
    await db_session.commit()

    token = (await _post(api_client, "/api/widget/key123/session", {"token": None})).json()["token"]
    await _post(api_client, "/api/widget/messages", {"token": token, "text": "is it free?"})
    lead = await db_session.scalar(select(Lead))
    assert lead is not None

    # An agent called Rudra Kabiraj replies from the Inbox.
    agent = TeamUser(
        username="rudra",
        display_name="Rudra Kabiraj",
        password_hash="x",
        is_active=True,
    )
    db_session.add(agent)
    await db_session.flush()
    db_session.add(ProjectMember(project_id=project.id, user_id=agent.id))
    db_session.add(
        Message(
            project_id=project.id,
            subscriber_id=lead.subscriber_id,
            role="agent",
            text="Yes, it's free!",
            author="rudra",
            created_at_ms=9_999_999_999_999,
        )
    )
    await db_session.commit()

    history = (await _post(api_client, "/api/widget/key123/session", {"token": token})).json()
    reply = [m for m in history["messages"] if m["role"] == "agent"][-1]
    assert reply["agent"]["name"] == "Rudra Kabiraj"
    assert reply["agent"]["initials"] == "RK"
    lead_msg = [m for m in history["messages"] if m["role"] == "lead"][-1]
    assert "agent" not in lead_msg


async def test_inbox_reply_saves_the_sender(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    db_session.add(Lead(project_id=project.id, subscriber_id="web:1", channel="web"))
    await db_session.commit()
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    res = await api_client.post("/api/inbox/threads/web:1/reply", json={"text": "Hi there"})
    assert res.status_code == 200
    msg = await db_session.scalar(select(Message).where(Message.role == "agent"))
    assert msg is not None and msg.author == s.ADMIN_USERNAME


async def test_first_reply_takes_an_unowned_chat(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    db_session.add(Lead(project_id=project.id, subscriber_id="web:1", channel="web"))
    db_session.add(
        Lead(
            project_id=project.id,
            subscriber_id="web:2",
            channel="web",
            metadata_json={"assigned_to": "udayan"},
        )
    )
    await db_session.commit()
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    await api_client.post("/api/inbox/threads/web:1/reply", json={"text": "Hi"})
    await api_client.post("/api/inbox/threads/web:2/reply", json={"text": "Jumping in"})
    leads = {
        lead.subscriber_id: lead
        for lead in await db_session.scalars(select(Lead).execution_options(populate_existing=True))
    }
    assert leads["web:1"].metadata_json["assigned_to"] == s.ADMIN_USERNAME  # nobody owned it
    assert leads["web:2"].metadata_json["assigned_to"] == "udayan"  # the owner keeps it


async def test_thread_shows_each_replys_sender(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    db_session.add(Lead(project_id=project.id, subscriber_id="web:1", channel="web"))
    agent = TeamUser(
        username="udayan", display_name="Udayan Das", password_hash="x", is_active=True
    )
    db_session.add(agent)
    await db_session.flush()
    db_session.add(ProjectMember(project_id=project.id, user_id=agent.id))
    s = get_settings()
    for i, (role, author) in enumerate(
        [
            ("lead", None),
            ("bot", None),
            ("agent", "udayan"),
            ("agent", s.ADMIN_USERNAME),
            ("agent", None),
        ]
    ):
        db_session.add(
            Message(
                project_id=project.id,
                subscriber_id="web:1",
                role=role,
                text=f"m{i}",
                author=author,
                created_at_ms=1_000 + i,
            )
        )
    await db_session.commit()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    msgs = (await api_client.get("/api/inbox/threads/web:1")).json()["messages"]
    by_text = {m["text"]: m for m in msgs}
    assert by_text["m0"]["agent"] is None and by_text["m1"]["agent"] is None  # visitor, bot
    assert by_text["m2"]["author"] == "udayan"
    assert by_text["m2"]["agent"]["name"] == "Udayan Das"
    assert by_text["m2"]["agent"]["initials"] == "UD"
    assert by_text["m3"]["agent"]["name"] == "Admin"  # the team sees "Admin", not "Team"
    assert by_text["m4"]["author"] is None and by_text["m4"]["agent"] is None  # older reply
