"""Phase C: reports, auto category, similar / trending tickets, suggested reply, summary."""

import re
import zlib
from typing import Any
from unittest.mock import AsyncMock, patch

import fakeredis.aioredis
import numpy as np
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.knowledge import KnowledgeItem
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket, TicketEvent
from app.services import ticket_ai
from app.services import tickets as svc
from app.services.bot import embedder as embedder_mod
from app.services.bot import knowledge
from app.services.bot.embedder import DIM, to_bytes

NOW = 1_800_000_000_000
H = svc.HOUR_MS


class WordHashEmbedder:
    """Deterministic stand-in for e5: texts sharing words get similar vectors."""

    def embed(self, texts: list[str], kind: str) -> np.ndarray:
        out = np.zeros((len(texts), DIM), dtype=np.float32)
        for row, text in enumerate(texts):
            for word in re.findall(r"\w+", text.lower()):
                out[row, zlib.crc32(word.encode()) % DIM] += 1.0
            norm = np.linalg.norm(out[row])
            if norm:
                out[row] /= norm
        return out


@pytest.fixture(autouse=True)
def fake_embedder() -> Any:
    embedder_mod.set_embedder(WordHashEmbedder())
    knowledge.clear_cache()
    ticket_ai.clear_cache()
    yield
    embedder_mod.set_embedder(None)
    knowledge.clear_cache()
    ticket_ai.clear_cache()


@pytest.fixture(autouse=True)
def no_gemini(monkeypatch: pytest.MonkeyPatch) -> None:
    """Never call Google from tests, even if a key is in .env."""
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "")


@pytest.fixture
async def shop(db_session: AsyncSession) -> Project:
    project = Project(name="Shop", widget_key="key123", ai_enabled=True, bot_threshold=0.5)
    db_session.add(project)
    await db_session.commit()
    return project


async def _ticket(
    db: AsyncSession, project: Project, n: int, subject: str, at: int = NOW, **kw: Any
) -> Ticket:
    lead = Lead(project_id=project.id, subscriber_id=f"web:{n}", channel=kw.pop("channel", "web"))
    db.add(lead)
    await db.commit()
    ticket = await svc.create_ticket(
        db, project, lead, subject=subject, source="customer", actor="customer", at_ms=at
    )
    for key, value in kw.items():
        setattr(ticket, key, value)
    await db.commit()
    return ticket


