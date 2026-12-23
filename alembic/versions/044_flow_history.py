"""Run history: what every automation did for each person, step by step.

Revision ID: 044_flow_history
Revises: 043_telegram
"""

import sqlalchemy as sa

from alembic import op

revision = "044_flow_history"
down_revision = "043_telegram"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "flow_logs",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "flow_id", sa.Integer(), sa.ForeignKey("flows.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("subscriber_id", sa.String(128), nullable=False),
        sa.Column("started_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("node_id", sa.String(128), nullable=False, server_default=""),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("status", sa.String(8), nullable=False),
        sa.Column("text", sa.String(300), nullable=False),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index(
        "idx_flow_logs_run", "flow_logs", ["flow_id", "subscriber_id", "started_at_ms"]
    )
    op.create_index("idx_flow_logs_age", "flow_logs", ["created_at_ms"])


def downgrade() -> None:
    op.drop_table("flow_logs")
