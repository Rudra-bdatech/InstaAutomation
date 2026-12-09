"""Help Center search log, for "what people search for" stats.

Revision ID: 023_help_searches
Revises: 022_help_center
"""

import sqlalchemy as sa

from alembic import op

revision = "023_help_searches"
down_revision = "022_help_center"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "help_searches",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("query", sa.String(200), nullable=False),
        sa.Column("query_key", sa.String(200), nullable=False),
        sa.Column("results", sa.Integer(), nullable=False),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index(
        "idx_help_searches_project_time", "help_searches", ["project_id", "created_at_ms"]
    )


def downgrade() -> None:
    op.drop_table("help_searches")
