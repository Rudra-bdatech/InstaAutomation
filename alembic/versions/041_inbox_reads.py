"""Read marks per teammate (unread counts on every device) and chats linked to tickets.

Chats from before this change count as read up to now, so nobody starts with a wall of
unread badges.

Revision ID: 041_inbox_reads
Revises: 040_knowledge_audience
"""

import time

import sqlalchemy as sa

from alembic import op

revision = "041_inbox_reads"
down_revision = "040_knowledge_audience"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "inbox_reads",
        sa.Column("project_id", sa.Integer(), primary_key=True),
        sa.Column("subscriber_id", sa.String(length=128), primary_key=True),
        sa.Column("username", sa.String(length=64), primary_key=True),
        sa.Column("read_at_ms", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
    )
    op.create_index("idx_inbox_reads_user", "inbox_reads", ["project_id", "username"])
    op.create_table(
        "ticket_links",
        sa.Column("project_id", sa.Integer(), primary_key=True),
        sa.Column("ticket_id", sa.Integer(), primary_key=True),
        sa.Column("subscriber_id", sa.String(length=128), primary_key=True),
        sa.Column("linked_by", sa.String(length=64), nullable=False),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(["ticket_id"], ["tickets.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
    )
    op.create_index("idx_ticket_links_chat", "ticket_links", ["project_id", "subscriber_id"])
    op.execute(
        sa.text("INSERT INTO settings (key, value) VALUES ('inbox_reads_start_ms', :v)").bindparams(
            v=str(int(time.time() * 1000))
        )
    )


def downgrade() -> None:
    op.execute("DELETE FROM settings WHERE key = 'inbox_reads_start_ms'")
    op.drop_index("idx_ticket_links_chat", table_name="ticket_links")
    op.drop_table("ticket_links")
    op.drop_index("idx_inbox_reads_user", table_name="inbox_reads")
    op.drop_table("inbox_reads")
