"""WhatsApp linked like WhatsApp Web: per-project status, number and switches.

Revision ID: 042_whatsapp
Revises: 041_inbox_reads
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")

revision = "042_whatsapp"
down_revision = "041_inbox_reads"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column("whatsapp_settings", JSON, nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    op.drop_column("projects", "whatsapp_settings")
