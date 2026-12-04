"""Sending photos and documents from the Inbox."""

from typing import Any
from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project


async def _login(client: AsyncClient, project: Project) -> None:
    s = get_settings()
    await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    client.headers["X-Project-Id"] = str(project.id)


async def test_upload_keeps_documents_as_files(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.commit()
    await _login(api_client, project)

    fake = AsyncMock(return_value="https://res.cloudinary.com/x/raw/upload/price-list-ab12.pdf")
    with patch("app.services.media.attachments.upload_bytes_to_cloudinary", new=fake):
        res = await api_client.post(
            "/api/media/upload",
            files={"file": ("Price List.pdf", b"%PDF-1.4 test", "application/pdf")},
        )
    assert res.status_code == 200
    body: dict[str, Any] = res.json()
    assert (body["media_type"], body["name"]) == ("file", "Price List.pdf")
    kwargs = fake.call_args.kwargs
    assert kwargs["resource_type"] == "raw"  # PDFs as "image" are blocked on free Cloudinary
    assert kwargs["public_id"].startswith("Price-List-") and kwargs["public_id"].endswith(".pdf")

    with patch("app.services.media.attachments.upload_bytes_to_cloudinary", new=AsyncMock()):
        photo = await api_client.post(
            "/api/media/upload", files={"file": ("a.png", b"\x89PNG", "image/png")}
        )
        bad = await api_client.post(
            "/api/media/upload",
            files={"file": ("setup.exe", b"MZ", "application/octet-stream")},
        )
    assert photo.json()["media_type"] == "image"
    assert bad.status_code == 400


async def test_reply_with_a_document(api_client: AsyncClient, db_session: AsyncSession) -> None:
    project = Project(name="Shop")
    db_session.add(project)
    await db_session.flush()
    db_session.add(Lead(project_id=project.id, subscriber_id="web:1", channel="web"))
    await db_session.commit()
    await _login(api_client, project)

    res = await api_client.post(
        "/api/inbox/threads/web:1/reply",
        json={
            "text": "",
            "attachment_url": "https://res.cloudinary.com/x/raw/upload/price-list.pdf",
            "attachment_type": "file",
            "attachment_name": "Price List.pdf",
            "attachment_size": 250880,
        },
    )
    assert res.status_code == 200
    msg = await db_session.scalar(select(Message).where(Message.role == "agent"))
    assert msg is not None and msg.text == ""
    assert msg.attachments == [
        {
            "type": "file",
            "url": "https://res.cloudinary.com/x/raw/upload/price-list.pdf",
            "name": "Price List.pdf",
            "size": 250880,
        }
    ]

    empty = await api_client.post("/api/inbox/threads/web:1/reply", json={"text": "  "})
    assert empty.status_code == 400
