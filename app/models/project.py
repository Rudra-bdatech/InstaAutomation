"""Project (workspace) model: one brand or client with its own Instagram account and bot."""

import secrets
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, BigInteger, Boolean, DateTime, Float, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.crypto import EncryptedText
from app.core.database import Base

JSONVariant = JSON().with_variant(JSONB(), "postgresql")

DEFAULT_HANDOFF_MESSAGE = (
    "Thanks for your message! A member of our team will get back to you shortly."
)


def new_widget_key() -> str:
    return secrets.token_urlsafe(16)


def new_widget_secret() -> str:
    return secrets.token_hex(32)


class Project(Base):
    """A brand or client: its Instagram connection, bot settings, and website widget."""

    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)

    ig_user_id: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True)
    ig_page_id: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    ig_handle: Mapped[str | None] = mapped_column(String(128), nullable=True)
    ig_token: Mapped[str | None] = mapped_column(EncryptedText, nullable=True)
    comments_watermark: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)

    ai_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    ai_system_prompt: Mapped[str] = mapped_column(Text, default="", nullable=False)
    bot_threshold: Mapped[float] = mapped_column(Float, default=0.8, nullable=False)
    knowledge_version: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    handoff_message: Mapped[str] = mapped_column(
        Text, default=DEFAULT_HANDOFF_MESSAGE, nullable=False
    )
    # Plain-English rules for how the bot behaves: [{"id", "text", "enabled"}]. Facts still
    # come only from the knowledge.
    bot_guidance: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONVariant, default=list, nullable=False
    )
    # Custom fields for chats and tickets (see app.services.custom_fields).
    custom_fields: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONVariant, default=list, nullable=False
    )
    # The team's saved list for "Test many questions" on the Knowledge page.
    bot_test_questions: Mapped[list[str]] = mapped_column(JSONVariant, default=list, nullable=False)

    widget_key: Mapped[str] = mapped_column(
        String(64), unique=True, default=new_widget_key, nullable=False
    )
    # Signs logged-in users' emails on the customer's server (HMAC), so names can't be faked.
    widget_secret: Mapped[str] = mapped_column(
        String(64), default=new_widget_secret, nullable=False
    )
    widget_origins: Mapped[list[str]] = mapped_column(JSONVariant, default=list, nullable=False)
    widget_settings: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )

    # Tickets: working hours etc. (see app.services.tickets.ticket_settings for the defaults).
    ticket_settings: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )

    # Help Center: the part after /help/ in the public address, and its look (logo, colours...).
    help_slug: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    help_settings: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )
    # Email channel: the connected support mailbox (login details encrypted in email_settings).
    email_address: Mapped[str | None] = mapped_column(String(254), unique=True, nullable=True)
    email_settings: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )
    # WhatsApp linked like WhatsApp Web: status, number, bot switch, warm-up start.
    whatsapp_settings: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )
    # Telegram linked like Telegram Desktop: status, account, bot switch, known chats.
    telegram_settings: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )

    @property
    def ig_connected(self) -> bool:
        return bool(self.ig_token and self.ig_user_id)
