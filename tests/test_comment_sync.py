"""Tests for the missed-comment backfill."""

from datetime import UTC, datetime
from typing import Any

import fakeredis.aioredis
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.comment import CommentEvent
from app.models.flow import Flow
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services import comment_sync
from app.services.comment_sync import parse_graph_timestamp, sync_missed_comments
from app.services.meta.client import MetaAPIError, MetaComment

NOW_MS = 1_800_000_000_000
OWN_ID = "17841400000000000"
GRAPH = {
    "nodes": [
        {"id": "t", "type": "trigger", "data": {}},
        {"id": "m", "type": "message", "data": {"text": "Here is your guide"}},
    ],
    "edges": [{"source": "t", "target": "m"}],
}


def ts(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=UTC).strftime("%Y-%m-%dT%H:%M:%S+0000")


def comment(cid: str, text: str, at_ms: int, from_id: str = "999") -> MetaComment:
    return MetaComment(
        comment_id=cid, text=text, timestamp=ts(at_ms), from_id=from_id, from_username="fan"
    )


async def seed(
    db: AsyncSession, *, watermark: int | None, media_id: str | None = None
) -> Project:
    project = Project(
        name="Default", ig_token="tok", ig_user_id=OWN_ID, comments_watermark=watermark or 0
    )
    db.add(project)
    await db.flush()
    db.add_all(
        [
            Flow(
                project_id=project.id,
                name="Guide",
                trigger_type="comment",
                keyword="guide",
                media_id=media_id,
                status="published",
                enabled=True,
                draft_graph=GRAPH,
                published_graph=GRAPH,
            ),
        ]
    )
    await db.commit()
    return project


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Capture private-reply DMs instead of calling Meta."""
    calls: list[str] = []

    async def fake_private_reply(
        token: str, ig_user_id: str, comment_id: str, text: str, **_: Any
    ) -> str:
        calls.append(comment_id)
        return f"mid-{comment_id}"

    monkeypatch.setattr("app.services.flow.engine.send_private_reply", fake_private_reply)
    return calls


def fake_graph(
    monkeypatch: pytest.MonkeyPatch,
    pages: dict[str, list[list[MetaComment]]],
    recent: list[str] | None = None,
) -> None:
    async def fake_recent(token: str, ig_user_id: str, limit: int = 10) -> list[str]:
        return recent or []

    async def fake_comments(
        token: str, media_id: str, *, limit: int = 50, after: str | None = None
    ) -> tuple[list[MetaComment], str | None]:
        media_pages = pages.get(media_id, [[]])
        index = int(after or 0)
        nxt = str(index + 1) if index + 1 < len(media_pages) else None
        return media_pages[index], nxt

    monkeypatch.setattr(comment_sync, "list_recent_media_ids", fake_recent)
    monkeypatch.setattr(comment_sync, "list_media_comments", fake_comments)


async def get_watermark(db: AsyncSession) -> int:
    project = await db.scalar(select(Project))
    assert project is not None
    await db.refresh(project)
    return project.comments_watermark


def test_parse_graph_timestamp() -> None:
    assert parse_graph_timestamp("1970-01-01T00:00:01+0000") == 1000
    assert parse_graph_timestamp("garbage") is None
    assert parse_graph_timestamp(None) is None


async def test_first_run_only_sets_watermark(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    sent: list[str],
) -> None:
    project = await seed(db_session, watermark=None)
    fake_graph(monkeypatch, {"post1": [[comment("c1", "guide", NOW_MS - 1000)]]}, ["post1"])

    assert await sync_missed_comments(db_session, project, NOW_MS) == 0
    assert sent == []
    assert await get_watermark(db_session) == NOW_MS


async def test_answers_missed_comment_and_skips_seen_and_own(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    sent: list[str],
) -> None:
    since = NOW_MS - 5 * 60_000
    project = await seed(db_session, watermark=since)
    db_session.add(
        CommentEvent(
            project_id=project.id,
            comment_id="seen",
            subscriber_id="888",
            text="guide",
            status="sent",
            created_at_ms=since,
        )
    )
    await db_session.commit()

    fake_graph(
        monkeypatch,
        {
            "post1": [
                [
                    comment("missed", "send the GUIDE please", NOW_MS - 60_000),
                    comment("seen", "guide", NOW_MS - 90_000),
                    comment("own", "guide sent!", NOW_MS - 30_000, from_id=OWN_ID),
                    comment("chatter", "nice post", NOW_MS - 70_000),
                ]
            ]
        },
        ["post1"],
    )

    handled = await sync_missed_comments(db_session, project, NOW_MS)

    assert handled == 2  # "missed" (sent) + "chatter" (ignored); "seen" and "own" skipped
    assert sent == ["missed"]
    statuses = {c.comment_id: c.status for c in await db_session.scalars(select(CommentEvent))}
    assert statuses == {"seen": "sent", "missed": "sent", "chatter": "ignored"}
    assert await get_watermark(db_session) == NOW_MS - 30_000


async def test_stops_paging_at_old_comments(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    sent: list[str],
) -> None:
    since = NOW_MS - 60_000
    project = await seed(db_session, watermark=since, media_id="post9")
    too_old = since - comment_sync.OVERLAP_MS - 1
    fake_graph(
        monkeypatch,
        {
            "post9": [
                [comment("new", "guide", NOW_MS - 1000), comment("old", "guide", too_old)],
                [comment("older-page", "guide", too_old - 1000)],
            ]
        },
    )

    assert await sync_missed_comments(db_session, project, NOW_MS) == 1
    assert sent == ["new"]


async def test_meta_error_keeps_watermark(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    sent: list[str],
) -> None:
    since = NOW_MS - 60_000
    project = await seed(db_session, watermark=since)

    async def failing_recent(token: str, ig_user_id: str, limit: int = 10) -> list[str]:
        raise MetaAPIError(429, "rate limited", code=4)

    monkeypatch.setattr(comment_sync, "list_recent_media_ids", failing_recent)

    assert await sync_missed_comments(db_session, project, NOW_MS) == 0
    assert await get_watermark(db_session) == since
    errors = list(await db_session.scalars(select(ErrorLog)))
    assert [e.kind for e in errors] == ["comment_sync"]


async def test_alerts_when_many_missed(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    sent: list[str],
) -> None:
    project = await seed(db_session, watermark=NOW_MS - 60_000)
    fake_graph(
        monkeypatch,
        {"p": [[comment(f"c{i}", "guide", NOW_MS - i * 1000, from_id=f"u{i}") for i in range(3)]]},
        ["p"],
    )

    assert await sync_missed_comments(db_session, project, NOW_MS) == 3
    assert len(sent) == 3
    kinds = [e.kind for e in await db_session.scalars(select(ErrorLog))]
    assert kinds == ["missed_comments"]
