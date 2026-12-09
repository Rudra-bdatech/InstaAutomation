"""AI chat summary: parses Gemini's JSON and includes the team's internal notes."""

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project


async def test_summary_returns_three_parts(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    shop = Project(name="Shop")
    db_session.add(shop)
    await db_session.commit()
    db_session.add(
        Lead(
            project_id=shop.id,
            subscriber_id="web:s",
            channel="web",
            metadata_json={"notes": [{"author": "Udayan", "text": "Asked bank", "created_at_ms": 3}]},
        )
    )
    db_session.add_all(
        Message(project_id=shop.id, subscriber_id="web:s", role=role, text=t, created_at_ms=at)
        for role, t, at in [("lead", "Payment failed for #4521", 1), ("agent", "Send a screenshot", 2)]
    )
    await db_session.commit()

    seen: dict[str, Any] = {}

    async def fake_ai(**kwargs: Any) -> str:
        seen.update(kwargs)
        return '```json\n{"problem": "Payment failed for #4521", "done": "Asked for a screenshot",'\
            ' "waiting": "Customer to send it"}\n```'

    monkeypatch.setattr("app.services.chat_summary.generate_ai_reply", fake_ai)
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "test-key")
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(shop.id)
    r = await api_client.post("/api/inbox/threads/web:s/summary")
    assert r.json() == {
        "status": "ok",
        "problem": "Payment failed for #4521",
        "done": "Asked for a screenshot",
        "waiting": "Customer to send it",
    }
    transcript = seen["conversation_history"][0]["text"]
    assert "Internal note (Udayan): Asked bank" in transcript
    assert transcript.index("Customer:") < transcript.index("Internal note")


async def test_rewrite_keeps_draft_and_checks_style(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    shop = Project(name="Shop")
    db_session.add(shop)
    await db_session.commit()

    async def fake_ai(**kwargs: Any) -> str:
        assert "shorter" in kwargs["system_prompt"]
        return '"Refund for #4521 is on the way."'

    monkeypatch.setattr("app.services.chat_summary.generate_ai_reply", fake_ai)
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "test-key")
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(shop.id)
    r = await api_client.post(
        "/api/inbox/rewrite", json={"text": "hey so your refund #4521 is coming", "style": "shorter"}
    )
    assert r.json() == {"status": "ok", "text": "Refund for #4521 is on the way."}
    bad = await api_client.post("/api/inbox/rewrite", json={"text": "hi", "style": "rude"})
    assert bad.status_code == 422
