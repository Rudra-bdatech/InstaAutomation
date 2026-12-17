"""Chatbot rule stats: how often each rule fired, per day.

Revision ID: 036_chatbot_rule_stats
Revises: 035_scheduled_replies
"""

import sqlalchemy as sa

from alembic import op

revision = "036_chatbot_rule_stats"
down_revision = "035_scheduled_replies"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "chatbot_rule_stats",
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("rule_id", sa.String(32), primary_key=True),
        sa.Column("day", sa.Integer(), primary_key=True),
        sa.Column("fires", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_at_ms", sa.BigInteger(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("chatbot_rule_stats")
