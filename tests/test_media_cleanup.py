"""Deleting a chat removes its own files from Cloudinary, never shared ones."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.flow import Flow
from app.models.lead import Lead
from app.models.message import MediaCache, Message
from app.models.project import Project
from app.services.conversations import delete_conversation
from app.services.media import cleanup

CLOUD = "demo-cloud"
BASE = f"https://res.cloudinary.com/{CLOUD}"
PHOTO = f"{BASE}/image/upload/v1/instaflow/assets/photo1.jpg"
PDF = f"{BASE}/raw/upload/v1/instaflow/assets/price-list-ab12.pdf"
SHARED = f"{BASE}/image/upload/v1/instaflow/assets/promo.png"
IG_COPY = f"{BASE}/image/upload/v1/instaflow/inbox/igmedia.jpg"


@pytest.fixture(autouse=True)
def cloud(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "CLOUDINARY_CLOUD_NAME", CLOUD)


def test_only_our_own_files_are_recognised() -> None:
    assert cleanup.asset_of(PHOTO) == ("image", "instaflow/assets/photo1")
    assert cleanup.asset_of(PDF) == ("raw", "instaflow/assets/price-list-ab12.pdf")
    assert (
        cleanup.asset_of("https://res.cloudinary.com/someone-else/image/upload/v1/instaflow/a.jpg")
        is None
    )
    assert cleanup.asset_of(f"{BASE}/image/upload/v1/marketing/banner.jpg") is None
    assert cleanup.asset_of("https://example.com/a.jpg") is None


async def _chat(db: AsyncSession, project: Project, sid: str, urls: list[str], mid: str) -> None:
    db.add(Lead(project_id=project.id, subscriber_id=sid, channel="web"))
    await db.flush()
    db.add(
        Message(
            project_id=project.id,
            subscriber_id=sid,
            role="agent",
            text="",
            mid=mid,
            attachments=[{"type": "image", "url": u} for u in urls],
            created_at_ms=1,
        )
    )


async def test_delete_chat_files_but_keep_shared_ones(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    await _chat(db_session, project, "web:1", [PHOTO, PDF, SHARED], "m1")
    await _chat(db_session, project, "web:2", [SHARED], "m2")  # the same file in another chat
    db_session.add(MediaCache(mid="m1", cloudinary_url=IG_COPY, media_type="image"))
    db_session.add(
        Flow(
            project_id=project.id,
            name="Promo",
            trigger_type="comment",
            status="draft",
            enabled=True,
            draft_graph={"nodes": [{"data": {"attachment_url": PHOTO.replace("photo1", "flow")}}]},
            published_graph={},
        )
    )
    await db_session.commit()

    urls = await delete_conversation(db_session, project.id, "web:1")
    assert set(urls) == {PHOTO, PDF, SHARED, IG_COPY}
    assert await db_session.scalar(select(MediaCache).where(MediaCache.mid == "m1")) is None

    deleted: list[tuple[list[str], str]] = []

    def fake_delete(ids: list[str], resource_type: str, **_: Any) -> dict[str, Any]:
        deleted.append((sorted(ids), resource_type))
        return {}

    with (
        patch("app.services.media.cloudinary_svc.configure_cloudinary", return_value=True),
        patch("cloudinary.api.delete_resources", side_effect=fake_delete),
    ):
        count = await cleanup.delete_unused_media(db_session, urls)

    assert count == 3
    assert sorted(deleted) == [
        (["instaflow/assets/photo1", "instaflow/inbox/igmedia"], "image"),
        (["instaflow/assets/price-list-ab12.pdf"], "raw"),
    ]  # the promo image is still used in chat 2, so it stays


async def test_files_used_by_an_automation_are_kept(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    db_session.add(
        Flow(
            project_id=project.id,
            name="Promo",
            trigger_type="comment",
            status="published",
            enabled=True,
            draft_graph={},
            published_graph={"nodes": [{"data": {"attachment_url": SHARED}}]},
        )
    )
    await db_session.commit()
    with (
        patch("app.services.media.cloudinary_svc.configure_cloudinary", return_value=True),
        patch("cloudinary.api.delete_resources") as delete_resources,
    ):
        assert await cleanup.delete_unused_media(db_session, [SHARED]) == 0
        delete_resources.assert_not_called()


async def test_inbox_delete_schedules_the_cleanup(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    await _chat(db_session, project, "web:9", [PDF], "m9")
    await db_session.commit()
    pool = MagicMock()
    pool.enqueue_job = AsyncMock()
    transport: Any = api_client._transport
    transport.app.state.arq = pool

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    res = await api_client.delete("/api/inbox/threads/web:9")
    assert res.status_code == 204
    pool.enqueue_job.assert_awaited_once_with("delete_media_job", [PDF])
