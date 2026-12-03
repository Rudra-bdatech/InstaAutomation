"""Phase C: ticket fingerprint (local embedding), AI summary, and when it was analysed.

Revision ID: 012_ticket_ai
Revises: 011_reply_feedback
Create Date: 2026-12-05 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "012_ticket_ai"
down_revision: str | None = "011_reply_feedback"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tickets", sa.Column("summary", sa.Text(), nullable=True))
    op.add_column("tickets", sa.Column("embedding", sa.LargeBinary(), nullable=True))
    op.add_column("tickets", sa.Column("analyzed_at_ms", sa.BigInteger(), nullable=True))
    op.create_index("idx_tickets_project_created", "tickets", ["project_id", "created_at_ms"])


def downgrade() -> None:
    op.drop_index("idx_tickets_project_created", table_name="tickets")
    op.drop_column("tickets", "analyzed_at_ms")
    op.drop_column("tickets", "embedding")
    op.drop_column("tickets", "summary")
