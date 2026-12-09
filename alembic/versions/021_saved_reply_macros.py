"""Add optional macro action columns to saved_replies.

Revision ID: 021_saved_reply_macros
Revises: 020_notifications
"""

import sqlalchemy as sa

from alembic import op

revision = "021_saved_reply_macros"
down_revision = "020_notifications"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("saved_replies", sa.Column("add_tags", sa.JSON(), nullable=True))
    op.add_column("saved_replies", sa.Column("assign_to", sa.String(64), nullable=True))
    op.add_column("saved_replies", sa.Column("set_status", sa.String(16), nullable=True))
    op.add_column(
        "saved_replies",
        sa.Column("auto_send", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("saved_replies", "auto_send")
    op.drop_column("saved_replies", "set_status")
    op.drop_column("saved_replies", "assign_to")
    op.drop_column("saved_replies", "add_tags")
