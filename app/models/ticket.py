"""Support tickets: a customer problem the team follows up on, with its timeline."""

from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    LargeBinary,
    SmallInteger,
    String,
    Text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

JSONVariant = JSON().with_variant(JSONB(), "postgresql")


class Ticket(Base):
    """One customer problem in a chat. Shown everywhere as #TKT-<id>."""

    __tablename__ = "tickets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(Integer, nullable=False)
    subscriber_id: Mapped[str] = mapped_column(String(128), nullable=False)
    subject: Mapped[str] = mapped_column(String(300), nullable=False)
    category: Mapped[str] = mapped_column(String(32), default="other", nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="open", nullable=False)
    assignee: Mapped[str | None] = mapped_column(String(64), nullable=True)  # username
    # The team it's given to (an inbox_teams id). Follows the chat's team while open.
    team_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    source: Mapped[str] = mapped_column(String(16), nullable=False)  # customer | agent
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    contact_email: Mapped[str | None] = mapped_column(String(256), nullable=True)
    contact_phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    video_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    due_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    first_response_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    resolved_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    closed_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    rating: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    rating_comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    reopened_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    previous_ticket_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # Phase C: filled in by the worker within a minute of the ticket opening.
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)  # only with a Gemini key
    embedding: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)  # fingerprint
    analyzed_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # Custom field values by field id (see app.services.custom_fields).
    fields: Mapped[dict[str, Any]] = mapped_column(JSONVariant, default=dict, nullable=False)

    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
        Index("idx_tickets_project_status", "project_id", "status"),
        Index("idx_tickets_lead", "project_id", "subscriber_id"),
        Index("idx_tickets_project_created", "project_id", "created_at_ms"),
        Index("idx_tickets_project_team", "project_id", "team_id"),
    )


class TicketEvent(Base):
    """Timeline entry: created, status change, assignment, note, reopened..."""

    __tablename__ = "ticket_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("tickets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    actor: Mapped[str] = mapped_column(String(80), nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSONVariant, default=dict, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
