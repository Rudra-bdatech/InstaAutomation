"""The Contacts page: tags, active tickets and the last message beside each person."""

import time

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket


# More than 500 people are read another way than a few.
@pytest.mark.parametrize("extra", [0, 520])
async def test_contacts_carry_tags_tickets_and_last_message(
    api_client: AsyncClient, db_session: AsyncSession, project: Project, extra: int
) -> None:
    other = Project(name="Other")
    db_session.add(other)
    await db_session.flush()
    pid, now = project.id, int(time.time() * 1000)
    db_session.add_all(
        [Lead(project_id=pid, subscriber_id=s, channel="web") for s in ("old", "busy", "silent")]
        + [Lead(project_id=other.id, subscriber_id="old", channel="web")]
        + [Lead(project_id=pid, subscriber_id=f"x{i}", channel="web") for i in range(extra)]
    )
    await db_session.flush()

    def message(project_id: int, sub: str, at: int) -> Message:
        return Message(
            project_id=project_id, subscriber_id=sub, role="agent", text="hi", created_at_ms=at
        )

    def ticket(project_id: int, sub: str, status: str) -> Ticket:
        return Ticket(
            project_id=project_id, subscriber_id=sub, subject="Help", source="customer",
            channel="web", status=status, due_at_ms=now, created_at_ms=now, updated_at_ms=now,
        )

    hour = 3_600_000
    for row in [
        message(pid, "old", now - 90 * hour),
        message(pid, "busy", now - 5 * hour),
        message(pid, "busy", now + hour),
        message(other.id, "old", now + 9 * hour),
        ticket(pid, "busy", "open"),
        ticket(pid, "busy", "pending"),
        ticket(pid, "busy", "closed"),
        ticket(pid, "old", "resolved"),
        ticket(other.id, "old", "open"),
        LeadTag(project_id=pid, subscriber_id="busy", tag="vip"),
        LeadTag(project_id=other.id, subscriber_id="old", tag="theirs"),
    ]:
        db_session.add(row)
        await db_session.flush()
    await db_session.commit()

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    resp = await api_client.get("/api/contacts", headers={"X-Project-Id": str(pid)})
    listed = resp.json()
    assert len(listed) == 3 + extra
    # Latest message first; someone who never wrote counts from the day they were added.
    assert listed[0]["subscriber_id"] == "busy" and listed[-1]["subscriber_id"] == "old"

    by_id = {
        c["subscriber_id"]: (c["last_message_at"], c["tags"], c["active_tickets"]) for c in listed
    }
    assert by_id["busy"] == (now + hour, ["vip"], 2)
    assert by_id["old"] == (now - 90 * hour, [], 0)
    assert by_id["silent"] == (None, [], 0)
