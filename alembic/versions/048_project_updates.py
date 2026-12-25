"""Updates: news posts shown inside the chatbot, and visitors' emoji reactions.

Revision ID: 048_project_updates
Revises: 047_handovers
"""

import sqlalchemy as sa

from alembic import op

revision = "048_project_updates"
down_revision = "047_handovers"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "project_updates",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("summary", sa.String(200), nullable=False),
        sa.Column("body_html", sa.Text(), nullable=False),
        sa.Column("image_url", sa.String(1000), nullable=False),
        sa.Column("tag", sa.String(24), nullable=False),
        sa.Column("tag_color", sa.String(7), nullable=False),
        sa.Column("button_label", sa.String(30), nullable=False),
        sa.Column("button_url", sa.String(500), nullable=False),
        sa.Column("pinned", sa.Boolean(), nullable=False),
        sa.Column("published", sa.Boolean(), nullable=False),
        sa.Column("published_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("views", sa.Integer(), nullable=False),
        sa.Column("clicks", sa.Integer(), nullable=False),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index(
        "idx_project_updates_feed", "project_updates", ["project_id", "published_at_ms"]
    )
    op.create_table(
        "project_update_reactions",
        sa.Column(
            "update_id",
            sa.Integer(),
            sa.ForeignKey("project_updates.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("visitor", sa.String(40), primary_key=True),
        sa.Column("emoji", sa.String(16), primary_key=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("project_update_reactions")
    op.drop_table("project_updates")
