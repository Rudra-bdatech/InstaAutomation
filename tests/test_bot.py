"""Knowledge-base bot: answering, hand-off, ingestion, and the knowledge API."""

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
from app.models.knowledge import BotMiss, KnowledgeDoc, KnowledgeItem
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services import tickets
from app.services.bot import embedder as embedder_mod
from app.services.bot import ingest, knowledge, ticket_flow
from app.services.bot.embedder import DIM, from_bytes, to_bytes
from app.services.bot.engine import answer, is_greeting
from app.services.bot.respond import run_bot

NOW_MS = 1_800_000_000_000
GEMINI = "app.services.bot.engine.generate_ai_reply"
SEND_DM = "app.services.bot.respond.send_dm"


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
    yield
    embedder_mod.set_embedder(None)
    knowledge.clear_cache()


@pytest.fixture
def gemini_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "key123")


async def _project(db: AsyncSession, **kw: Any) -> Project:
    fields: dict[str, Any] = {
        "name": "Default",
        "ig_token": "tok",
        "ig_user_id": "me",
        "ai_enabled": True,
        "ai_system_prompt": "Be helpful.",
        "bot_threshold": 0.5,
    }
    fields.update(kw)
    project = Project(**fields)
    db.add(project)
    await db.commit()
    return project


async def _lead(db: AsyncSession, project: Project, **kw: Any) -> Lead:
    lead = Lead(
        project_id=project.id,
        subscriber_id=kw.pop("subscriber_id", "u1"),
        username="fan",
        last_inbound_at=kw.pop("last_inbound_at", NOW_MS - 1000),
        **kw,
    )
    db.add(lead)
    await db.commit()
    return lead


async def _qa(db: AsyncSession, project: Project, question: str, answer_text: str) -> None:
    fake = WordHashEmbedder()
    vectors = np.vstack(
        [fake.embed([question], "query"), fake.embed([f"{question}\n{answer_text}"], "passage")]
    )
    db.add(
        KnowledgeItem(
            project_id=project.id,
            kind="qa",
            question=question,
            answer=answer_text,
            embedding=to_bytes(vectors),
            updated_at_ms=NOW_MS,
        )
    )
    project.knowledge_version += 1
    await db.commit()


async def _bot_messages(db: AsyncSession) -> list[str]:
    msgs = await db.scalars(select(Message).where(Message.role == "bot").order_by(Message.id))
    return [m.text for m in msgs]


# --- answering without knowledge (the plain AI setter) ---------------------------------


async def test_no_knowledge_uses_plain_gemini_reply(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session)
    lead = await _lead(db_session, project)

    with (
        patch(GEMINI, new=AsyncMock(return_value="Hello!")) as gen,
        patch(SEND_DM, new=AsyncMock(return_value="mid-ai")),
    ):
        await run_bot(db_session, project, lead, "can you help me", NOW_MS)

    assert gen.call_args.kwargs["system_prompt"] == "Be helpful."
    msgs = list(await db_session.scalars(select(Message)))
    assert [(m.project_id, m.role, m.text, m.mid) for m in msgs] == [
        (project.id, "bot", "Hello!", "mid-ai")
    ]


@pytest.mark.parametrize(
    ("project_kw", "lead_kw"),
    [
        ({"ai_enabled": False}, {}),
        ({}, {"last_inbound_at": NOW_MS - 25 * 60 * 60 * 1000}),  # Instagram window closed
        ({}, {"bot_paused_at": NOW_MS - 60_000}),  # a human replied a minute ago
    ],
)
async def test_bot_stays_silent(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    gemini_key: None,
    project_kw: dict[str, Any],
    lead_kw: dict[str, Any],
) -> None:
    project = await _project(db_session, **project_kw)
    lead = await _lead(db_session, project, **lead_kw)

    with patch(GEMINI, new=AsyncMock(return_value="Hi!")) as gen:
        await run_bot(db_session, project, lead, "can you help me", NOW_MS)
        gen.assert_not_called()
    assert await _bot_messages(db_session) == []


@pytest.mark.parametrize("ai_down", [True, False])
async def test_nothing_to_answer_from_never_leaves_a_visitor_waiting(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    ai_down: bool,
) -> None:
    # No knowledge, and Gemini is down (or was never set up): the team takes it.
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "k" if ai_down else "")
    project = await _project(db_session)
    lead = await _lead(db_session, project, subscriber_id="web:v1", channel="web")
    with patch(GEMINI, new=AsyncMock(return_value=None)):
        await run_bot(db_session, project, lead, "can you help me", NOW_MS)
    await db_session.refresh(lead)
    assert lead.needs_human is True
    assert len(await _bot_messages(db_session)) == 1

    # On Instagram and the rest nothing is sent, but the chat still asks for a reply.
    fan = await _lead(db_session, project)
    with patch(GEMINI, new=AsyncMock(return_value=None)), patch(SEND_DM, new=AsyncMock()) as dm:
        await run_bot(db_session, project, fan, "can you help me", NOW_MS)
        dm.assert_not_called()
    await db_session.refresh(fan)
    assert fan.needs_human is True


async def test_bot_resumes_after_24h_pause(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session)
    lead = await _lead(db_session, project, bot_paused_at=NOW_MS - 25 * 60 * 60 * 1000)

    with (
        patch(GEMINI, new=AsyncMock(return_value="Back!")),
        patch(SEND_DM, new=AsyncMock(return_value="mid-r")),
    ):
        await run_bot(db_session, project, lead, "can you help me", NOW_MS)

    await db_session.refresh(lead)
    assert lead.bot_paused_at is None
    assert await _bot_messages(db_session) == ["Back!"]


