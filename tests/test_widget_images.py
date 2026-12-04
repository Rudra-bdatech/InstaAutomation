"""Images a teammate sends from the Inbox reach the visitor's chat widget."""

from typing import Any

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project

SITE = "https://shop.example.com"


async def _post(client: AsyncClient, path: str, body: dict[str, Any]) -> Any:
    return await client.post(path, json=body, headers={"Origin": SITE})


async def test_agent_image_is_in_the_widget_history(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    shop = Project(name="Shop", widget_key="key123", widget_origins=[SITE])
    db_session.add(shop)
    await db_session.commit()

    token = (await _post(api_client, "/api/widget/key123/session", {"token": None})).json()["token"]
    await _post(api_client, "/api/widget/messages", {"token": token, "text": "can you show me?"})
    lead = await db_session.scalar(select(Lead).where(Lead.project_id == shop.id))
    assert lead is not None
    db_session.add(
        Message(
            project_id=shop.id,
            subscriber_id=lead.subscriber_id,
            role="agent",
            text="",
            attachments=[{"type": "image", "url": "https://res.cloudinary.com/x/logo.png"}],
            created_at_ms=9_999_999_999_999,
        )
    )
    await db_session.commit()

    history = (await _post(api_client, "/api/widget/key123/session", {"token": token})).json()
    sent = [m for m in history["messages"] if m["role"] == "agent"]
    assert sent and sent[-1]["sources"] == [
        {"type": "image", "url": "https://res.cloudinary.com/x/logo.png"}
    ]
