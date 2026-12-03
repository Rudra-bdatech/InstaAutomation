"""Unanswered questions: grouping, "not relevant", and drafting answers from knowledge."""

import re
import zlib
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
import numpy as np
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.knowledge import BotMiss, KnowledgeItem
from app.models.project import Project
from app.services.bot import embedder as embedder_mod
from app.services.bot import knowledge
from app.services.bot.embedder import DIM, to_bytes
from app.services.bot.misses import new_miss, question_key, suggest_answer

GEMINI = "app.services.bot.misses.generate_ai_reply"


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


@pytest.fixture
async def admin(api_client: AsyncClient, project: Project) -> AsyncClient:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)
    return api_client


async def _miss(db: AsyncSession, project: Project, text: str, at: int) -> None:
    db.add(await new_miss(db, project.id, text, 0.5, "web", at))
    await db.commit()


def test_question_key_ignores_case_spacing_and_punctuation() -> None:
    assert question_key("What is locked pdf ?") == question_key("  what is  LOCKED pdf")
    assert question_key("refund milega kya??") == "refund milega kya"


async def test_groups_most_asked_first_and_not_relevant_stays_hidden(
    admin: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    await _miss(db_session, project, "who won the match", 1)
    await _miss(db_session, project, "What is locked pdf", 2)
    await _miss(db_session, project, "what is locked pdf ?", 3)
    await _miss(db_session, project, "do you sell gift cards", 4)

    groups = (await admin.get("/api/knowledge/misses/groups")).json()
    assert [(g["question"], g["count"]) for g in groups] == [
        ("what is locked pdf ?", 2),
        ("do you sell gift cards", 1),
        ("who won the match", 1),
    ]
    assert groups[0]["phrasings"] == ["what is locked pdf ?", "What is locked pdf"]

    # Not relevant: hidden now, and when asked again later.
    key = question_key("who won the match")
    await admin.post("/api/knowledge/misses/groups/ignore", json={"key": key})
    await _miss(db_session, project, "Who won the match?", 5)
    keys = [g["key"] for g in (await admin.get("/api/knowledge/misses/groups")).json()]
    assert key not in keys

    # Clear: removed now, but comes back if asked again.
    gift = question_key("do you sell gift cards")
    await admin.post("/api/knowledge/misses/groups/dismiss", json={"key": gift})
    keys = [g["key"] for g in (await admin.get("/api/knowledge/misses/groups")).json()]
    assert keys == [question_key("what is locked pdf")]
    ignored_rows = await db_session.scalars(select(BotMiss).where(BotMiss.ignored))
    assert len(list(ignored_rows)) == 2  # both "who won the match" rows kept, hidden


async def _knowledge(db: AsyncSession, project: Project) -> None:
    text = "Locked PDFs: visitors enter their email and a one-time code to open the PDF."
    db.add(
        KnowledgeItem(
            project_id=project.id,
            kind="chunk",
            text=text,
            embedding=to_bytes(WordHash().embed([text], "passage")),
            updated_at_ms=1,
        )
    )
    project.knowledge_version += 1
    await db.commit()


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        (
            '{"answer": "Visitors unlock it with their email and a code.", '
            '"alternates": ["locked pdf kya hai", "how does pdf locking work"]}',
            {
                "status": "ok",
                "answer": "Visitors unlock it with their email and a code.",
                "alternates": ["locked pdf kya hai", "how does pdf locking work"],
            },
        ),
        (
            '```json\n{"answer": "Use email + code.", "alternates": []}\n```',
            {"status": "ok", "answer": "Use email + code.", "alternates": []},
        ),
        ('{"covered": false, "answer": "", "alternates": []}', {"status": "not_found"}),
        ("NOT_FOUND", {"status": "not_found"}),
        (None, {"status": "error"}),
    ],
)
async def test_suggest_answer_from_knowledge(
    db_session: AsyncSession,
    project: Project,
    monkeypatch: pytest.MonkeyPatch,
    reply: str | None,
    expected: dict[str, Any],
) -> None:
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "key")
    await _knowledge(db_session, project)

    with patch(GEMINI, new=AsyncMock(return_value=reply)) as gen:
        result = await suggest_answer(db_session, project, "what is locked pdf")

    assert result == expected
    prompt = gen.call_args.kwargs["system_prompt"]
    assert "one-time code" in prompt and '"covered"' in prompt


async def test_suggest_needs_ai_key_and_knowledge(
    db_session: AsyncSession, project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "")
    assert await suggest_answer(db_session, project, "q") == {"status": "no_ai"}
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "key")
    assert await suggest_answer(db_session, project, "q") == {"status": "not_found"}


async def test_suggest_endpoint_runs_on_worker(
    admin: AsyncClient, project: Project, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    pool = MagicMock()
    job = MagicMock()
    job.result = AsyncMock(return_value={"status": "ok", "answer": "A", "alternates": []})
    pool.enqueue_job = AsyncMock(return_value=job)
    transport: Any = admin._transport
    transport.app.state.arq = pool

    resp = await admin.post("/api/knowledge/suggest", json={"question": " what is locked pdf "})

    assert resp.json()["answer"] == "A"
    pool.enqueue_job.assert_awaited_with("suggest_answer_job", project.id, "what is locked pdf")