async def test_instagram_send_failure_logged(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    from app.services.meta.client import MetaAPIError

    project = await _project(db_session)
    lead = await _lead(db_session, project)

    with (
        patch(GEMINI, new=AsyncMock(return_value="Hi!")),
        patch(SEND_DM, new=AsyncMock(side_effect=MetaAPIError(400, "blocked", code=551))),
    ):
        await run_bot(db_session, project, lead, "can you help me", NOW_MS)

    errors = list(await db_session.scalars(select(ErrorLog)))
    assert [(e.project_id, e.kind) for e in errors] == [(project.id, "ai_dm")]
    assert await _bot_messages(db_session) == []


# --- answering from knowledge ----------------------------------------------------------


async def test_strong_qa_match_answers_verbatim_without_gemini(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session)
    await _qa(db_session, project, "what are your opening hours", "We're open 9am to 6pm.")

    with patch(GEMINI, new=AsyncMock()) as gen:
        reply = await answer(db_session, project, [], "What are your opening hours?")
        gen.assert_not_called()
    assert reply is not None
    assert (reply.kind, reply.source, reply.text) == ("answer", "qa", "We're open 9am to 6pm.")


async def test_partial_match_asks_gemini_with_knowledge(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session, bot_threshold=0.3)
    await _qa(db_session, project, "what are your opening hours", "We're open 9am to 6pm.")

    with patch(GEMINI, new=AsyncMock(return_value="We open at 9 on Sunday too.")) as gen:
        reply = await answer(db_session, project, [], "are you open on sunday morning hours")

    assert reply is not None and (reply.kind, reply.source) == ("answer", "ai")
    prompt = gen.call_args.kwargs["system_prompt"]
    assert "Be helpful." in prompt and "We're open 9am to 6pm." in prompt and "HANDOFF" in prompt


async def test_gemini_handoff_then_followup_instead_of_silence(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session, bot_threshold=0.3, handoff_message="A human will reply.")
    await _qa(db_session, project, "what are your opening hours", "We're open 9am to 6pm.")
    lead = await _lead(db_session, project)
    await tickets.mark_online(project.id, "agent-1")  # team online: live hand-off, no ticket offer

    with (
        patch(GEMINI, new=AsyncMock(return_value="HANDOFF")) as gen,
        patch(SEND_DM, new=AsyncMock(side_effect=["m1", "m2"])),
    ):
        # Related to the knowledge, then unrelated: Gemini reads both and says HANDOFF.
        await run_bot(db_session, project, lead, "are you open on sunday morning hours", NOW_MS)
        await run_bot(db_session, project, lead, "do you sell gift cards", NOW_MS)
        assert gen.await_count == 2

    # The holding message once; then a short follow-up, never silence (QA I-04).
    assert await _bot_messages(db_session) == ["A human will reply.", ticket_flow.FOLLOWUP_REPLY]
    await db_session.refresh(lead)
    assert lead.needs_human is True
    misses = [m.question for m in await db_session.scalars(select(BotMiss))]
    assert misses == ["are you open on sunday morning hours", "do you sell gift cards"]


async def test_fact_inside_an_answer_goes_through_gemini_not_verbatim(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session, bot_threshold=0.3)
    await _qa(db_session, project, "course price", "Rs 4999 with a seven day refund window.")

    with patch(GEMINI, new=AsyncMock(return_value="Yes, within 7 days.")) as gen:
        reply = await answer(db_session, project, [], "seven day refund window")

    assert reply is not None and (reply.source, reply.text) == ("ai", "Yes, within 7 days.")
    assert gen.await_count == 1


async def test_gemini_unavailable_falls_back_to_stored_answer(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session, bot_threshold=0.2)
    await _qa(db_session, project, "what are your opening hours", "We're open 9am to 6pm.")

    with patch(GEMINI, new=AsyncMock(return_value=None)):  # error or free-tier limit
        reply = await answer(db_session, project, [], "are you open on sunday morning hours")
    assert reply is not None and (reply.source, reply.text) == ("qa", "We're open 9am to 6pm.")

    # A match only a little above the threshold isn't sure enough with no Gemini to check it:
    # the team takes the chat instead of risking a confident wrong answer.
    project.bot_threshold = 0.28
    with patch(GEMINI, new=AsyncMock(return_value=None)):
        reply = await answer(db_session, project, [], "are you open on sunday morning hours")
    assert reply is not None and reply.source == "handoff"


async def test_greeting_gets_greeting_reply(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = await _project(db_session, widget_settings={"greeting": "Hey! Ask me anything."})
    assert is_greeting("Hii!!") and is_greeting("good morning") and not is_greeting("hi, price?")
    reply = await answer(db_session, project, [], "Hello!")
    assert reply is not None and reply.text == "Hey! Ask me anything."


# --- ingestion -------------------------------------------------------------------------


def test_chunk_text_splits_long_text_with_overlap() -> None:
    words = [f"w{i}" for i in range(800)]
    chunks = ingest.chunk_text(" ".join(words), words=300, overlap=50)
    assert len(chunks) == 3
    assert chunks[0].split()[-50:] == chunks[1].split()[:50]
    assert ingest.chunk_text("short para.\n\nanother one.") == ["short para. another one."]


async def test_ingest_document_creates_chunks(db_session: AsyncSession) -> None:
    project = await _project(db_session)
    doc = KnowledgeDoc(
        project_id=project.id,
        filename="faq.md",
        content=b"# Shipping\n\nWe ship across India in 3-5 days.\n\nReturns within 7 days.",
        status="processing",
        created_at_ms=NOW_MS,
    )
    db_session.add(doc)
    await db_session.commit()

    await ingest.ingest_document(db_session, doc.id)

    await db_session.refresh(doc)
    await db_session.refresh(project)
    assert (doc.status, doc.chunk_count, doc.content) == ("ready", 1, None)
    assert project.knowledge_version == 1
    items = list(await db_session.scalars(select(KnowledgeItem)))
    assert [(i.kind, i.doc_id) for i in items] == [("chunk", doc.id)]
    assert "3-5 days" in (items[0].text or "")


@pytest.mark.parametrize(
    ("filename", "content", "error"),
    [
        ("blank.txt", b"   \n\n  ", "No extractable text"),
        ("broken.pdf", b"not a pdf", "Could not read this PDF"),
    ],
)
async def test_ingest_document_failures_are_reported(
    db_session: AsyncSession, filename: str, content: bytes, error: str
) -> None:
    project = await _project(db_session)
    doc = KnowledgeDoc(
        project_id=project.id,
        filename=filename,
        content=content,
        status="processing",
        created_at_ms=NOW_MS,
    )
    db_session.add(doc)
    await db_session.commit()

    await ingest.ingest_document(db_session, doc.id)

    await db_session.refresh(doc)
    assert doc.status == "failed" and error in (doc.error or "")
    assert list(await db_session.scalars(select(KnowledgeItem))) == []


async def test_embed_pending_items_embeds_all_phrasings(db_session: AsyncSession) -> None:
    project = await _project(db_session)
    db_session.add(
        KnowledgeItem(
            project_id=project.id,
            kind="qa",
            question="price?",
            alt_questions=["kitne ka hai", "cost"],
            answer="₹499",
            updated_at_ms=NOW_MS,
        )
    )
    await db_session.commit()

    assert await ingest.embed_pending_items(db_session, project.id) == 1

    item = await db_session.scalar(select(KnowledgeItem))
    assert item is not None and item.embedding is not None
    assert len(item.embedding) == 4 * DIM * 4  # three phrasings + the answer passage
    reply = await answer(db_session, project, [], "kitne ka hai")
    assert reply is not None and reply.text == "₹499"


# --- knowledge API ---------------------------------------------------------------------


@pytest.fixture
async def admin(api_client: AsyncClient, project: Project) -> AsyncClient:
    s = get_settings()
    resp = await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert resp.status_code == 200
    api_client.headers["X-Project-Id"] = str(project.id)
    return api_client


@pytest.fixture
def arq_pool(api_client: AsyncClient) -> MagicMock:
    pool = MagicMock()
    job = MagicMock()
    job.result = AsyncMock(return_value={"kind": "answer", "text": "ok", "matches": []})
    pool.enqueue_job = AsyncMock(return_value=job)
    transport: Any = api_client._transport
    transport.app.state.arq = pool
    return pool


async def test_qa_crud_queues_embedding(
    admin: AsyncClient, arq_pool: MagicMock, project: Project
) -> None:
    resp = await admin.post(
        "/api/knowledge/qa",
        json={"question": "Price?", "alt_questions": ["price?", " cost ", ""], "answer": "₹499"},
    )
    assert resp.status_code == 201
    created = resp.json()
    assert created["alt_questions"] == ["cost"] and created["indexed"] is False
    arq_pool.enqueue_job.assert_awaited_with("embed_knowledge_job", project.id)

    resp = await admin.patch(
        f"/api/knowledge/qa/{created['id']}",
        json={"question": "Price?", "alt_questions": [], "answer": "₹599"},
    )
    assert resp.json()["answer"] == "₹599"
    assert [q["answer"] for q in (await admin.get("/api/knowledge/qa")).json()] == ["₹599"]
    assert (await admin.delete(f"/api/knowledge/qa/{created['id']}")).status_code == 204
    assert (await admin.get("/api/knowledge/qa")).json() == []


async def test_document_upload_validation_and_queueing(
    admin: AsyncClient, arq_pool: MagicMock
) -> None:
    bad = await admin.post("/api/knowledge/docs", files={"file": ("x.exe", b"MZ", "a/b")})
    assert bad.status_code == 400
    big = b"x" * (10 * 1024 * 1024 + 1)
    too_big = await admin.post("/api/knowledge/docs", files={"file": ("a.txt", big, "text/plain")})
    assert too_big.status_code == 413

    ok = await admin.post(
        "/api/knowledge/docs", files={"file": ("../../faq.txt", b"hello", "text/plain")}
    )
    assert ok.status_code == 201
    doc = ok.json()
    assert (doc["filename"], doc["status"]) == ("faq.txt", "processing")
    arq_pool.enqueue_job.assert_awaited_with("ingest_document_job", doc["id"])


async def test_test_endpoint_runs_on_worker(
    admin: AsyncClient, arq_pool: MagicMock, project: Project
) -> None:
    resp = await admin.post("/api/knowledge/test", json={"question": "price?"})
    assert resp.json()["text"] == "ok"
    arq_pool.enqueue_job.assert_awaited_with("test_bot_answer", project.id, "price?")


async def test_knowledge_is_isolated_per_project(
    admin: AsyncClient, db_session: AsyncSession, arq_pool: MagicMock
) -> None:
    other = Project(name="Other")
    db_session.add(other)
    await db_session.commit()
    db_session.add(
        KnowledgeItem(
            project_id=other.id, kind="qa", question="q", answer="secret", updated_at_ms=1
        )
    )
    await db_session.commit()
    item = await db_session.scalar(select(KnowledgeItem))
    assert item is not None

    assert (await admin.get("/api/knowledge/qa")).json() == []
    resp = await admin.patch(
        f"/api/knowledge/qa/{item.id}", json={"question": "q", "answer": "mine now"}
    )
    assert resp.status_code == 404


async def test_project_api_saves_bot_settings(admin: AsyncClient, project: Project) -> None:
    resp = await admin.patch(
        f"/api/projects/{project.id}",
        json={"ai_enabled": True, "ai_system_prompt": "Be concise.", "bot_threshold": 0.8},
    )
    assert resp.status_code == 200
    data = (await admin.get(f"/api/projects/{project.id}")).json()
    assert (data["ai_enabled"], data["ai_system_prompt"], data["bot_threshold"]) == (
        True,
        "Be concise.",
        0.8,
    )
    assert "ig_token" not in data


async def test_bulk_qa_import_creates_items_and_enqueues_once(
    admin: AsyncClient, arq_pool: MagicMock, project: Project
) -> None:
    resp = await admin.post(
        "/api/knowledge/qa/bulk",
        json={
            "items": [
                {
                    "question": "What is a funnel?",
                    "alt_questions": ["funnel kya hota hai?", "What is a funnel?"],
                    "answer": "A lead magnet flow.",
                },
                {
                    "question": "Pricing?",
                    "alt_questions": [],
                    "answer": "Free tier available.",
                },
            ]
        },
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["created"] == 2
    assert body["items"][0]["alt_questions"] == ["funnel kya hota hai?"]
    arq_pool.enqueue_job.assert_awaited_once_with("embed_knowledge_job", project.id)
    listed = (await admin.get("/api/knowledge/qa")).json()
    assert len(listed) == 2

    empty = await admin.post("/api/knowledge/qa/bulk", json={"items": []})
    assert empty.status_code == 422


async def test_url_sync_and_replace_doc(
    admin: AsyncClient, db_session: AsyncSession, arq_pool: MagicMock, project: Project
) -> None:
    from app.services.bot.crawler import sync_url_doc

    bad = await admin.post("/api/knowledge/urls", json={"url": "http://127.0.0.1:8000/secret"})
    assert bad.status_code == 400

    created = await admin.post(
        "/api/knowledge/urls",
        json={"url": "https://funnels.co.in/help-knowledge-base.txt"},
    )
    assert created.status_code == 201
    doc = created.json()
    assert doc["source_url"] == "https://funnels.co.in/help-knowledge-base.txt"
    arq_pool.enqueue_job.assert_awaited_with("sync_url_doc_job", doc["id"])

    sample_text = "Funnels lets you share Locked PDFs and collect leads automatically. " * 4
    with patch(
        "app.services.bot.crawler.fetch_page",
        new=AsyncMock(return_value=(sample_text, "")),
    ):
        assert await sync_url_doc(db_session, doc["id"]) is True
        # Second sync with identical content skips re-embedding.
        assert await sync_url_doc(db_session, doc["id"]) is False

    sync_now = await admin.post(f"/api/knowledge/docs/{doc['id']}/sync")
    assert sync_now.status_code == 200
    assert sync_now.json()["status"] == "processing"

    # Uploaded local file can be replaced in-place.
    up = await admin.post(
        "/api/knowledge/docs",
        files={"file": ("v1.txt", b"hello v1", "text/plain")},
    )
    assert up.status_code == 201
    up_id = up.json()["id"]
    rep = await admin.post(
        f"/api/knowledge/docs/{up_id}/replace",
        files={"file": ("v2.txt", b"hello v2", "text/plain")},
    )
    assert rep.status_code == 200
    assert rep.json()["filename"] == "v2.txt"
    arq_pool.enqueue_job.assert_awaited_with("ingest_document_job", up_id)


async def test_bot_reply_attaches_source_citations(
    db_session: AsyncSession, gemini_key: None, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    p = await _project(db_session)
    doc = KnowledgeDoc(
        project_id=p.id,
        filename="funnels.co.in/pricing",
        source_url="https://funnels.co.in/pricing",
        status="ready",
        chunk_count=1,
        created_at_ms=NOW_MS,
    )
    db_session.add(doc)
    await db_session.flush()
    fake = WordHashEmbedder()
    chunk_text_val = "Pro plan cost per month is $29 and includes unlimited locked PDFs."
    vec = fake.embed([chunk_text_val], "passage")
    db_session.add(
        KnowledgeItem(
            project_id=p.id,
            kind="chunk",
            doc_id=doc.id,
            text=chunk_text_val,
            embedding=to_bytes(vec),
            updated_at_ms=NOW_MS,
        )
    )
    lead = await _lead(db_session, p, subscriber_id="web:v1", channel="web")

    with patch(GEMINI, new=AsyncMock(return_value="The **Pro plan** is $29/month [1].")):
        await run_bot(db_session, p, lead, "Pro plan cost per month?", NOW_MS)

    saved = await db_session.scalar(
        select(Message).where(Message.project_id == p.id, Message.role == "bot")
    )
    assert saved is not None
    assert saved.text == "The **Pro plan** is $29/month. [1]"
    assert saved.attachments == [
        {
            "type": "source",
            "n": 1,
            "label": "funnels.co.in/pricing",
            "url": "https://funnels.co.in/pricing",
        },
        {"type": "actions", "kind": "solved"},  # "Did this solve your issue?" buttons
    ]

    # A reply that cites nothing (small talk) carries no sources.
    with patch(GEMINI, new=AsyncMock(return_value="Happy to help with pricing!")):
        await run_bot(db_session, p, lead, "Pro plan cost per month?", NOW_MS + 1)
    last = await db_session.scalar(
        select(Message)
        .where(Message.project_id == p.id, Message.role == "bot")
        .order_by(Message.id.desc())
    )
    assert last is not None and last.attachments == [{"type": "actions", "kind": "solved"}]


async def test_one_link_holds_a_whole_help_site(
    admin: AsyncClient, db_session: AsyncSession, arq_pool: MagicMock, project: Project
) -> None:
    from app.services.bot import crawler

    texts = {
        "https://help.shop.com/docs": ("Welcome to Shop help. " * 10, "Welcome"),
        "https://help.shop.com/docs/a": ("Shipping takes three days everywhere. " * 10, "Shipping"),
        "https://help.shop.com/docs/b": ("Returns are free for thirty days. " * 10, "Returns"),
    }
    fetch = AsyncMock(side_effect=lambda url: texts[url])
    site = await admin.post("/api/knowledge/urls", json={"url": "https://help.shop.com/docs"})
    assert site.status_code == 201 and site.json()["whole_site"] is True
    sid = site.json()["id"]
    arq_pool.enqueue_job.assert_awaited_with("sync_url_doc_job", sid)

    listed = ["https://help.shop.com/docs/a", "https://help.shop.com/docs/b"]
    with patch.object(crawler, "fetch_page", fetch), patch.object(
        crawler, "discover_pages", AsyncMock(return_value=listed)
    ):
        await crawler.sync_source(db_session, sid)
    rows = (await admin.get("/api/knowledge/docs")).json()
    assert len(rows) == 1  # one row for the whole site
    assert [p["title"] for p in rows[0]["pages"]] == ["Shipping", "Returns"]
    assert rows[0]["chunk_count"] == sum(p["chunk_count"] for p in rows[0]["pages"]) + 1

    # The Returns page was taken down: the next sync drops it on its own.
    with patch.object(crawler, "fetch_page", fetch), patch.object(
        crawler, "discover_pages", AsyncMock(return_value=listed[:1])
    ):
        await crawler.sync_source(db_session, sid)
    rows = (await admin.get("/api/knowledge/docs")).json()
    assert [p["title"] for p in rows[0]["pages"]] == ["Shipping"]

    assert (await admin.delete(f"/api/knowledge/docs/{sid}")).status_code == 204
    assert (await db_session.scalars(select(KnowledgeDoc))).all() == []

    single = await admin.post(
        "/api/knowledge/urls", json={"url": "https://help.shop.com/one", "whole_site": False}
    )
    assert single.json()["whole_site"] is False and "pages" not in single.json()


async def test_knowledge_version_bumps_never_lose_one(db_session: AsyncSession) -> None:
    from app.services.bot.version import bump_knowledge_version

    project = await _project(db_session)
    start = project.knowledge_version
    stale = await db_session.get(Project, project.id)  # a long job read it earlier
    assert stale is not None
    await bump_knowledge_version(db_session, project)
    await bump_knowledge_version(db_session, stale)
    await db_session.commit()
    assert project.knowledge_version == stale.knowledge_version == start + 2


async def test_document_job_that_crashes_is_marked_failed(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.workers import tasks

    project = await _project(db_session)
    doc = KnowledgeDoc(
        project_id=project.id, filename="a.pdf", status="processing", content=b"x",
        created_at_ms=NOW_MS,
    )
    db_session.add(doc)
    await db_session.commit()

    class _Session:
        async def __aenter__(self) -> AsyncSession:
            return db_session

        async def __aexit__(self, *_: Any) -> None:
            return None

    monkeypatch.setattr(tasks, "AsyncSessionLocal", _Session)
    with patch.object(tasks, "ingest_document", new=AsyncMock(side_effect=RuntimeError("boom"))):
        await tasks.ingest_document_job({}, doc.id)
    await db_session.refresh(doc)
    assert doc.status == "failed" and doc.content is None
    assert doc.error is not None and "try uploading it again" in doc.error.lower()



# --- Q&A audience, ratings, "not used lately", and unticked site pages -----------------


async def _qa_for(db: AsyncSession, project: Project, q: str, a: str, audience: str) -> None:
    await _qa(db, project, q, a)
    item = await db.scalar(select(KnowledgeItem).where(KnowledgeItem.question == q))
    assert item is not None
    item.audience = audience
    project.knowledge_version += 1
    await db.commit()


async def test_qa_audience_decides_who_gets_the_answer(db_session: AsyncSession) -> None:
    from app.services.bot.knowledge import get_index, search

    project = await _project(db_session)
    await _qa_for(db_session, project, "refund approval steps", "Ask Priya in finance.", "team")
    await _qa_for(db_session, project, "how to change my plan", "Settings, then Plan.", "signed_in")

    visitor = await answer(db_session, project, [], "refund approval steps")
    assert visitor is None or "Priya" not in visitor.text  # team only: never told to customers
    anon = await answer(db_session, project, [], "how to change my plan")
    assert anon is None or "Settings, then Plan" not in anon.text
    member = await answer(db_session, project, [], "how to change my plan", signed_in=True)
    assert member is not None and member.text == "Settings, then Plan."

    # Team tools (reply drafts) still see the team-only answer.
    index = await get_index(db_session, project)
    vec = WordHashEmbedder().embed(["refund approval steps"], "query")[0]
    assert search(index, vec, include_internal=True)[0].entry.answer == "Ask Priya in finance."


async def test_qa_audience_is_saved_from_the_editor(
    admin: AsyncClient, arq_pool: MagicMock
) -> None:
    resp = await admin.post(
        "/api/knowledge/qa", json={"question": "Q?", "answer": "A", "audience": "team"}
    )
    assert resp.status_code == 201 and resp.json()["audience"] == "team"
    qid = resp.json()["id"]
    resp = await admin.patch(
        f"/api/knowledge/qa/{qid}", json={"question": "Q?", "answer": "A", "audience": "signed_in"}
    )
    assert resp.json()["audience"] == "signed_in"
    bad = await admin.patch(
        f"/api/knowledge/qa/{qid}", json={"question": "Q?", "answer": "A", "audience": "boss"}
    )
    assert bad.status_code == 422
    plain = await admin.post("/api/knowledge/qa", json={"question": "P?", "answer": "B"})
    assert plain.json()["audience"] == "everyone"


async def test_qa_list_shows_ratings_and_unused_answers(
    admin: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    import time

    from app.models.knowledge import BotReplyLog

    now = int(time.time() * 1000)
    day = 86_400_000
    used = KnowledgeItem(project_id=project.id, kind="qa", question="Gift wrap?", answer="Rs 49",
                         updated_at_ms=now - 200 * day)
    old = KnowledgeItem(project_id=project.id, kind="qa", question="Fax number?", answer="None",
                        updated_at_ms=now - 200 * day)
    new = KnowledgeItem(project_id=project.id, kind="qa", question="New offer?", answer="10% off",
                        updated_at_ms=now - 2 * day)
    db_session.add_all([used, old, new])
    await db_session.commit()

    def log(at: int, feedback: str | None, qa_ids: list[int], kind: str = "answer") -> BotReplyLog:
        return BotReplyLog(project_id=project.id, kind=kind, source="qa", qa_ids=qa_ids,
                           doc_ids=[], channel="web", feedback=feedback, created_at_ms=at)

    db_session.add_all([
        log(now - day, "solved", [used.id]),
        log(now - 3 * day, "not_solved", [used.id]),
        log(now - 5 * day, "not_solved", [used.id]),
        log(now - 6 * day, None, [used.id, used.id]),  # counted once
        log(now - 120 * day, "solved", [old.id]),  # too long ago: "old" is unused lately
        log(now - day, None, [old.id], kind="handoff"),  # a handoff isn't a use
    ])
    await db_session.commit()

    rows = {r["question"]: r for r in (await admin.get("/api/knowledge/qa")).json()}
    g = rows["Gift wrap?"]
    assert (g["uses"], g["solved"], g["not_solved"], g["stale"]) == (4, 1, 2, 0)
    assert g["last_used_at_ms"] == now - day
    assert rows["Fax number?"]["uses"] == 0 and rows["Fax number?"]["stale"] == 1
    assert rows["New offer?"]["stale"] == 0  # too new to call unused


async def test_unticked_site_page_stays_out_until_ticked_again(
    admin: AsyncClient, db_session: AsyncSession, arq_pool: MagicMock
) -> None:
    from app.services.bot import crawler

    texts = {
        "https://help.shop.com/docs": ("Welcome to Shop help. " * 10, "Welcome"),
        "https://help.shop.com/docs/a": ("Shipping takes three days everywhere. " * 10, "Shipping"),
        "https://help.shop.com/docs/jobs": ("We are hiring engineers. " * 10, "Careers"),
    }
    fetch = AsyncMock(side_effect=lambda url: texts[url])
    listed = ["https://help.shop.com/docs/a", "https://help.shop.com/docs/jobs"]
    sid = (await admin.post("/api/knowledge/urls", json={"url": "https://help.shop.com/docs"})).json()["id"]

    async def sync() -> None:
        with patch.object(crawler, "fetch_page", fetch), patch.object(
            crawler, "discover_pages", AsyncMock(return_value=listed)
        ):
            await crawler.sync_source(db_session, sid)

    await sync()
    jobs = "https://help.shop.com/docs/jobs"
    resp = await admin.post(
        f"/api/knowledge/docs/{sid}/pages", json={"url": jobs, "include": False}
    )
    assert resp.status_code == 200
    assert [p["title"] for p in resp.json()["pages"]] == ["Shipping"]
    assert resp.json()["skipped_pages"] == [jobs]
    hiring = await db_session.scalar(
        select(KnowledgeItem).where(KnowledgeItem.text.contains("hiring"))
    )
    assert hiring is None  # the bot forgot it

    await sync()  # the site still lists it, but it stays out
    rows = (await admin.get("/api/knowledge/docs")).json()
    assert [p["title"] for p in rows[0]["pages"]] == ["Shipping"]

    # Only a page that was unticked can be ticked back: no new addresses through here.
    sneaky = await admin.post(
        f"/api/knowledge/docs/{sid}/pages", json={"url": "http://169.254.169.254/", "include": True}
    )
    assert sneaky.status_code == 404

    back = await admin.post(f"/api/knowledge/docs/{sid}/pages", json={"url": jobs, "include": True})
    assert back.status_code == 200 and back.json()["skipped_pages"] == []
    page_id = next(p["id"] for p in back.json()["pages"] if p["url"] == jobs)
    arq_pool.enqueue_job.assert_awaited_with("sync_url_doc_job", page_id)

    # A single-page link, or another project's site, has no pages to tick.
    one = (await admin.post(
        "/api/knowledge/urls", json={"url": "https://help.shop.com/one", "whole_site": False}
    )).json()["id"]
    assert (await admin.post(
        f"/api/knowledge/docs/{one}/pages", json={"url": jobs, "include": False}
    )).status_code == 404


# --- QA regression tests (I-01, I-03, I-09) --------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("HANDOFF", True),
        ("handoff", True),
        ("HANDOF", True),
        ("HANDFOFF", True),
        ("HANDOFFF.", True),
        ("hand_off", True),
        ("HAND OFF", True),
        ("HANDOFF This is not in the knowledge", True),
        ("HANDOFF - not covered", True),
        ("**HANDOFF**", True),
        ("I don't have that information. HANDOFF", True),
        ("Handoff happens when our team joins the chat.", False),
        ("To hand off a lead, open Settings.", False),
        ("Funnels lets you build lead magnet pages.", False),
    ],
)
def test_is_handoff_reply_catches_typos_without_false_positives(
    raw: str, expected: bool
) -> None:
    from app.services.bot.engine import is_handoff_reply

    assert is_handoff_reply(raw) is expected


@pytest.mark.parametrize("token", ["HANDOF", "HANDFOFF"])
async def test_misspelled_handoff_token_never_leaks_to_user(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    gemini_key: None,
    token: str,
) -> None:
    project = await _project(db_session, bot_threshold=0.3, handoff_message="A human will reply.")
    await _qa(db_session, project, "what are your opening hours", "We're open 9am to 6pm.")

    with patch(GEMINI, new=AsyncMock(return_value=token)):
        reply = await answer(db_session, project, [], "are you open on sunday morning hours")

    assert reply is not None
    assert reply.kind == "handoff"
    assert reply.source == "handoff"
    assert reply.text == "A human will reply."


async def test_generate_ai_reply_retries_transient_error_and_uses_800_max_tokens(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.ai import setter

    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "key123")
    monkeypatch.setattr(get_settings(), "GEMINI_MODEL", "gemini-test")
    monkeypatch.setattr(get_settings(), "GEMINI_FALLBACK_MODEL", "")

    calls: list[dict[str, Any]] = []

    class _FakeResp:
        def __init__(self, status_code: int, body: dict[str, Any]) -> None:
            self.status_code = status_code
            self._body = body
            self.text = str(body)

        def json(self) -> dict[str, Any]:
            return self._body

    class _FakeClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "_FakeClient":
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def post(self, url: str, params: dict[str, Any], json: dict[str, Any]) -> _FakeResp:
            calls.append(json)
            if len(calls) == 1:
                return _FakeResp(429, {"error": "rate limit"})
            return _FakeResp(
                200,
                {"candidates": [{"content": {"parts": [{"text": "Recovered answer."}]}}]},
            )

    with (
        patch("app.services.ai.setter.httpx.AsyncClient", _FakeClient),
        patch("app.services.ai.setter.asyncio.sleep", new=AsyncMock()),
    ):
        result = await setter.generate_ai_reply(
            system_prompt="Be helpful.",
            conversation_history=[{"role": "user", "text": "hi"}],
        )

    assert result == "Recovered answer."
    assert len(calls) == 2
    assert calls[0]["generationConfig"]["maxOutputTokens"] == 800


def test_chunk_text_splits_yaml_topics_individually() -> None:
    sample = (
        "version: '2.0'\n"
        "topics:\n"
        '  - id: "alpha"\n'
        '    topic: "Alpha"\n'
        '    answer: "First topic answer."\n\n'
        '  - id: "beta"\n'
        '    topic: "Beta"\n'
        '    answer: "Second topic answer."\n\n'
        '  - id: "gamma"\n'
        '    topic: "Gamma"\n'
        '    answer: "Third topic answer."\n'
    )
    chunks = ingest.chunk_text(sample)
    assert len(chunks) == 3
    assert '"alpha"' in chunks[0] and '"beta"' not in chunks[0]
    assert '"beta"' in chunks[1] and '"gamma"' not in chunks[1]
    assert '"gamma"' in chunks[2]


@pytest.mark.parametrize(
    ("question", "expected"),
    [
        ("instant resource delivery setup", "English"),
        ("footer links setup", "English"),
        ("How do I connect Zapier?", "English"),
        ("logo kaise add karein?", "Hinglish"),
        ("AI se funnel kaise banayein?", "Hinglish"),
        ("pehla funnel kaise banayein?", "Hinglish"),
        ("फ़नल क्या होता है?", "Hindi"),
    ],
)
def test_detect_reply_language_matches_latest_message(question: str, expected: str) -> None:
    from app.services.bot.engine import detect_reply_language

    assert detect_reply_language(question) == expected


async def test_grounded_prompt_forces_latest_message_language_over_history(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session, bot_threshold=0.3)
    await _qa(
        db_session,
        project,
        "instant resource delivery setup",
        "Open the Delivery email tab and add your resource link.",
    )
    history = [
        {"role": "lead", "text": "logo kaise add karein?"},
        {"role": "bot", "text": "Brand settings mein jaakar logo upload karein."},
    ]
    with patch(GEMINI, new=AsyncMock(return_value="Open the Delivery email tab.")) as gen:
        await answer(
            db_session,
            project,
            history,
            "please explain resource delivery email tab link for new subscribers",
        )
    prompt = gen.call_args.kwargs["system_prompt"]
    assert "Reply language for the customer's LATEST message: English." in prompt


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("asdfghjkl qwerty", True),
        ("asdfghjkl", True),
        ("zxcvbnm", True),
        ("bcdfghjklmnp", True),
        ("What is the pricing?", False),
        ("property", False),
        ("Liberty", False),
        ("qwerty", True),
        ("logo kaise add karein?", False),
        ("AI se funnel kaise banayein?", False),
        ("help with smtp setup", False),
        ("TKT-10042", False),
        ("hi", False),
        ("फ़नल क्या होता है?", False),
    ],
)
def test_is_gibberish_catches_keyboard_smash_only(text: str, expected: bool) -> None:
    from app.services.bot.engine import is_gibberish

    assert is_gibberish(text) is expected


async def test_gibberish_asks_for_clarification_without_ticket_or_miss(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session, bot_threshold=0.3)
    lead = await _lead(db_session, project)

    with (
        patch(GEMINI, new=AsyncMock()) as gen,
        patch(SEND_DM, new=AsyncMock(return_value="mid-g")),
    ):
        await run_bot(db_session, project, lead, "asdfghjkl qwerty", NOW_MS)
        gen.assert_not_called()

    await db_session.refresh(lead)
    assert lead.needs_human is False
    assert await _bot_messages(db_session) == [
        "Sorry, I didn't quite understand that. Could you rephrase your question?"
    ]
    assert list(await db_session.scalars(select(BotMiss))) == []






# --- Funnels QA report, second pass (I-04, I-08, I-01 fallback, I-11) ----------------------

TOPIC_FILE = """topics:
  - id: "what-is-a-funnel"
    topic: "What is a funnel?"
    questions:
      - "What is a funnel?"
    answer: >
      A funnel is a useful resource offered in exchange for an email address.
      It gives you a reason to follow up.
    source: "app/(marketing)/learn/page.tsx"

  - id: "connect-zapier"
    topic: "Connect Zapier"
    answer: "Use Zapier to send new signups to thousands of other apps."
    source: "app/api/zapier/route.ts"
"""


async def _topic_chunks(db: AsyncSession, project: Project) -> None:
    doc = KnowledgeDoc(
        project_id=project.id, filename="help.txt", status="ready", chunk_count=2,
        created_at_ms=NOW_MS,
    )
    db.add(doc)
    await db.flush()
    fake = WordHashEmbedder()
    for chunk in ingest.chunk_text(TOPIC_FILE):
        db.add(
            KnowledgeItem(
                project_id=project.id, kind="chunk", doc_id=doc.id, text=chunk,
                embedding=to_bytes(fake.embed([chunk], "passage")), updated_at_ms=NOW_MS,
            )
        )
    project.knowledge_version += 1
    await db.commit()


def test_topic_file_drops_code_source_lines_and_keeps_answers() -> None:
    from app.services.bot.engine import topic_answer

    chunks = ingest.chunk_text(TOPIC_FILE)
    assert len(chunks) == 2
    assert all("source:" not in c and "route.ts" not in c for c in chunks)
    assert topic_answer(chunks[0]) == (
        "A funnel is a useful resource offered in exchange for an email address. "
        "It gives you a reason to follow up."
    )
    assert topic_answer(chunks[1]) == "Use Zapier to send new signups to thousands of other apps."


async def test_gemini_down_answers_from_the_topic_files_own_answer(
    db_session: AsyncSession, gemini_key: None
) -> None:
    project = await _project(db_session, bot_threshold=0.3)
    await _topic_chunks(db_session, project)

    with patch(GEMINI, new=AsyncMock(return_value=None)):  # error or free-tier limit
        reply = await answer(db_session, project, [], "What is a funnel?")

    assert reply is not None and reply.kind == "answer"
    assert reply.text.startswith("A funnel is a useful resource")


async def test_off_topic_gets_a_polite_line_not_the_team(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session, bot_threshold=0.99)  # nothing counts as relevant
    await _topic_chunks(db_session, project)
    lead = await _lead(db_session, project)
    polite = "OFFTOPIC: I can only help with questions about Funnels. What do you need?"

    with (
        patch(GEMINI, new=AsyncMock(return_value=polite)) as gen,
        patch(SEND_DM, new=AsyncMock(return_value="mid-o")),
    ):
        await run_bot(db_session, project, lead, "what is the weather in Kolkata", NOW_MS)

    # Gemini still read the nearest knowledge (it can't judge without it) ...
    assert "Knowledge:" in gen.await_args.kwargs["system_prompt"]
    # ... and the customer gets the polite line: no marker, no team hand-off, no miss.
    assert await _bot_messages(db_session) == [
        "I can only help with questions about Funnels. What do you need?"
    ]
    await db_session.refresh(lead)
    assert lead.needs_human is False
    assert list(await db_session.scalars(select(BotMiss))) == []


def test_grounding_rules_cover_near_misses_account_data_and_people() -> None:
    from app.services.bot.engine import GROUNDING_RULES

    assert "Zapier" in GROUNDING_RULES
    assert "account data" in GROUNDING_RULES
    assert "OFFTOPIC:" in GROUNDING_RULES
    assert "human agent" in GROUNDING_RULES


def test_made_up_links_lose_their_url_real_ones_stay() -> None:
    from app.services.bot.engine import drop_unknown_links

    knowledge = ["Book a call at https://cal.com/funnels or read [docs](https://funnels.co.in/help)."]
    reply = (
        "Use [Kit](https://example.com) or [book a call](https://cal.com/funnels), "
        "see [help](https://funnels.co.in/help)."
    )
    assert drop_unknown_links(reply, knowledge) == (
        "Use Kit or [book a call](https://cal.com/funnels), see [help](https://funnels.co.in/help)."
    )


async def test_prompt_names_the_business(db_session: AsyncSession, gemini_key: None) -> None:
    project = await _project(db_session, name="Funnels", bot_threshold=0.3)
    await _topic_chunks(db_session, project)
    with patch(GEMINI, new=AsyncMock(return_value="A funnel is a resource [1].")) as gen:
        await answer(db_session, project, [], "What is a funnel?")
    assert "The business is called Funnels." in gen.await_args.kwargs["system_prompt"]


def test_topic_phrasings_are_searched_like_qa_phrasings() -> None:
    from app.services.bot.ingest import topic_phrasings

    chunk = ingest.chunk_text(TOPIC_FILE + """
  - id: "what-works-best"
    topic: "What works best?"
    questions:
      - "What funnels work best?"
      - 'kaun sa funnel format best hai?'
    answer: "Quality beats size."
""")[2]
    assert topic_phrasings(chunk) == [
        "What works best?", "What funnels work best?", "kaun sa funnel format best hai?"
    ]


async def test_uploaded_topic_file_stores_a_vector_per_listed_question(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = await _project(db_session)
    doc = KnowledgeDoc(
        project_id=project.id, filename="help.txt", status="processing",
        content=TOPIC_FILE.encode(), created_at_ms=NOW_MS,
    )
    db_session.add(doc)
    await db_session.commit()

    await ingest.ingest_document(db_session, doc.id)

    items = list(await db_session.scalars(select(KnowledgeItem).order_by(KnowledgeItem.id)))
    # Each topic: its own vector + its title (topic 1's only question repeats the title, so
    # it is stored once).
    assert [len(from_bytes(i.embedding)) for i in items] == [2, 2]
    index = await knowledge.get_index(db_session, project)
    assert {e.item_id for e in index.entries} == {i.id for i in items}


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("What is the par value?", "English"),
        ("What is the PE ratio?", "English"),
        ("funnel ko page pe lagana", "Hinglish"),
        ("price kya hai", "Hinglish"),
    ],
)
def test_short_hindi_words_that_are_also_english_need_company(text: str, expected: str) -> None:
    from app.services.bot.engine import detect_reply_language

    assert detect_reply_language(text) == expected
