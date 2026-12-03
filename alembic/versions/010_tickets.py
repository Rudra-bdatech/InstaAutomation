"""Support tickets per chat, their timeline, and per-project ticket settings.

Revision ID: 010_tickets
Revises: 009_bot_reply_logs
Create Date: 2026-12-03 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "010_tickets"
down_revision: str | None = "009_bot_reply_logs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column("ticket_settings", _JSON, nullable=False, server_default="{}"),
    )
    op.create_table(
        "tickets",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("subscriber_id", sa.String(128), nullable=False),
        sa.Column("subject", sa.String(300), nullable=False),
        sa.Column("category", sa.String(32), nullable=False, server_default="other"),
        sa.Column("status", sa.String(16), nullable=False, server_default="open"),
        sa.Column("assignee", sa.String(64), nullable=True),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("channel", sa.String(16), nullable=False),
        sa.Column("contact_email", sa.String(256), nullable=True),
        sa.Column("contact_phone", sa.String(32), nullable=True),
        sa.Column("video_url", sa.String(1000), nullable=True),
        sa.Column("due_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("first_response_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("resolved_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("closed_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("rating", sa.SmallInteger(), nullable=True),
        sa.Column("rating_comment", sa.Text(), nullable=True),
        sa.Column("reopened_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("previous_ticket_id", sa.Integer(), nullable=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id", "subscriber_id"],
            ["leads.project_id", "leads.subscriber_id"],
            ondelete="CASCADE",
        ),
    )
    op.create_index("idx_tickets_project_status", "tickets", ["project_id", "status"])
    op.create_index("idx_tickets_lead", "tickets", ["project_id", "subscriber_id"])
    if op.get_bind().dialect.name == "postgresql":
        # Ticket numbers start at 10001 (#TKT-10001), so they look like real ticket IDs.
        op.execute("ALTER SEQUENCE tickets_id_seq RESTART WITH 10001")
    op.create_table(
        "ticket_events",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "ticket_id",
            sa.Integer(),
            sa.ForeignKey("tickets.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("actor", sa.String(80), nullable=False),
        sa.Column("data", _JSON, nullable=False, server_default="{}"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("ix_ticket_events_ticket_id", "ticket_events", ["ticket_id"])


def downgrade() -> None:
    op.drop_index("ix_ticket_events_ticket_id", table_name="ticket_events")
    op.drop_table("ticket_events")
    op.drop_index("idx_tickets_lead", table_name="tickets")
    op.drop_index("idx_tickets_project_status", table_name="tickets")
    op.drop_table("tickets")
    op.drop_column("projects", "ticket_settings")
