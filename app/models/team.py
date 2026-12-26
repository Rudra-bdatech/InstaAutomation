"""Teammate (agent) accounts and project assignments."""

from datetime import UTC, datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class TeamUser(Base):
    """A teammate account: an agent in the assigned projects, or their manager."""

    __tablename__ = "team_users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    display_name: Mapped[str] = mapped_column(String(128), nullable=False)
    avatar_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # An extra admin: full access, like the main admin account.
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    email: Mapped[str | None] = mapped_column(String(254), unique=True, nullable=True)
    # Invited by email and hasn't picked a password yet.
    invite_pending: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # The phone code at sign-in (see app/services/two_factor.py): encrypted.
    totp_secret: Mapped[str | None] = mapped_column(Text, nullable=True)
    totp_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    totp_backup: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )


class ProjectMember(Base):
    """Join table assigning a teammate to a specific project."""

    __tablename__ = "project_members"

    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("team_users.id", ondelete="CASCADE"), primary_key=True
    )
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    # "all": every chat in the project. "teams": only chats given to one of their teams,
    # plus chats assigned to them (see app/services/chat_access.py). "manager": every chat and
    # every page of this project, like an admin of just this one.
    scope: Mapped[str] = mapped_column(
        String(16), default="all", server_default="all", nullable=False
    )
