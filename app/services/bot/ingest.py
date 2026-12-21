"""Turn uploaded documents and typed Q&A pairs into embedded, searchable knowledge items."""

import asyncio
import io
import logging
import re
import time

import numpy as np
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import KnowledgeDoc, KnowledgeItem
from app.models.project import Project
from app.services.bot.embedder import get_embedder, to_bytes
from app.services.bot.version import bump_knowledge_version

logger = logging.getLogger(__name__)

MAX_CHUNKS_PER_DOC = 1_000
MAX_ITEMS_PER_PROJECT = 5_000
CHUNK_WORDS = 350
OVERLAP_WORDS = 60
SUPPORTED_EXTENSIONS = (".pdf", ".docx", ".txt", ".md")


class IngestError(Exception):
    """A document that can't be turned into knowledge; the message is shown to the user."""


def extract_text(filename: str, content: bytes) -> str:
    name = filename.lower()
    if name.endswith(".pdf"):
        from pypdf import PdfReader

        try:
            reader = PdfReader(io.BytesIO(content))
            return "\n\n".join(page.extract_text() or "" for page in reader.pages)
        except Exception as exc:  # noqa: BLE001 - any parser failure means an unreadable file
            raise IngestError(f"Could not read this PDF: {exc}") from exc
    if name.endswith(".docx"):
        from docx import Document

        try:
            document = Document(io.BytesIO(content))
        except Exception as exc:  # noqa: BLE001
            raise IngestError(f"Could not read this Word file: {exc}") from exc
        return "\n\n".join(p.text for p in document.paragraphs)
    if name.endswith((".txt", ".md")):
        return content.decode("utf-8", errors="replace")
    raise IngestError("Unsupported file type. Upload a PDF, Word (.docx), .txt or .md file.")


_YAML_TOPICS_RE = re.compile(r"^topics:\s*$", re.MULTILINE)
_YAML_ITEM_RE = re.compile(r"(?=^\s{0,4}-\s+id:\s*)", re.MULTILINE)
# "source: app/api/.../route.ts" says where a topic came from in the code; customers never
# need it, and the bot would repeat it.
_YAML_SOURCE_RE = re.compile(r"^[ \t]*source:.*(?:\n|$)", re.MULTILINE)


def _chunk_yaml_topics(text: str, words: int, overlap: int) -> list[str] | None:
    """Split a YAML-style `topics:` knowledge base into one chunk per `- id:` entry."""
    match = _YAML_TOPICS_RE.search(text)
    if match is None:
        return None
    body = text[match.end() :]
    parts = [p.strip() for p in _YAML_ITEM_RE.split(body) if p.strip()]
    topics = [
        _YAML_SOURCE_RE.sub("", p).rstrip() for p in parts if re.match(r"^\s{0,4}-\s+id:\s*", p)
    ]
    if len(topics) < 2:
        return None
    chunks: list[str] = []
    max_topic_words = max(words * 2, words)
    for topic in topics:
        if len(topic.split()) <= max_topic_words:
            chunks.append(topic)
        else:
            chunks.extend(_chunk_paragraphs(topic, words=words, overlap=overlap))
    return chunks


_TOPIC_TITLE_RE = re.compile(r"^\s*topic:\s*(.+?)\s*$", re.MULTILINE)
_QUESTIONS_RE = re.compile(r"^(\s*)questions:\s*\n((?:\1\s+-\s+.+\n?)+)", re.MULTILINE)
MAX_PHRASINGS_PER_TOPIC = 15


