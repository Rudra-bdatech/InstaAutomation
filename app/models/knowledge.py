"""Per-project chatbot knowledge: Q&A pairs, uploaded documents, and unanswered questions."""

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

JSONVariant = JSON().with_variant(JSONB(), "postgresql")


class KnowledgeDoc(Base):
    """An uploaded document; the worker extracts its text and splits it into chunks."""

    __tablename__ = "knowledge_docs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    filename: Mapped[str] = mapped_column(String(256), nullable=False)
    source_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    content_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_synced_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    content: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)  # cleared once read
    status: Mapped[str] = mapped_column(
        String(16), default="processing", nullable=False
    )  # processing | ready | failed
    chunk_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # From an internal Help Center article: team tools only, never the customer chatbot.
    internal: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # From a signed-in-only article: the chatbot uses it for verified customers only.
    signed_in_only: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # A link added as a whole site: every page under it is found and kept in sync automatically.
    whole_site: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Pages of a whole-site link the team unticked: a re-sync leaves them out.
    skipped_urls: Mapped[list[str]] = mapped_column(JSONVariant, default=list, nullable=False)
    # One page of such a site (shown inside the site, cited on its own in answers).
    site_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("knowledge_docs.id", ondelete="CASCADE"), nullable=True, index=True
    )
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class KnowledgeItem(Base):
    """One searchable unit: a Q&A pair (several phrasings) or one document chunk.

    `embedding` holds concatenated float32 vectors: for a Q&A, one per phrasing followed by one
    for the whole Q&A as a passage; for a chunk, a single vector. NULL until the worker has
    embedded the item.
    """

    __tablename__ = "knowledge_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(8), nullable=False)  # qa | chunk
    question: Mapped[str | None] = mapped_column(Text, nullable=True)
    alt_questions: Mapped[list[str]] = mapped_column(JSONVariant, default=list, nullable=False)
    answer: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Who the bot may tell a Q&A to: everyone | signed_in (verified customers) | team (drafts only)
    audience: Mapped[str] = mapped_column(String(16), default="everyone", nullable=False)
    doc_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("knowledge_docs.id", ondelete="CASCADE"), nullable=True
    )
    text: Mapped[str | None] = mapped_column(Text, nullable=True)
    embedding: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (Index("idx_knowledge_items_project_kind", "project_id", "kind"),)


class BotMiss(Base):
    """A question the bot couldn't answer and handed to a human."""

    __tablename__ = "bot_misses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question: Mapped[str] = mapped_column(Text, nullable=False)
    # Normalised question text, so repeats of the same question group together.
    question_key: Mapped[str] = mapped_column(String(256), default="", nullable=False, index=True)
    # Marked "not relevant": hidden now, and repeats of the same question stay hidden.
    ignored: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    best_score: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class BotReplyLog(Base):
    """One bot turn (answered or handed off) and the knowledge it used, for the health card."""

    __tablename__ = "bot_reply_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)  # answer | handoff
    source: Mapped[str] = mapped_column(String(16), nullable=False)  # qa | ai | handoff
    qa_ids: Mapped[list[int]] = mapped_column(JSONVariant, default=list, nullable=False)
    doc_ids: Mapped[list[int]] = mapped_column(JSONVariant, default=list, nullable=False)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    # The chat, so a "Did this solve your issue?" answer can be matched to this turn.
    subscriber_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    feedback: Mapped[str | None] = mapped_column(String(16), nullable=True)  # solved | not_solved
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (
        Index("idx_bot_reply_logs_project_time", "project_id", "created_at_ms"),
        Index("idx_bot_reply_logs_lead", "project_id", "subscriber_id"),
    )
