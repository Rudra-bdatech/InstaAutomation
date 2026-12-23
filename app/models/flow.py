"""Automation Flow, Graph, Run, Send, and Tap models."""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, BigInteger, Boolean, DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

JSONVariant = JSON().with_variant(JSONB(), "postgresql")


class Flow(Base):
    """Visual automation flow (trigger + node graph)."""

    __tablename__ = "flows"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(256), nullable=False)
    trigger_type: Mapped[str] = mapped_column(
        String(32), default="comment", nullable=False, index=True
    )  # comment | story_reply | story_mention | dm_keyword | welcome
    keyword: Mapped[str | None] = mapped_column(String(512), nullable=True)
    media_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    public_replies: Mapped[list[str]] = mapped_column(JSONVariant, default=list, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    status: Mapped[str] = mapped_column(
        String(32), default="published", nullable=False
    )  # draft | published | paused
    draft_graph: Mapped[dict[str, Any]] = mapped_column(JSONVariant, default=dict, nullable=False)
    published_graph: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )


class FlowStart(Base):
    """Enforces the one-run-per-person rule and tracks automation entry counts."""

    __tablename__ = "flow_starts"

    flow_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("flows.id", ondelete="CASCADE"), primary_key=True
    )
    subscriber_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    status: Mapped[str] = mapped_column(String(32), default="sending", nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class FlowRun(Base):
    """Delayed flow execution state scheduled via Redis ARQ."""

    __tablename__ = "flow_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    flow_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("flows.id", ondelete="CASCADE"), nullable=False
    )
    subscriber_id: Mapped[str] = mapped_column(String(128), nullable=False)
    next_node_id: Mapped[str] = mapped_column(String(128), nullable=False)
    after_msg_id: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    run_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(
        String(32), default="scheduled", nullable=False
    )  # scheduled | done | cancelled
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (Index("idx_flow_runs_due", "status", "run_at_ms"),)


class FlowSend(Base):
    """Tracks every message dispatched by a flow node for CTR & open metrics."""

    __tablename__ = "flow_sends"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    flow_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("flows.id", ondelete="CASCADE"), nullable=False
    )
    node_id: Mapped[str] = mapped_column(String(128), nullable=False)
    subscriber_id: Mapped[str] = mapped_column(String(128), nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="sending", nullable=False)
    mid: Mapped[str | None] = mapped_column(String(256), nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    clicked_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    tapped_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (
        Index("idx_flow_sends_flow", "flow_id", "node_id"),
        Index("idx_flow_sends_lead", "subscriber_id", "flow_id"),
    )


class FlowTap(Base):
    """Deduplicates button & quick-reply taps per sent message and port."""

    __tablename__ = "flow_taps"

    send_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("flow_sends.id", ondelete="CASCADE"), primary_key=True
    )
    port: Mapped[str] = mapped_column(String(128), primary_key=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class FlowLog(Base):
    """One step of one person's run through an automation (the run history)."""

    __tablename__ = "flow_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    flow_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("flows.id", ondelete="CASCADE"), nullable=False
    )
    subscriber_id: Mapped[str] = mapped_column(String(128), nullable=False)
    started_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)  # which run
    node_id: Mapped[str] = mapped_column(String(128), default="", nullable=False)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)  # the step's type, or "end"
    status: Mapped[str] = mapped_column(String(8), nullable=False)  # ok | wait | stop | error
    text: Mapped[str] = mapped_column(String(300), nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (
        Index("idx_flow_logs_run", "flow_id", "subscriber_id", "started_at_ms"),
        Index("idx_flow_logs_age", "created_at_ms"),
    )
