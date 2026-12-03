"""Bot health card: each bot turn is logged with the knowledge it used, then summarised."""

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
from app.models.knowledge import BotReplyLog, KnowledgeDoc, KnowledgeItem
from app.models.lead import Lead
from app.models.project import Project
from app.services.bot import embedder as embedder_mod
from app.services.bot import knowledge
from app.services.bot.embedder import DIM, to_bytes
from app.services.bot.health import DAY_MS, bot_health
from app.services.bot.respond import run_bot

NOW_MS = 1_800_000_000_000


class WordHash:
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
    embedder_mod.set_embedder(WordHash())
    knowledge.clear_cache()
    yield
    embedder_mod.set_embedder(None)
    knowledge.clear_cache()


async def test_bot_turns_are_logged_with_the_knowledge_used(
    db_session: AsyncSession, project: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project.ai_enabled = True
    project.bot_threshold = 0.5
    question, reply = "what are your opening hours", "We're open 9am to 6pm."
    vectors = np.vstack(
        [WordHash().embed([question], "query"), WordHash().embed([f"{question}\n{reply}"], "x")]
    )
    qa = KnowledgeItem(
        project_id=project.id,
        kind="qa",
        question=question,
        answer=reply,
        embedding=to_bytes(vectors),
        updated_at_ms=1,
    )
    db_session.add(qa)
    project.knowledge_version += 1
    lead = Lead(project_id=project.id, subscriber_id="web:1", channel="web", username="v")
    db_session.add(lead)
    await db_session.commit()

    with patch("app.services.bot.engine.generate_ai_reply", new=AsyncMock(return_value=None)):
        await run_bot(db_session, project, lead, "hi", NOW_MS)  # greeting: not counted
        await run_bot(db_session, project, lead, "What are your opening hours?", NOW_MS)
        await run_bot(db_session, project, lead, "do you sell gift cards", NOW_MS)

    logs = (await db_session.scalars(select(BotReplyLog).order_by(BotReplyLog.id))).all()
    assert [(r.kind, r.source, r.qa_ids, r.channel) for r in logs] == [
        ("answer", "qa", [qa.id], "web"),
        ("handoff", "handoff", [], "web"),
    ]


def _log(project: Project, kind: str, at: int, **kw: Any) -> BotReplyLog:
    return BotReplyLog(
        project_id=project.id,
        kind=kind,
        source=kw.get("source", "ai" if kind == "answer" else "handoff"),
        qa_ids=kw.get("qa_ids", []),
        doc_ids=kw.get("doc_ids", []),
        channel="web",
        created_at_ms=at,
    )


async def test_health_summarises_this_week_and_compares_with_last(
    db_session: AsyncSession, project: Project
) -> None:
    items = [
        KnowledgeItem(project_id=project.id, kind="qa", question=q, answer="a", updated_at_ms=1)
        for q in ("price?", "refund?", "never asked?")
    ]
    doc = KnowledgeDoc(project_id=project.id, filename="faq.pdf", status="ready", created_at_ms=1)
    db_session.add_all([*items, doc])
    await db_session.commit()
    price, refund, _ = (i.id for i in items)

    recent = NOW_MS - DAY_MS
    db_session.add_all(
        [
            _log(project, "answer", recent, source="qa", qa_ids=[price]),
            _log(project, "answer", recent, source="qa", qa_ids=[price]),
            _log(project, "answer", recent, qa_ids=[refund, price], doc_ids=[doc.id]),
            _log(project, "answer", recent, qa_ids=[999]),  # a Q&A deleted since
            _log(project, "handoff", recent),
            _log(project, "handoff", NOW_MS - 8 * DAY_MS),  # last week: 0% answered
        ]
    )
    await db_session.commit()

    h = await bot_health(db_session, project, NOW_MS)

    assert (h["total"], h["answered"], h["handed_off"], h["answer_rate"]) == (5, 4, 1, 80)
    assert (h["from_qa"], h["from_ai"], h["previous_answer_rate"]) == (2, 2, 0)
    assert [(q["question"], q["uses"]) for q in h["top_qas"]] == [("price?", 3), ("refund?", 1)]
    assert h["top_docs"] == [{"id": doc.id, "name": "faq.pdf", "uses": 1}]
    assert (h["qa_count"], h["unused_qas"]) == (3, 1)


async def test_health_endpoint_is_per_project(api_client: AsyncClient, project: Project) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    data = (await api_client.get("/api/knowledge/health")).json()
    assert (data["total"], data["answer_rate"], data["top_qas"]) == (0, None, [])
