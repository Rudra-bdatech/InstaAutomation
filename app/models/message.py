"""Message history and Cloudinary-cached media models."""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    DateTime,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

JSONVariant = JSON().with_variant(JSONB(), "postgresql")


class Message(Base):
    """Direct message or comment-triggered DM in a conversation thread."""

    __tablename__ = "messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(Integer, nullable=False)
    subscriber_id: Mapped[str] = mapped_column(String(128), nullable=False)
    role: Mapped[str] = mapped_column(String(16), nullable=False)  # lead | bot | agent
    text: Mapped[str] = mapped_column(Text, default="", nullable=False)
    mid: Mapped[str | None] = mapped_column(String(256), nullable=True)
    attachments: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONVariant, default=list, nullable=False
    )
    reply_to_mid: Mapped[str | None] = mapped_column(String(256), nullable=True)
    # The teammate's username for replies sent from the Inbox (shown in the chat widget).
    author: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    # Website chats: when this reply was also emailed, because the visitor had left.
    emailed_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("project_id", "mid", name="uq_messages_project_mid"),
        Index("idx_messages_lead_id", "project_id", "subscriber_id", "id"),
    )


class MediaCache(Base):
    """Permanent Cloudinary URLs for Instagram message media."""

    __tablename__ = "media_cache"

    mid: Mapped[str] = mapped_column(String(256), primary_key=True)
    cloudinary_url: Mapped[str] = mapped_column(String(1024), nullable=False)
    media_type: Mapped[str] = mapped_column(String(32), nullable=False)  # image | audio | video
    fetched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )
