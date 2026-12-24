"""Whose chats and tickets were handed over, so they can be taken back.

Revision ID: 047_handovers
Revises: 046_chat_rounds
"""

import sqlalchemy as sa

from alembic import op

revision = "047_handovers"
down_revision = "046_chat_rounds"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "handed_over",
        sa.Column("project_id", sa.Integer(), primary_key=True),
        sa.Column("subscriber_id", sa.String(128), primary_key=True),
        sa.Column("ticket_id", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("owner", sa.String(64), nullable=False),
        sa.Column("holder", sa.String(64), nullable=True),
        sa.Column("holder_team", sa.Integer(), nullable=True),
        sa.Column("team_before", sa.Integer(), nullable=True),
        sa.Column("at_ms", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
    )
    op.create_index("idx_handed_over_owner", "handed_over", ["project_id", "owner"])


def downgrade() -> None:
    op.drop_table("handed_over")
