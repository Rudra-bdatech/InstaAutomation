"""Updates: news posts (new features, offers, announcements) shown inside the chatbot."""

from sqlalchemy import BigInteger, Boolean, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class ProjectUpdate(Base):
    __tablename__ = "project_updates"
    __table_args__ = (Index("idx_project_updates_feed", "project_id", "published_at_ms"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    # The two lines under the title in the list. Empty: the start of the text is used.
    summary: Mapped[str] = mapped_column(String(200), default="", nullable=False)
    body_html: Mapped[str] = mapped_column(Text, default="", nullable=False)
    image_url: Mapped[str] = mapped_column(String(1000), default="", nullable=False)
    tag: Mapped[str] = mapped_column(String(24), default="", nullable=False)
    tag_color: Mapped[str] = mapped_column(String(7), default="", nullable=False)
    button_label: Mapped[str] = mapped_column(String(30), default="", nullable=False)
    button_url: Mapped[str] = mapped_column(String(500), default="", nullable=False)
    pinned: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    published: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # The date visitors see. In the future: it shows by itself once that time comes.
    published_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    views: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    clicks: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class UpdateReaction(Base):
    """One visitor's emoji on one update (the browser's own random id, not a person)."""

    __tablename__ = "project_update_reactions"

    update_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("project_updates.id", ondelete="CASCADE"), primary_key=True
    )
    visitor: Mapped[str] = mapped_column(String(40), primary_key=True)
    emoji: Mapped[str] = mapped_column(String(16), primary_key=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
