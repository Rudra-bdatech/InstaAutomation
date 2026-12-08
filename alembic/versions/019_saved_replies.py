"""Add saved_replies table.

Revision ID: 019_saved_replies
Revises: 018_totp_2fa
Create Date: 2026-12-08
"""

from alembic import op
import sqlalchemy as sa

revision = "019_saved_replies"
down_revision = "018_totp_2fa"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "saved_replies",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(128), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_saved_replies_project_id", "saved_replies", ["project_id"])


def downgrade() -> None:
    op.drop_index("ix_saved_replies_project_id", table_name="saved_replies")
    op.drop_table("saved_replies")
