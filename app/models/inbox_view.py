"""Inbox views: a named, saved set of Inbox filters (personal, or shared with the team)."""

from typing import Any

from sqlalchemy import BigInteger, Boolean, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.project import JSONVariant


class InboxView(Base):
    __tablename__ = "inbox_views"
    __table_args__ = (Index("idx_inbox_views_project", "project_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    owner: Mapped[str] = mapped_column(String(64), nullable=False)  # the creator's username
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    shared: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    filters: Mapped[dict[str, Any]] = mapped_column(JSONVariant, default=dict, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
