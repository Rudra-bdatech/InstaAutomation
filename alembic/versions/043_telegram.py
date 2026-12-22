"""Telegram linked like Telegram Desktop: per-project status, account and switches.

Revision ID: 043_telegram
Revises: 042_whatsapp
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")

revision = "043_telegram"
down_revision = "042_whatsapp"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column("telegram_settings", JSON, nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    op.drop_column("projects", "telegram_settings")
