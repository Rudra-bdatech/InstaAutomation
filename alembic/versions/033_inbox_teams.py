"""Teams: named groups of teammates that chats can be given to.

A chat's team is kept in leads.metadata_json["team_id"], so leads need no new column.

Revision ID: 033_inbox_teams
Revises: 032_custom_fields
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "033_inbox_teams"
down_revision = "032_custom_fields"
branch_labels = None
depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "inbox_teams",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(40), nullable=False),
        sa.Column("members", JSON_TYPE, nullable=False, server_default="[]"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_inbox_teams_project", "inbox_teams", ["project_id"])


def downgrade() -> None:
    op.drop_index("idx_inbox_teams_project", table_name="inbox_teams")
    op.drop_table("inbox_teams")
