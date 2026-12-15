"""Inbox views: saved sets of Inbox filters, personal or shared with the team.

Revision ID: 031_inbox_views
Revises: 030_bot_guidance
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "031_inbox_views"
down_revision = "030_bot_guidance"
branch_labels = None
depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "inbox_views",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("owner", sa.String(64), nullable=False),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("shared", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("filters", JSON_TYPE, nullable=False, server_default="{}"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_inbox_views_project", "inbox_views", ["project_id"])


def downgrade() -> None:
    op.drop_index("idx_inbox_views_project", table_name="inbox_views")
    op.drop_table("inbox_views")
