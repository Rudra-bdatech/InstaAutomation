"""Work a teammate handed over, so they can take it back when they return."""

from sqlalchemy import BigInteger, ForeignKeyConstraint, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class HandedOver(Base):
    """One chat (ticket_id 0) or ticket: whose it was, and who it was given to.

    It counts as "still with them" only while the chat or ticket is open and still sits with
    `holder` / `holder_team`; see app.services.handover.
    """

    __tablename__ = "handed_over"

    project_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    subscriber_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    ticket_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    owner: Mapped[str] = mapped_column(String(64), nullable=False)
    holder: Mapped[str | None] = mapped_column(String(64), nullable=True)
    holder_team: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # The team it was in before, when it was given to another team.
    team_before: Mapped[int | None] = mapped_column(Integer, nullable=True)
    at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
        Index("idx_handed_over_owner", "project_id", "owner"),
    )
