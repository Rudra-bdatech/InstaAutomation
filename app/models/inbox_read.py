"""Per-teammate read marks for Inbox chats, and chats linked to a ticket."""

from sqlalchemy import BigInteger, ForeignKeyConstraint, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class InboxRead(Base):
    """When a teammate last read a chat: their unread count is the customer's messages after it.

    Kept on the server, so the count is the same on every device they use.
    """

    __tablename__ = "inbox_reads"

    project_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    subscriber_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    username: Mapped[str] = mapped_column(String(64), primary_key=True)
    read_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
        Index("idx_inbox_reads_user", "project_id", "username"),
    )


class TicketLink(Base):
    """A chat linked to a ticket from another chat (e.g. many customers with the same outage)."""

    __tablename__ = "ticket_links"

    project_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    ticket_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    subscriber_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    linked_by: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (
        ForeignKeyConstraint(["ticket_id"], ["tickets.id"], ondelete="CASCADE"),
        ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
        Index("idx_ticket_links_chat", "project_id", "subscriber_id"),
    )
