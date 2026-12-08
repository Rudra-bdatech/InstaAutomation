"""Inbox search: message text, internal notes and contact details, scoped to the project."""

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project


async def test_search_finds_messages_notes_and_contacts(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    shop = Project(name="Shop")
    other = Project(name="Other")
    db_session.add_all([shop, other])
    await db_session.commit()
    db_session.add_all(
        [
            Lead(project_id=shop.id, subscriber_id="web:a", channel="web", first_name="Ravi"),
            Lead(
                project_id=shop.id,
                subscriber_id="web:b",
                channel="web",
                email="meera@example.com",
                metadata_json={"notes": [{"id": "n1", "text": "VIP customer", "created_at_ms": 5}]},
            ),
            Lead(project_id=other.id, subscriber_id="web:z", channel="web"),
        ]
    )
    await db_session.commit()
    db_session.add_all(
        [
            Message(
                project_id=shop.id,
                subscriber_id="web:a",
                role="lead",
                text="Where is my REFUND for order 4521? It's been 10% late",
                created_at_ms=10,
            ),
            Message(
                project_id=other.id,
                subscriber_id="web:z",
                role="lead",
                text="refund please",
                created_at_ms=11,
            ),
        ]
    )
    await db_session.commit()

    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(shop.id)

    async def search(q: str) -> list[dict[str, object]]:
        res = await api_client.get("/api/inbox/search", params={"q": q})
        assert res.status_code == 200
        return res.json()

    refund = await search("refund")
    assert [r["subscriber_id"] for r in refund] == ["web:a"]
    assert refund[0]["match"] == "message" and "REFUND" in str(refund[0]["snippet"])
    assert [r["subscriber_id"] for r in await search("4521")] == ["web:a"]
    note = await search("vip")
    assert note[0]["subscriber_id"] == "web:b" and note[0]["match"] == "note"
    email = await search("meera@")
    assert email[0]["match"] == "contact" and email[0]["snippet"] == "Email: meera@example.com"
    assert [r["subscriber_id"] for r in await search("10%")] == ["web:a"]
    assert await search("_") == []
    assert await search("x") == []
