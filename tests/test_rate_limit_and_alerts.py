"""Tests for the all-flows hourly DM cap, send-failure handling, and ntfy.sh alerts."""

import time
from typing import Any

import fakeredis.aioredis
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.flow import Flow, FlowRun, FlowSend
from app.models.lead import Lead
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services import alerts
from app.services.flow.engine import RATE_LIMIT_RETRY_SECONDS, start_flow_for_lead
from app.services.meta.client import MetaAPIError

GRAPH = {
    "nodes": [
        {"id": "t", "type": "trigger", "data": {}},
        {"id": "m", "type": "message", "data": {"text": "Welcome!"}},
    ],
    "edges": [{"source": "t", "target": "m"}],
}


async def make_flow_and_leads(db: AsyncSession, n: int) -> tuple[Flow, list[Lead]]:
    now = int(time.time() * 1000)
    project = Project(name="Default", ig_token="tok", ig_user_id="me")
    db.add(project)
    await db.flush()
    flow = Flow(
        project_id=project.id,
        name="Welcome",
        trigger_type="welcome",
        status="published",
        enabled=True,
        draft_graph=GRAPH,
        published_graph=GRAPH,
    )
    leads = [
        Lead(project_id=project.id, subscriber_id=f"u{i}", last_inbound_at=now - 1000)
        for i in range(n)
    ]
    db.add_all([flow, *leads])
    await db.commit()
    return flow, leads


@pytest.fixture
def dms(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Capture regular DMs instead of calling Meta."""
    sent: list[str] = []

    async def fake_send_dm(
        token: str, ig_user_id: str, recipient_id: str, text: str, **_: Any
    ) -> str:
        sent.append(recipient_id)
        return f"mid-{recipient_id}"

    monkeypatch.setattr("app.services.flow.engine.send_dm", fake_send_dm)
    return sent


class FakeNtfy:
    """Stands in for httpx.AsyncClient and records ntfy POSTs."""

    posts: list[dict[str, Any]] = []

    def __init__(self, **_: Any) -> None:
        pass

    async def __aenter__(self) -> "FakeNtfy":
        return self

    async def __aexit__(self, *_: Any) -> None:
        return None

    async def post(self, url: str, content: bytes, headers: dict[str, str]) -> Any:
        FakeNtfy.posts.append({"url": url, "body": content.decode(), "headers": headers})

        class Resp:
            is_success = True

        return Resp()


@pytest.fixture
def ntfy(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    FakeNtfy.posts = []
    monkeypatch.setattr(get_settings(), "NTFY_TOPIC", "test-topic-123")
    monkeypatch.setattr(alerts.httpx, "AsyncClient", FakeNtfy)
    return FakeNtfy.posts


async def test_dm_flows_respect_hourly_cap_and_retry(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    dms: list[str],
) -> None:
    monkeypatch.setattr(get_settings(), "HOURLY_DM_LIMIT", 1)
    flow, (first, second) = await make_flow_and_leads(db_session, 2)
    scheduled: list[tuple[int, int]] = []

    async def schedule(run_id: int, delay: int) -> None:
        scheduled.append((run_id, delay))

    for lead in (first, second):
        await start_flow_for_lead(
            db_session, flow, lead, "tok", "me", schedule_delay=schedule
        )

    assert dms == ["u0"]  # second lead hit the cap
    runs = list(await db_session.scalars(select(FlowRun)))
    assert [(r.subscriber_id, r.next_node_id, r.status) for r in runs] == [
        ("u1", "m", "scheduled")
    ]
    assert scheduled == [(runs[0].id, RATE_LIMIT_RETRY_SECONDS)]


async def test_dm_send_failure_is_logged_not_raised(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def failing_send_dm(*_: Any, **__: Any) -> str:
        raise MetaAPIError(400, "user can't receive messages", code=551)

    monkeypatch.setattr("app.services.flow.engine.send_dm", failing_send_dm)
    flow, (lead,) = await make_flow_and_leads(db_session, 1)

    assert await start_flow_for_lead(db_session, flow, lead, "tok", "me") is True

    sends = list(await db_session.scalars(select(FlowSend)))
    assert [(s.status, s.error) for s in sends] == [("failed", "user can't receive messages")]
    assert [e.kind for e in await db_session.scalars(select(ErrorLog))] == ["flow_dm"]


async def test_alert_off_without_topic(fake_redis: fakeredis.aioredis.FakeRedis) -> None:
    assert get_settings().NTFY_TOPIC == ""
    assert await alerts.send_alert("x", "t", "b") is False


async def test_alert_sends_once_per_cooldown(
    fake_redis: fakeredis.aioredis.FakeRedis,
    ntfy: list[dict[str, Any]],
) -> None:
    assert await alerts.send_alert("missed_comments", "Webhook down", "details") is True
    assert await alerts.send_alert("missed_comments", "Webhook down", "again") is False
    assert await alerts.send_alert("token_refresh", "Token", "other kind") is True

    assert [p["body"] for p in ntfy] == ["details", "other kind"]
    assert ntfy[0]["url"] == "https://ntfy.sh/test-topic-123"
    assert ntfy[0]["headers"]["Title"] == "InstaFlow: Webhook down"


async def test_send_failures_alert_after_threshold(
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    ntfy: list[dict[str, Any]],
) -> None:
    monkeypatch.setattr(get_settings(), "SEND_FAILURE_ALERT_THRESHOLD", 3)

    assert await alerts.record_send_failure("e1") is False
    assert await alerts.record_send_failure("e2") is False
    assert await alerts.record_send_failure("e3") is True
    assert await alerts.record_send_failure("e4") is False  # cooldown

    assert len(ntfy) == 1
    assert "3 automated messages failed" in ntfy[0]["body"]
    assert "e3" in ntfy[0]["body"]
