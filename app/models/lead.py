"""Lead / Contact CRM and Tag models."""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, BigInteger, Boolean, DateTime, ForeignKey, Index, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

JSONVariant = JSON().with_variant(JSONB(), "postgresql")


class Lead(Base):
    """Instagram subscriber / contact."""

    __tablename__ = "leads"

    subscriber_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    username: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    first_name: Mapped[str | None] = mapped_column(String(256), nullable=True)
    profile_pic_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="active", nullable=False)
    stage: Mapped[str] = mapped_column(String(64), default="opener", nullable=False, index=True)
    last_inbound_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True, index=True)
    is_test: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )


class LeadTag(Base):
    """Many-to-many tags assigned to leads."""

    __tablename__ = "lead_tags"

    subscriber_id: Mapped[str] = mapped_column(
        String(128), ForeignKey("leads.subscriber_id", ondelete="CASCADE"), primary_key=True
    )
    tag: Mapped[str] = mapped_column(String(128), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )

    __table_args__ = (Index("idx_lead_tags_tag", "tag"),)
