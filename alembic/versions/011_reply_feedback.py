"""Record "Did this solve your issue?" answers on bot turns, for the solved-by-bot rate.

Revision ID: 011_reply_feedback
Revises: 010_tickets
Create Date: 2026-12-04 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "011_reply_feedback"
down_revision: str | None = "010_tickets"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("bot_reply_logs", sa.Column("subscriber_id", sa.String(128), nullable=True))
    op.add_column("bot_reply_logs", sa.Column("feedback", sa.String(16), nullable=True))
    op.create_index("idx_bot_reply_logs_lead", "bot_reply_logs", ["project_id", "subscriber_id"])


def downgrade() -> None:
    op.drop_index("idx_bot_reply_logs_lead", table_name="bot_reply_logs")
    op.drop_column("bot_reply_logs", "feedback")
    op.drop_column("bot_reply_logs", "subscriber_id")
