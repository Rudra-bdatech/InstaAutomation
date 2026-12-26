from typing import Any

from sqlalchemy import BigInteger, Boolean, ForeignKey, Index, Integer, String, Text, event
from sqlalchemy.orm import Mapped, mapped_column, object_session

from app.core.database import Base
from app.core.live import tell_after_commit


class Notification(Base):
    """One entry in a teammate's notification bell."""

    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(64), nullable=False)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(24), nullable=False)  # message|mention|chat|ticket
    subscriber_id: Mapped[str] = mapped_column(String(128), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, default="", nullable=False)
    is_read: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (Index("idx_notifications_user", "username", "is_read", "created_at_ms"),)


@event.listens_for(Notification, "after_insert")
@event.listens_for(Notification, "after_update")
def _ring(_mapper: Any, _connection: Any, target: Notification) -> None:
    """Every new or refreshed entry reaches its person's open tabs at once, whoever wrote it."""
    session = object_session(target)
    if session is not None:
        tell_after_commit(session, "bell", [target.username])
