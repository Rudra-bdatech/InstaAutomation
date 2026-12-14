"""Knowledge: one link can stand for a whole help site, with its pages kept underneath it.

Revision ID: 026_knowledge_sites
Revises: 025_help_views_internal
"""

import sqlalchemy as sa

from alembic import op

revision = "026_knowledge_sites"
down_revision = "025_help_views_internal"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "knowledge_docs",
        sa.Column("whole_site", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "knowledge_docs",
        sa.Column(
            "site_id",
            sa.Integer(),
            sa.ForeignKey("knowledge_docs.id", ondelete="CASCADE"),
            nullable=True,
        ),
    )
    op.create_index("ix_knowledge_docs_site_id", "knowledge_docs", ["site_id"])


def downgrade() -> None:
    op.drop_index("ix_knowledge_docs_site_id", table_name="knowledge_docs")
    op.drop_column("knowledge_docs", "site_id")
    op.drop_column("knowledge_docs", "whole_site")
