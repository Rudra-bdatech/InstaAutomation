"""Teams: named groups of teammates (Billing, Delivery...) that chats can be given to."""

from sqlalchemy import BigInteger, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.project import JSONVariant


class InboxTeam(Base):
    __tablename__ = "inbox_teams"
    __table_args__ = (Index("idx_inbox_teams_project", "project_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(40), nullable=False)
    # Usernames of the teammates in this team.
    members: Mapped[list[str]] = mapped_column(JSONVariant, default=list, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # Picked in Settings; empty means the app guesses one from the name.
    icon: Mapped[str | None] = mapped_column(String(30), nullable=True)
    color: Mapped[str | None] = mapped_column(String(12), nullable=True)


