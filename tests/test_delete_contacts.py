"""Deleting contacts from the Contacts page: everything of theirs goes, nothing else does."""

import time

import fakeredis.aioredis
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.notification import Notification
from app.models.project import Project
from app.models.ticket import Ticket

URL = "/api/contacts/delete"


async def _login(client: AsyncClient) -> None:
    s = get_settings()
    resp = await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert resp.status_code == 200


async def test_deletes_only_the_chosen_contacts_of_this_project(
    api_client: AsyncClient,
    db_session: AsyncSession,
    project: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    other = Project(name="Other")
    db_session.add(other)
    await db_session.flush()
    now = int(time.time() * 1000)
    for pid, sub in [(project.id, "a"), (project.id, "b"), (project.id, "keep"), (other.id, "a")]:
        db_session.add(Lead(project_id=pid, subscriber_id=sub, channel="web"))
        await db_session.flush()
        db_session.add_all(
            [
                Message(
                    project_id=pid, subscriber_id=sub, role="lead", text="hi",
                    mid=f"{pid}-{sub}", created_at_ms=now,
                ),
                LeadTag(project_id=pid, subscriber_id=sub, tag="vip"),
                Notification(
                    username="admin", project_id=pid, kind="message", subscriber_id=sub,
                    title="New", created_at_ms=now,
                ),
                Ticket(
                    project_id=pid, subscriber_id=sub, subject="Help", source="customer",
                    channel="web", due_at_ms=now, created_at_ms=now, updated_at_ms=now,
                ),
            ]
        )
    await db_session.commit()

    assert (await api_client.post(URL, json={"subscriber_ids": ["a"]})).status_code == 401
    await _login(api_client)
    headers = {"X-Project-Id": str(project.id)}
    # Someone already gone is no error.
    resp = await api_client.post(
        URL, json={"subscriber_ids": ["a", "b", "gone"]}, headers=headers
    )
    assert resp.status_code == 200 and resp.json() == {"deleted": 2}

    for model in (Lead, Message, LeadTag, Notification, Ticket):
        left = (await db_session.execute(select(model.project_id, model.subscriber_id))).all()
        assert sorted(map(tuple, left)) == [(project.id, "keep"), (other.id, "a")], model

    for bad in ([], [str(i) for i in range(51)]):
        resp = await api_client.post(URL, json={"subscriber_ids": bad}, headers=headers)
        assert resp.status_code == 422


async def test_contacts_page_gets_more_than_200(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    db_session.add_all(
        [Lead(project_id=project.id, subscriber_id=f"web:{i}", channel="web") for i in range(230)]
    )
    await db_session.commit()
    await _login(api_client)
    resp = await api_client.get("/api/contacts", headers={"X-Project-Id": str(project.id)})
    assert len(resp.json()) == 230
