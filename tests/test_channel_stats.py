"""Channels page live graphs: messages per channel over time."""

import time

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project


async def test_channel_stats_counts_each_channel_by_hour(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    p = Project(name="Shop")
    db_session.add(p)
    await db_session.commit()
    now = int(time.time() * 1000)
    leads = [
        ("wa:1", "whatsapp", False),
        ("ig1", "instagram", False),
        ("web:x", "web", False),
        ("test:1", "web", True),
    ]
    for sid, channel, is_test in leads:
        db_session.add(Lead(project_id=p.id, subscriber_id=sid, channel=channel, is_test=is_test))
    msgs = [
        ("wa:1", "lead", now - 60_000),
        ("wa:1", "bot", now - 30_000),
        ("wa:1", "agent", now - 3 * 3_600_000),
        ("ig1", "lead", now - 2 * 86_400_000),  # older than 24 hours: left out
        ("web:x", "lead", now - 1_000),
        ("test:1", "lead", now - 1_000),  # test chats never count
    ]
    for sid, role, at in msgs:
        db_session.add(
            Message(project_id=p.id, subscriber_id=sid, role=role, text="hi", created_at_ms=at)
        )
    await db_session.commit()

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    r = await api_client.get(f"/api/projects/{p.id}/channel-stats?range=24h&tz_offset_min=330")
    assert r.status_code == 200
    d = r.json()
    assert len(d["starts"]) == 24 and d["step_ms"] == 3_600_000
    wa = d["channels"]["whatsapp"]
    assert (wa["total_received"], wa["total_replied"]) == (1, 2)
    # In the last hour, or the one before when this runs just after the hour.
    assert sum(wa["received"][-2:]) == 1 and sum(wa["replied"]) == 2
    # The WhatsApp chat got a bot reply after its question; the website chat got none.
    assert (wa["chats"], wa["chats_answered"]) == (1, 1)
    assert (d["channels"]["web"]["chats"], d["channels"]["web"]["chats_answered"]) == (1, 0)
    assert d["channels"]["instagram"]["total_received"] == 0
    assert d["channels"]["web"]["total_received"] == 1
    assert d["channels"]["email"]["total_replied"] == 0

    r = await api_client.get(f"/api/projects/{p.id}/channel-stats?range=7d")
    assert len(r.json()["starts"]) == 7
    assert r.json()["channels"]["instagram"]["total_received"] == 1
    assert (await api_client.get(f"/api/projects/{p.id}/channel-stats?range=1y")).status_code == 422
