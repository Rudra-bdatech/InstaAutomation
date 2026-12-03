"""Log each bot turn and the knowledge it used, for the bot health card.

Revision ID: 009_bot_reply_logs
Revises: 008_miss_groups
Create Date: 2026-12-03 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "009_bot_reply_logs"
down_revision: str | None = "008_miss_groups"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "bot_reply_logs",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("qa_ids", _JSON, nullable=False, server_default="[]"),
        sa.Column("doc_ids", _JSON, nullable=False, server_default="[]"),
        sa.Column("channel", sa.String(16), nullable=False),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index(
        "idx_bot_reply_logs_project_time", "bot_reply_logs", ["project_id", "created_at_ms"]
    )


def downgrade() -> None:
    op.drop_index("idx_bot_reply_logs_project_time", table_name="bot_reply_logs")
    op.drop_table("bot_reply_logs")
