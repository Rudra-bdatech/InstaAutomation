"""Chat reply clock: who is waiting for a person, and since when."""

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project


async def test_waiting_since_only_counts_chats_owed_a_human_reply(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    shop = Project(name="Shop", ai_enabled=True, ticket_settings={"reply_target_min": 10})
    db_session.add(shop)
    await db_session.commit()
    db_session.add_all(
        [
            # Bot handed over: waiting since the first message after the agent's reply.
            Lead(project_id=shop.id, subscriber_id="web:h", channel="web", needs_human=True),
            # Bot still handling: nobody is waiting.
            Lead(project_id=shop.id, subscriber_id="web:b", channel="web"),
            # Handed over but the agent replied last: not waiting.
            Lead(project_id=shop.id, subscriber_id="web:r", channel="web", needs_human=True),
            # Closed chats never wait.
            Lead(
                project_id=shop.id,
                subscriber_id="web:c",
                channel="web",
                needs_human=True,
                conversation_status="closed",
            ),
        ]
    )
    await db_session.commit()
    msgs = [
        ("web:h", "lead", 1),
        ("web:h", "agent", 2),
        ("web:h", "lead", 3),
        ("web:h", "bot", 4),
        ("web:h", "lead", 5),
        ("web:b", "lead", 1),
        ("web:r", "lead", 1),
        ("web:r", "agent", 2),
        ("web:c", "lead", 1),
    ]
    db_session.add_all(
        Message(project_id=shop.id, subscriber_id=sid, role=role, text="x", created_at_ms=at)
        for sid, role, at in msgs
    )
    await db_session.commit()

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(shop.id)
    threads = {t["subscriber_id"]: t for t in (await api_client.get("/api/inbox/threads")).json()}
    assert threads["web:h"]["waiting_since_ms"] == 3
    assert threads["web:b"]["waiting_since_ms"] is None
    assert threads["web:r"]["waiting_since_ms"] is None
    assert threads["web:c"]["waiting_since_ms"] is None
    assert threads["web:h"]["reply_target_min"] == 10
