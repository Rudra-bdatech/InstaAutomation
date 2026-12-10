"""Help Center: daily article views (for the weekly chart) and internal (team-only) articles.

Revision ID: 025_help_views_internal
Revises: 024_email_channel
"""

import sqlalchemy as sa

from alembic import op

revision = "025_help_views_internal"
down_revision = "024_email_channel"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "help_articles",
        sa.Column("internal", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "knowledge_docs",
        sa.Column("internal", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_table(
        "help_article_views",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "article_id",
            sa.Integer(),
            sa.ForeignKey("help_articles.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("day", sa.Integer(), nullable=False),  # days since 1970-01-01 (UTC)
        sa.Column("views", sa.Integer(), nullable=False, server_default="0"),
        sa.UniqueConstraint("article_id", "day", name="uq_help_article_views_day"),
    )
    op.create_index(
        "idx_help_article_views_project_day", "help_article_views", ["project_id", "day"]
    )


def downgrade() -> None:
    op.drop_table("help_article_views")
    op.drop_column("knowledge_docs", "internal")
    op.drop_column("help_articles", "internal")
