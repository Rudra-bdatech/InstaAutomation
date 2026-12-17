"""How often each chatbot rule fired: one row per rule per day (UTC)."""

from sqlalchemy import BigInteger, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class ChatbotRuleStat(Base):
    __tablename__ = "chatbot_rule_stats"

    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    rule_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    day: Mapped[int] = mapped_column(Integer, primary_key=True)  # days since 1970-01-01 (UTC)
    fires: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
