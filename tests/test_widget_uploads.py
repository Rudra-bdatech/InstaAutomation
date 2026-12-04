"""Visitors can send photos and documents from the chat widget, safely."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project

SITE = "https://shop.example.com"
CLOUD = "demo-cloud"
VISITOR_PDF = f"https://res.cloudinary.com/{CLOUD}/raw/upload/v1/instaflow/visitors/bill-ab12.pdf"
TEAM_FILE = f"https://res.cloudinary.com/{CLOUD}/image/upload/v1/instaflow/assets/promo.png"


@pytest.fixture(autouse=True)
def cloud(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "CLOUDINARY_CLOUD_NAME", CLOUD)


@pytest.fixture
async def visitor(api_client: AsyncClient, db_session: AsyncSession) -> str:
    db_session.add(Project(name="Shop", widget_key="key123", widget_origins=[SITE]))
    await db_session.commit()
    res = await api_client.post(
        "/api/widget/key123/session", json={"token": None}, headers={"Origin": SITE}
    )
    return str(res.json()["token"])


async def test_visitor_uploads_documents_but_not_programs_or_video(
    api_client: AsyncClient, visitor: str
) -> None:
    fake = AsyncMock(return_value=VISITOR_PDF)
    with patch("app.services.media.attachments.upload_bytes_to_cloudinary", new=fake):
        res = await api_client.post(
            "/api/widget/upload",
            data={"token": visitor},
            files={"file": ("bill.pdf", b"%PDF-1.4", "application/pdf")},
            headers={"Origin": SITE},
        )
        exe = await api_client.post(
            "/api/widget/upload",
            data={"token": visitor},
            files={"file": ("setup.exe", b"MZ", "application/octet-stream")},
            headers={"Origin": SITE},
        )
        video = await api_client.post(
            "/api/widget/upload",
            data={"token": visitor},
            files={"file": ("clip.mp4", b"\x00\x00", "video/mp4")},
            headers={"Origin": SITE},
        )
    assert res.status_code == 200
    body: dict[str, Any] = res.json()
    assert (body["type"], body["name"], body["url"]) == ("file", "bill.pdf", VISITOR_PDF)
    assert fake.call_args.kwargs["folder"] == "instaflow/visitors"
    assert exe.status_code == 400 and video.status_code == 400


async def test_visitor_file_message_needs_a_person(
    api_client: AsyncClient, db_session: AsyncSession, visitor: str
) -> None:
    pool = MagicMock()
    pool.enqueue_job = AsyncMock()
    transport: Any = api_client._transport
    transport.app.state.arq = pool

    res = await api_client.post(
        "/api/widget/messages",
        json={
            "token": visitor,
            "text": "",
            "attachment": {"type": "file", "url": VISITOR_PDF, "name": "bill.pdf", "size": 1200},
        },
        headers={"Origin": SITE},
    )
    assert res.status_code == 200
    msg = await db_session.scalar(select(Message).where(Message.role == "lead"))
    assert msg is not None and msg.text == ""
    assert msg.attachments == [
        {"type": "file", "url": VISITOR_PDF, "name": "bill.pdf", "size": 1200}
    ]
    lead = await db_session.scalar(select(Lead))
    assert lead is not None and lead.needs_human is True
    pool.enqueue_job.assert_not_awaited()  # the bot can't read files


async def test_visitor_cannot_attach_other_files(api_client: AsyncClient, visitor: str) -> None:
    for url in (TEAM_FILE, "https://evil.example.com/x.pdf"):
        res = await api_client.post(
            "/api/widget/messages",
            json={"token": visitor, "text": "", "attachment": {"type": "image", "url": url}},
            headers={"Origin": SITE},
        )
        assert res.status_code == 400
