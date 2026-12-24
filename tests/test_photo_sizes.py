"""Photos are shown as small copies, and images over 5 MB can't be uploaded."""

from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import Project
from app.services.media.small_photo import SMALL, small_photo
from app.services.reply_email import Sender, _avatar
from tests.test_team import _login_admin

BASE = "https://res.cloudinary.com/demo/image/upload/"
PHOTO = f"{BASE}v17/instaflow/assets/me.jpg"
SMALL_PHOTO = f"{BASE}{SMALL}v17/instaflow/assets/me.jpg"
MB = 1024 * 1024


@pytest.mark.parametrize(
    ("url", "shown"),
    [
        (PHOTO, SMALL_PHOTO),
        (SMALL_PHOTO, SMALL_PHOTO),  # already small
        ("https://brand.example/a.png", "https://brand.example/a.png"),
        (
            "https://res.cloudinary.com/demo/raw/upload/v1/a.pdf",
            "https://res.cloudinary.com/demo/raw/upload/v1/a.pdf",
        ),
        ("", ""),
    ],
)
def test_small_photo(url: str, shown: str) -> None:
    assert small_photo(url) == shown


def test_reply_email_shows_the_small_photo() -> None:
    assert SMALL_PHOTO in _avatar(Sender("Asha", PHOTO, False), "#111")


async def test_chatbot_gets_the_small_photo(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    site = "https://shop.example.com"
    db_session.add(
        Project(
            name="Shop",
            widget_key="key123",
            widget_origins=[site],
            widget_settings={"avatar_url": PHOTO, "launcher_logo_url": PHOTO},
        )
    )
    await db_session.commit()
    res = await api_client.get("/api/widget/key123/config", headers={"Origin": site})
    assert res.status_code == 200
    assert res.json()["avatar_url"] == SMALL_PHOTO
    assert res.json()["launcher_logo_url"] == SMALL_PHOTO


@pytest.mark.parametrize(
    ("name", "kind", "size", "status"),
    [
        ("me.jpg", "image/jpeg", 5 * MB, 200),
        ("me.jpg", "image/jpeg", 5 * MB + 1, 413),
        ("clip.mp4", "video/mp4", 6 * MB, 200),  # only images have the 5 MB limit
        ("list.pdf", "application/pdf", 6 * MB, 200),
    ],
)
async def test_images_are_limited_to_5_mb(
    api_client: AsyncClient,
    name: str,
    kind: str,
    size: int,
    status: int,
) -> None:
    await _login_admin(api_client)
    upload = AsyncMock(return_value=PHOTO)
    with patch("app.services.media.attachments.upload_bytes_to_cloudinary", new=upload):
        res = await api_client.post(
            "/api/media/upload", files={"file": (name, b"x" * size, kind)}
        )
    assert res.status_code == status
    assert upload.called is (status == 200)
    if status == 413:
        assert "5 MB" in res.json()["detail"]
