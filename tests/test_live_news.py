"""The live connection: who is told about what, and that nothing goes out for unsaved changes."""

import asyncio
import json
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import live
from app.services.notifications import add_notifications
from tests.test_chat_access import _admin, _login, _setup


@pytest.fixture
def news(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, Any]]:
    """Everything sent to open tabs, as (kind, people or None for everyone)."""
    sent: list[tuple[str, Any]] = []

    class Wire:
        async def publish(self, channel: str, text: str) -> None:
            assert channel == live.LIVE_CHANNEL
            item = json.loads(text)
            sent.append((item["type"], item["to"]))

    monkeypatch.setattr(live, "get_redis", lambda: Wire())
    return sent


async def _settle(news: list[tuple[str, Any]]) -> list[tuple[str, Any]]:
    await asyncio.sleep(0.05)
    out = list(news)
    news.clear()
    return out


async def test_bell_news_goes_to_the_right_people(
    api_client: AsyncClient, db_session: AsyncSession, news: list[tuple[str, Any]]
) -> None:
    project, _ = await _setup(api_client, db_session)
    await _settle(news)
    people = ["tara", "ravi", "stranger"]
    await add_notifications(db_session, project.id, people, "message", "web:billing", "t", "b")
    assert await _settle(news) == []  # not saved yet
    await db_session.commit()
    assert await _settle(news) == [("bell", ["ravi", "tara"])]

    # A second message in the same chat refreshes the entry: that is news as well.
    await add_notifications(db_session, project.id, ["ravi"], "message", "web:billing", "t", "c")
    await db_session.commit()
    assert await _settle(news) == [("bell", ["ravi"])]

    await add_notifications(db_session, project.id, ["ravi"], "message", "web:none", "t", "b")
    await db_session.flush()
    await db_session.rollback()
    await db_session.commit()
    assert await _settle(news) == []

    # Read on one device: only their own other tabs hear it.
    await _login(api_client, "ravi")
    await _settle(news)
    await api_client.post("/api/notifications/read-all")
    assert await _settle(news) == [("bell.read", ["ravi"])]


async def test_access_and_project_changes_are_news(
    api_client: AsyncClient, db_session: AsyncSession, news: list[tuple[str, Any]]
) -> None:
    project, ids = await _setup(api_client, db_session)
    await _admin(api_client)
    await _settle(news)
    await api_client.patch(f"/api/team/{ids['ravi']}", json={
        "project_ids": [project.id], "project_scopes": {str(project.id): "manager"},
    })
    assert sorted(await _settle(news), key=str) == [("account", ["ravi"]), ("team", None)]
    await api_client.patch(f"/api/projects/{project.id}", json={"name": "New name"})
    assert await _settle(news) == [("projects", None)]
    await api_client.delete(f"/api/team/{ids['ravi']}")
    assert ("account", ["ravi"]) in await _settle(news)
