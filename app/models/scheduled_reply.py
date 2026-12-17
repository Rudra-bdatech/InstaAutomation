"""Email replies a teammate wrote now and asked to send later ("Schedule send")."""

from typing import Any

from sqlalchemy import BigInteger, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.project import JSONVariant

# scheduled -> sending -> sent | failed; or cancelled before it goes out.
SCHEDULED = "scheduled"
SENDING = "sending"
SENT = "sent"
FAILED = "failed"
CANCELLED = "cancelled"


class ScheduledReply(Base):
    __tablename__ = "scheduled_replies"
    __table_args__ = (
        Index("idx_scheduled_replies_due", "status", "send_at_ms"),
        Index("idx_scheduled_replies_thread", "project_id", "subscriber_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    subscriber_id: Mapped[str] = mapped_column(String(128), nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    # None keeps the conversation's Cc list as it is at send time.
    cc: Mapped[list[str] | None] = mapped_column(JSONVariant, nullable=True)
    bcc: Mapped[list[str]] = mapped_column(JSONVariant, default=list, nullable=False)
    # Who scheduled it ({sub, role, uid}): the reply is sent as them.
    author: Mapped[dict[str, Any]] = mapped_column(JSONVariant, default=dict, nullable=False)
    send_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(String(16), default=SCHEDULED, nullable=False)
    error: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