def _unquote(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        value = value[1:-1]
    return value.strip()


def topic_phrasings(chunk: str) -> list[str]:
    """The title and listed questions of one `topics:` entry ("What works best?", ...).

    A whole topic is long, so a short question that the topic lists word for word can still
    rank below other topics. Searching these phrasings too (like a Q&A's phrasings) fixes that.
    """
    found: list[str] = []
    title = _TOPIC_TITLE_RE.search(chunk)
    if title:
        found.append(_unquote(title.group(1)))
    questions = _QUESTIONS_RE.search(chunk)
    if questions:
        for line in questions.group(2).splitlines():
            item = line.strip()
            if item.startswith("-"):
                found.append(_unquote(item[1:]))
    unique = list(dict.fromkeys(q for q in found if q))
    return unique[:MAX_PHRASINGS_PER_TOPIC]


def _chunk_paragraphs(text: str, words: int, overlap: int) -> list[str]:
    """Split text into ~`words`-word chunks along paragraph breaks, overlapping slightly."""
    paragraphs = [re.sub(r"\s+", " ", p).strip() for p in re.split(r"\n\s*\n", text)]
    chunks: list[str] = []
    current: list[str] = []
    for paragraph in filter(None, paragraphs):
        tokens = paragraph.split(" ")
        while tokens:
            room = words - len(current)
            current.extend(tokens[:room])
            tokens = tokens[room:]
            if len(current) >= words:
                chunks.append(" ".join(current))
                current = current[-overlap:] if overlap else []
    if current and (not chunks or len(current) > overlap):
        chunks.append(" ".join(current))
    return chunks


def chunk_text(text: str, words: int = CHUNK_WORDS, overlap: int = OVERLAP_WORDS) -> list[str]:
    """Split YAML `topics:` knowledge bases by topic; otherwise chunk by ~`words` words."""
    yaml_chunks = _chunk_yaml_topics(text, words=words, overlap=overlap)
    if yaml_chunks is not None:
        return yaml_chunks
    return _chunk_paragraphs(text, words=words, overlap=overlap)


async def _item_count(db: AsyncSession, project_id: int) -> int:
    return int(
        await db.scalar(
            select(func.count())
            .select_from(KnowledgeItem)
            .where(KnowledgeItem.project_id == project_id)
        )
        or 0
    )


async def ingest_document(db: AsyncSession, doc_id: int) -> None:
    doc = await db.scalar(select(KnowledgeDoc).where(KnowledgeDoc.id == doc_id))
    if doc is None or doc.status != "processing" or doc.content is None:
        return
    project = await db.scalar(select(Project).where(Project.id == doc.project_id))
    if project is None:
        return
    try:
        text = await asyncio.to_thread(extract_text, doc.filename, doc.content)
        if not text.strip():
            raise IngestError(
                "No extractable text found (scanned or image-only PDFs aren't supported)."
            )
        chunks = chunk_text(text)
        if len(chunks) > MAX_CHUNKS_PER_DOC:
            raise IngestError(
                f"Document is too long ({len(chunks)} sections; the limit is "
                f"{MAX_CHUNKS_PER_DOC}). Split it into smaller files."
            )
        if await _item_count(db, project.id) + len(chunks) > MAX_ITEMS_PER_PROJECT:
            raise IngestError(
                f"This project would exceed {MAX_ITEMS_PER_PROJECT} knowledge entries. "
                "Delete some documents first."
            )
        embedder = get_embedder()
        vectors = await asyncio.to_thread(embedder.embed, chunks, "passage")
        phrasings = [topic_phrasings(c) for c in chunks]
        flat = [q for qs in phrasings for q in qs]
        phrase_vectors = (
            await asyncio.to_thread(embedder.embed, flat, "query") if flat else None
        )
    except IngestError as exc:
        doc.status, doc.error, doc.content = "failed", str(exc), None
        await db.commit()
        return

    now_ms = int(time.time() * 1000)
    start = 0
    for chunk, vector, qs in zip(chunks, vectors, phrasings, strict=True):
        # The chunk's own vector first, then one per listed question (all point to the chunk).
        rows = [vector[None, :]]
        if qs and phrase_vectors is not None:
            rows.append(phrase_vectors[start : start + len(qs)])
            start += len(qs)
        db.add(
            KnowledgeItem(
                project_id=project.id,
                kind="chunk",
                doc_id=doc.id,
                text=chunk,
                embedding=to_bytes(np.vstack(rows)),
                updated_at_ms=now_ms,
            )
        )
    doc.status, doc.chunk_count, doc.content, doc.error = "ready", len(chunks), None, None
    await bump_knowledge_version(db, project)
    await db.commit()
    logger.info("ingested %s into %d chunks for project %d", doc.filename, len(chunks), project.id)


async def embed_pending_items(db: AsyncSession, project_id: int) -> int:
    """Embed Q&A pairs that were added or edited since the last pass. Returns how many."""
    items = list(
        (
            await db.scalars(
                select(KnowledgeItem).where(
                    KnowledgeItem.project_id == project_id,
                    KnowledgeItem.kind == "qa",
                    KnowledgeItem.embedding.is_(None),
                )
            )
        ).all()
    )
    if not items:
        return 0
    embedder = get_embedder()
    for item in items:
        phrasings = [item.question or "", *item.alt_questions]
        phrasings = [p.strip() for p in phrasings if p and p.strip()]
        question_vectors = await asyncio.to_thread(embedder.embed, phrasings, "query")
        # Last row: the whole Q&A as a passage, so facts inside answers can be found too.
        answer_vector = await asyncio.to_thread(
            embedder.embed, [f"{item.question}\n{item.answer}"], "passage"
        )
        item.embedding = to_bytes(np.vstack([question_vectors, answer_vector]))
    project = await db.scalar(select(Project).where(Project.id == project_id))
    if project is not None:
        await bump_knowledge_version(db, project)
    await db.commit()
    return len(items)