async def test_report_numbers_and_previous_period(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    day = svc.DAY_MS
    # This week: replied in 2h and resolved in 10h (rated 5); replied late (30h); still waiting.
    await _ticket(
        db_session,
        shop,
        1,
        "refund please",
        NOW - 2 * day,
        first_response_at_ms=NOW - 2 * day + 2 * H,
        resolved_at_ms=NOW - 2 * day + 10 * H,
        status="resolved",
        rating=5,
        category="refund",
    )
    await _ticket(
        db_session,
        shop,
        2,
        "late parcel",
        NOW - 3 * day,
        first_response_at_ms=NOW - 3 * day + 30 * H,
        category="delivery",
        channel="instagram",
    )
    await _ticket(db_session, shop, 3, "help", NOW - 2 * H)  # not due yet: not counted for 24h
    # Last week: one ticket.
    await _ticket(db_session, shop, 4, "old one", NOW - 10 * day)

    report = await ticket_ai.ticket_report(db_session, shop, NOW, days=7)
    assert (report["opened"], report["resolved"]) == (3, 1)
    assert report["avg_first_reply_ms"] == 16 * H  # (2h + 30h) / 2
    assert report["on_time_rate"] == 0.5
    assert report["avg_resolve_ms"] == 10 * H
    assert (report["avg_rating"], report["ratings"]) == (5.0, 1)
    assert report["by_category"] == {"refund": 1, "delivery": 1, "other": 1}
    assert report["by_channel"] == {"web": 2, "instagram": 1}
    assert report["previous"]["opened"] == 1
    assert (report["open_now"], report["overdue_now"]) == (3, 1)  # #4 is overdue, unanswered


def test_keyword_categories_in_english_and_hinglish() -> None:
    assert ticket_ai.keyword_category("I want a refund for my order") == "refund"
    assert ticket_ai.keyword_category("mujhe paisa wapas chahiye") == "refund"
    assert ticket_ai.keyword_category("UPI payment deducted but order failed") == "payment"
    assert ticket_ai.keyword_category("parcel not delivered yet") == "delivery"
    assert ticket_ai.keyword_category("the bottle arrived broken") == "product issue"
    assert ticket_ai.keyword_category("can't login, OTP not coming") == "account"
    assert ticket_ai.keyword_category("hello there") is None
    assert ticket_ai.keyword_category("do you sell gift cards?") is None  # "card" isn't payment
    assert ticket_ai.keyword_category("I'll check later") is None  # "later" isn't "late"
    assert ticket_ai.keyword_category("order was returned") == "refund"


async def test_analyze_fingerprints_and_categorises_but_never_overrides_team(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    auto = await _ticket(db_session, shop, 1, "my parcel is not delivered")
    chosen = await _ticket(db_session, shop, 2, "refund for parcel")
    await svc.update_fields(db_session, chosen, "agent:a", NOW, category="delivery")
    await svc.update_fields(db_session, chosen, "agent:a", NOW, category="other")  # on purpose
    plain = await _ticket(db_session, shop, 3, "hello I have a question")

    assert await ticket_ai.analyze_pending(db_session, NOW) == 3
    for t in (auto, chosen, plain):
        await db_session.refresh(t)
        assert t.embedding is not None and t.analyzed_at_ms == NOW
    assert auto.category == "delivery"
    assert chosen.category == "other"  # a teammate picked it: the bot leaves it alone
    assert plain.category == "other"
    assert await ticket_ai.category_by_bot(db_session, auto) is True
    assert await ticket_ai.category_by_bot(db_session, chosen) is False
    event = await db_session.scalar(select(TicketEvent).where(TicketEvent.actor == "bot"))
    assert event is not None and event.data == {"old": "other", "new": "delivery"}
    assert auto.summary is None  # no Gemini key: no summary
    assert await ticket_ai.analyze_pending(db_session, NOW) == 0  # nothing left to do


async def test_similar_and_trending(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    alike = [
        await _ticket(db_session, shop, i, "payment failed money deducted from bank", NOW - i * H)
        for i in range(1, 5)
    ]
    other = await _ticket(db_session, shop, 9, "how do I change my address", NOW - H)
    old = await _ticket(
        db_session, shop, 10, "payment failed money deducted from bank", NOW - 9 * svc.DAY_MS
    )
    await ticket_ai.analyze_pending(db_session, NOW)

    similar = await ticket_ai.similar_tickets(db_session, alike[0], NOW)
    ids = [s["id"] for s in similar]
    assert sorted(ids) == sorted(t.id for t in alike[1:])  # not the address one, not 9 days old
    assert other.id not in ids and old.id not in ids

    groups = await ticket_ai.trending(db_session, shop, NOW)
    assert len(groups) == 1 and groups[0]["count"] == 4
    assert groups[0]["subject"] == "payment failed money deducted from bank"


def test_alike_needs_same_category_unless_nearly_identical() -> None:
    assert ticket_ai.alike(0.83, "payment", "payment") is True
    assert ticket_ai.alike(0.83, "payment", "delivery") is False
    assert ticket_ai.alike(0.83, "other", "other") is False
    assert ticket_ai.alike(0.95, "other", "delivery") is True


async def test_suggest_reply_from_knowledge(
    db_session: AsyncSession, shop: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    lead = Lead(project_id=shop.id, subscriber_id="web:q", channel="web")
    db_session.add(lead)
    fake = WordHashEmbedder()
    question, answer = "how long does delivery take", "Delivery takes 3 to 5 days."
    db_session.add(
        KnowledgeItem(
            project_id=shop.id,
            kind="qa",
            question=question,
            answer=answer,
            embedding=to_bytes(
                np.vstack(
                    [
                        fake.embed([question], "query"),
                        fake.embed([f"{question}\n{answer}"], "passage"),
                    ]
                )
            ),
            updated_at_ms=NOW,
        )
    )
    await db_session.commit()

    def says(text: str) -> Message:
        return Message(
            project_id=shop.id, subscriber_id="web:q", role="lead", text=text, created_at_ms=NOW
        )

    db_session.add(says("how long does delivery take?"))
    await db_session.commit()
    result = await ticket_ai.suggest_reply(db_session, shop, "web:q")
    assert result == {
        "status": "ok",
        "source": "qa",
        "text": answer,
        "matched_question": question,
        "question": "how long does delivery take?",
    }

    db_session.add(says("do you sell gift cards"))
    await db_session.commit()
    assert (await ticket_ai.suggest_reply(db_session, shop, "web:q"))["status"] == "not_found"


async def test_summary_with_gemini_key(
    db_session: AsyncSession,
    shop: Project,
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "key123")
    ticket = await _ticket(db_session, shop, 1, "bottle arrived broken")
    with patch(
        "app.services.ticket_ai.generate_ai_reply",
        new=AsyncMock(return_value=' "Bottle arrived broken; wants a replacement." '),
    ) as gen:
        await ticket_ai.analyze_pending(db_session, NOW)
    await db_session.refresh(ticket)
    assert ticket.summary == "Bottle arrived broken; wants a replacement."
    assert "bottle arrived broken" in gen.call_args.kwargs["conversation_history"][0]["text"]


async def test_insights_and_report_api(
    api_client: AsyncClient, db_session: AsyncSession, shop: Project
) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(shop.id)
    ticket = await _ticket(db_session, shop, 1, "parcel not delivered", svc.now_ms())
    db_session.add(
        Message(
            project_id=shop.id,
            subscriber_id=ticket.subscriber_id,
            role="lead",
            text="any update??",
            created_at_ms=ticket.created_at_ms + 1000,
        )
    )
    await db_session.commit()

    data = (await api_client.get(f"/api/tickets/{ticket.id}/insights")).json()
    assert data["latest_message"]["text"] == "any update??"
    assert (data["analyzed"], data["similar"], data["summary"]) == (False, [], None)

    report = (await api_client.get("/api/tickets/report?days=30")).json()
    assert report["opened"] == 1 and report["days"] == 30
    assert (await api_client.get("/api/tickets/trending")).json() == []
