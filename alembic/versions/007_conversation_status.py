"""Conversation status for the inbox: open, snoozed, closed.

Revision ID: 007_conversation_status
Revises: 006_knowledge_sync
Create Date: 2026-12-03 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "007_conversation_status"
down_revision: str | None = "006_knowledge_sync"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "leads",
        sa.Column("conversation_status", sa.String(16), nullable=False, server_default="open"),
    )
    op.create_index("ix_leads_conversation_status", "leads", ["conversation_status"])
    op.add_column("leads", sa.Column("snoozed_until", sa.BigInteger(), nullable=True))
    op.add_column("leads", sa.Column("closed_at", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("leads", "closed_at")
    op.drop_column("leads", "snoozed_until")
    op.drop_index("ix_leads_conversation_status", table_name="leads")
    op.drop_column("leads", "conversation_status")
