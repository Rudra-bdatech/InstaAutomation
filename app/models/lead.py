"""Lead / Contact CRM and Tag models."""

import time
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    event,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

JSONVariant = JSON().with_variant(JSONB(), "postgresql")


class Lead(Base):
    """A contact in one project: an Instagram user or a website visitor (`web:<uuid>`)."""

    __tablename__ = "leads"

    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    subscriber_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    channel: Mapped[str] = mapped_column(String(16), default="instagram", nullable=False)
    username: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    first_name: Mapped[str | None] = mapped_column(String(256), nullable=True)
    email: Mapped[str | None] = mapped_column(String(256), nullable=True, index=True)
    # True when the website vouched for name/email with the project's widget secret.
    identity_verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    profile_pic_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="active", nullable=False)
    stage: Mapped[str] = mapped_column(String(64), default="opener", nullable=False, index=True)
    last_inbound_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True, index=True)
    is_test: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    bot_paused_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    needs_human: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # When needs_human last turned on. Kept after the team replies, for the reports.
    handed_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # Inbox state: open | snoozed | closed (see app/services/conversations.py).
    conversation_status: Mapped[str] = mapped_column(
        String(16), default="open", nullable=False, index=True
    )
    snoozed_until: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    closed_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # When a reopened chat had been closed: what it says after this is a new round.
    last_closed_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )


@event.listens_for(Lead.needs_human, "set")
def _note_handover(lead: Lead, value: bool, old: Any, _initiator: Any) -> None:
    if value and old is not True:
        lead.handed_at_ms = int(time.time() * 1000)


class LeadTag(Base):
    """Many-to-many tags assigned to leads."""

    __tablename__ = "lead_tags"

    project_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    subscriber_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    tag: Mapped[str] = mapped_column(String(128), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
        Index("idx_lead_tags_tag", "project_id", "tag"),
    )
