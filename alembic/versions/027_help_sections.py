"""Help Center: sections (headings) inside collections.

Revision ID: 027_help_sections
Revises: 026_knowledge_sites
"""

import sqlalchemy as sa

from alembic import op

revision = "027_help_sections"
down_revision = "026_knowledge_sites"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "help_sections",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "collection_id",
            sa.Integer(),
            sa.ForeignKey("help_collections.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("ix_help_sections_collection_id", "help_sections", ["collection_id"])
    op.add_column(
        "help_articles",
        sa.Column(
            "section_id",
            sa.Integer(),
            sa.ForeignKey("help_sections.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column("help_articles", "section_id")
    op.drop_index("ix_help_sections_collection_id", table_name="help_sections")
    op.drop_table("help_sections")
