"""Help Center: collections, articles, published versions; per-project help site settings.

Revision ID: 022_help_center
Revises: 021_saved_reply_macros
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "022_help_center"
down_revision = "021_saved_reply_macros"
branch_labels = None
depends_on = None

JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.add_column("projects", sa.Column("help_slug", sa.String(64), nullable=True))
    op.create_unique_constraint("uq_projects_help_slug", "projects", ["help_slug"])
    op.add_column(
        "projects",
        sa.Column("help_settings", JSON, nullable=False, server_default="{}"),
    )

    op.create_table(
        "help_collections",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("slug", sa.String(140), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("icon", sa.String(32), nullable=False, server_default="book"),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("project_id", "slug", name="uq_help_collections_slug"),
    )
    op.create_index("ix_help_collections_project_id", "help_collections", ["project_id"])

    op.create_table(
        "help_articles",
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
            sa.ForeignKey("help_collections.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("slug", sa.String(160), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("title", sa.String(200), nullable=False, server_default=""),
        sa.Column("description", sa.String(300), nullable=False, server_default=""),
        sa.Column("body_html", sa.Text(), nullable=False, server_default=""),
        sa.Column("published_title", sa.String(200), nullable=True),
        sa.Column("published_description", sa.String(300), nullable=True),
        sa.Column("published_body_html", sa.Text(), nullable=True),
        sa.Column("published_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("author", sa.String(64), nullable=True),
        sa.Column(
            "knowledge_doc_id",
            sa.Integer(),
            sa.ForeignKey("knowledge_docs.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("views", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("helpful", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("not_helpful", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("project_id", "slug", name="uq_help_articles_slug"),
    )
    op.create_index(
        "idx_help_articles_collection", "help_articles", ["project_id", "collection_id"]
    )

    op.create_table(
        "help_article_versions",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "article_id",
            sa.Integer(),
            sa.ForeignKey("help_articles.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.String(300), nullable=False, server_default=""),
        sa.Column("body_html", sa.Text(), nullable=False),
        sa.Column("author", sa.String(64), nullable=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index(
        "ix_help_article_versions_article_id", "help_article_versions", ["article_id"]
    )


def downgrade() -> None:
    op.drop_table("help_article_versions")
    op.drop_index("idx_help_articles_collection", table_name="help_articles")
    op.drop_table("help_articles")
    op.drop_table("help_collections")
    op.drop_column("projects", "help_settings")
    op.drop_constraint("uq_projects_help_slug", "projects", type_="unique")
    op.drop_column("projects", "help_slug")
