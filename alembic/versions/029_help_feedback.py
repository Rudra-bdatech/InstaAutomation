"""Help Center: why readers found an article not helpful.

Revision ID: 029_help_feedback
Revises: 028_help_signed_in
"""

import sqlalchemy as sa

from alembic import op

revision = "029_help_feedback"
down_revision = "028_help_signed_in"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "help_feedback",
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
        sa.Column("reason", sa.String(20), nullable=False),
        sa.Column("comment", sa.String(500), nullable=False, server_default=""),
        sa.Column("source", sa.String(10), nullable=False, server_default="site"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index(
        "idx_help_feedback_article", "help_feedback", ["project_id", "article_id", "created_at_ms"]
    )


def downgrade() -> None:
    op.drop_index("idx_help_feedback_article", table_name="help_feedback")
    op.drop_table("help_feedback")
