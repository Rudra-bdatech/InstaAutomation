"""Per-project in-memory search index over embedded knowledge items.

Each project's vectors are loaded from Postgres once and cached; any change to the project's
knowledge bumps `project.knowledge_version`, which makes the next search reload them.
"""

import asyncio
from dataclasses import dataclass, replace

import numpy as np
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import KnowledgeDoc, KnowledgeItem
from app.models.project import Project
from app.services.bot.embedder import DIM, from_bytes, get_embedder


@dataclass(frozen=True)
class Entry:
    item_id: int
    kind: str  # qa | chunk
    question: str | None
    answer: str  # the Q&A answer, or the chunk text
    doc_id: int | None = None
    from_answer: bool = False  # matched the Q&A's answer text rather than one of its phrasings
    internal: bool = False  # from an internal (team-only) article: never shown to customers
    signed_in: bool = False  # from a signed-in-only article: verified customers only


@dataclass(frozen=True)
class Match:
    entry: Entry
    score: float


@dataclass
class ProjectIndex:
    version: int
    vectors: np.ndarray  # (n, DIM), one row per phrasing or chunk
    entries: list[Entry]  # parallel to vectors

    @property
    def empty(self) -> bool:
        return not self.entries


_cache: dict[int, ProjectIndex] = {}


async def get_index(db: AsyncSession, project: Project) -> ProjectIndex:
    cached = _cache.get(project.id)
    if cached is not None and cached.version == project.knowledge_version:
        return cached

    items = (
        await db.scalars(
            select(KnowledgeItem).where(
                KnowledgeItem.project_id == project.id, KnowledgeItem.embedding.is_not(None)
            )
        )
    ).all()
    flags = (
        await db.execute(
            select(KnowledgeDoc.id, KnowledgeDoc.internal, KnowledgeDoc.signed_in_only).where(
                KnowledgeDoc.project_id == project.id,
                KnowledgeDoc.internal.is_(True) | KnowledgeDoc.signed_in_only.is_(True),
            )
        )
    ).all()
    internal_docs = {int(i) for i, internal, _s in flags if internal}
    signed_in_docs = {int(i) for i, _internal, signed in flags if signed}
    blocks: list[np.ndarray] = []
    entries: list[Entry] = []
    for item in items:
        assert item.embedding is not None
        vectors = from_bytes(item.embedding)
        entry = Entry(
            item_id=item.id,
            kind=item.kind,
            question=item.question,
            answer=(item.answer if item.kind == "qa" else item.text) or "",
            doc_id=item.doc_id,
            internal=item.doc_id in internal_docs or item.audience == "team",
            signed_in=item.doc_id in signed_in_docs or item.audience == "signed_in",
        )
        blocks.append(vectors)
        if item.kind == "qa" and len(vectors) > 1:
            entries.extend([entry] * (len(vectors) - 1))
            entries.append(replace(entry, from_answer=True))
        else:
            entries.extend([entry] * len(vectors))
    matrix = np.vstack(blocks) if blocks else np.zeros((0, DIM), dtype=np.float32)
    index = ProjectIndex(version=project.knowledge_version, vectors=matrix, entries=entries)
    _cache[project.id] = index
    return index


def search(
    index: ProjectIndex,
    query_vector: np.ndarray,
    k: int = 5,
    include_internal: bool = False,
    include_signed_in: bool = False,
) -> list[Match]:
    """Best matches for a query vector, highest first.

    Internal (team-only) knowledge is left out unless `include_internal` (team tools only).
    Signed-in-only knowledge is left out unless `include_signed_in` (a verified customer, or
    team tools, which include it too).

    A Q&A can appear twice: once for its best phrasing, once for its answer text.
    """
    if index.empty:
        return []
    scores = index.vectors @ query_vector
    best: dict[tuple[int, bool], Match] = {}
    for row in np.argsort(-scores):
        entry = index.entries[int(row)]
        if entry.internal and not include_internal:
            continue
        if entry.signed_in and not (include_signed_in or include_internal):
            continue
        key = (entry.item_id, entry.from_answer)
        if key not in best:
            best[key] = Match(entry=entry, score=float(scores[row]))
            if len(best) == k:
                break
    return list(best.values())


async def embed_query(text: str) -> np.ndarray:
    vectors: np.ndarray = await asyncio.to_thread(get_embedder().embed, [text], "query")
    row: np.ndarray = vectors[0]
    return row


def clear_cache() -> None:
    _cache.clear()
