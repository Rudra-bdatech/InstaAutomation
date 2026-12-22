"""Gravatar photos: only for contacts without a photo, weekly at most, and removable."""

import hashlib
from typing import Any

import fakeredis.aioredis
import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.lead import Lead
from app.models.project import Project
from app.services.media import contact_photo, gravatar

ASHA = hashlib.sha256(b"asha@gmail.com").hexdigest()


class Net:
    def __init__(self) -> None:
        self.asked: list[str] = []
        self.answers: dict[str, tuple[bool, bytes | None]] = {}
        self.deleted: list[str] = []

    async def fetch(self, email_hash: str) -> tuple[bool, bytes | None]:
        self.asked.append(email_hash)
        return self.answers.get(email_hash, (True, None))


@pytest.fixture
def net(monkeypatch: pytest.MonkeyPatch) -> Net:
    n = Net()
    count = iter(range(1, 99))

    async def upload(data: bytes, **_: Any) -> str:
        return f"https://res.cloudinary.com/x/image/upload/v1/p{next(count)}.jpg"

    async def unused(db: AsyncSession, urls: list[str]) -> int:
        n.deleted += urls
        return len(urls)

    monkeypatch.setattr(gravatar, "_fetch", n.fetch)
    monkeypatch.setattr(contact_photo, "configure_cloudinary", lambda: True)
    monkeypatch.setattr(contact_photo, "upload_bytes_to_cloudinary", upload)
    monkeypatch.setattr(contact_photo, "delete_unused_media", unused)
    return n


async def _lead(db: AsyncSession, p: Project, sub: str, email: str | None, pic: str | None = None):
    lead = Lead(
        project_id=p.id, subscriber_id=sub, channel="web", email=email, profile_pic_url=pic
    )
    db.add(lead)
    await db.commit()
    return lead


async def _project(db: AsyncSession, **settings: Any) -> Project:
    p = Project(name="Shop", widget_settings=settings)
    db.add(p)
    await db.commit()
    return p


async def _forget(redis: fakeredis.aioredis.FakeRedis) -> None:
    for key in await redis.keys("instaflow:*:gravatar:*"):
        await redis.delete(key)


async def test_photo_is_added_updated_and_removed(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, net: Net
) -> None:
    p = await _project(db_session)  # on by default
    asha = await _lead(db_session, p, "web:1", " Asha@Gmail.com ")
    ravi = await _lead(db_session, p, "web:2", "ravi@x.com")  # nothing on Gravatar
    own = await _lead(db_session, p, "web:3", "asha@gmail.com", "https://shop.com/me.jpg")
    await _lead(db_session, p, "web:4", None)
    net.answers[ASHA] = (True, b"one")

    assert await gravatar.refresh_gravatars(db_session) == 2
    first = asha.profile_pic_url
    assert first is not None and first.startswith("https://res.cloudinary.com/")
    assert ravi.profile_pic_url is None
    assert own.profile_pic_url == "https://shop.com/me.jpg"  # a photo of their own wins
    # Nobody is looked up again until next week.
    assert await gravatar.refresh_gravatars(db_session) == 0

    await _forget(fake_redis)  # next week: the same picture isn't copied again
    await gravatar.refresh_gravatars(db_session)
    assert asha.profile_pic_url == first and net.deleted == []

    await _forget(fake_redis)
    net.answers[ASHA] = (False, None)  # Gravatar is down: keep the photo, retry in an hour
    await gravatar.refresh_gravatars(db_session)
    assert asha.profile_pic_url == first
    gate = f"instaflow:{p.id}:gravatar:web:1:{ASHA[:16]}"
    assert 0 < await fake_redis.ttl(gate) <= gravatar.RETRY_SECONDS

    await _forget(fake_redis)
    net.answers[ASHA] = (True, b"two")
    await gravatar.refresh_gravatars(db_session)
    second = asha.profile_pic_url
    assert second != first and net.deleted == [first]

    await _forget(fake_redis)
    net.answers[ASHA] = (True, None)  # they took their photo down
    await gravatar.refresh_gravatars(db_session)
    assert asha.profile_pic_url is None and net.deleted == [first, second]


async def test_switching_off_stops_lookups_and_removes_photos(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, net: Net
) -> None:
    p = await _project(db_session)
    asha = await _lead(db_session, p, "web:1", "asha@gmail.com")
    own = await _lead(db_session, p, "web:3", "own@x.com", "https://shop.com/me.jpg")
    net.answers[ASHA] = (True, b"one")
    await gravatar.refresh_gravatars(db_session)
    assert asha.profile_pic_url

    p.widget_settings = {"gravatar_photos": False}
    await db_session.commit()
    net.asked.clear()
    assert await gravatar.refresh_gravatars(db_session) == 0
    assert net.asked == []
    assert asha.profile_pic_url is None and own.profile_pic_url == "https://shop.com/me.jpg"

    p.widget_settings = {"gravatar_photos": True}
    await db_session.commit()
    await gravatar.refresh_gravatars(db_session)
    assert asha.profile_pic_url


async def test_only_a_hash_is_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[httpx.Request] = []
    replies = [
        httpx.Response(200, content=b"jpg", headers={"content-type": "image/jpeg"}),
        httpx.Response(404),
        httpx.Response(429),
        httpx.Response(200, content=b"<html>", headers={"content-type": "text/html"}),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return replies[len(seen) - 1]

    real = httpx.AsyncClient
    monkeypatch.setattr(
        gravatar.httpx, "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(handler), **kw),
    )
    h = gravatar._hash("Asha@gmail.com")
    assert h == ASHA
    results = [await gravatar._fetch(h) for _ in replies]
    assert results == [(True, b"jpg"), (True, None), (False, None), (False, None)]
    assert seen[0].url.host == "www.gravatar.com" and seen[0].url.path == f"/avatar/{ASHA}"
    assert "asha" not in str(seen[0].url).lower()
