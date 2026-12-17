"""Schedule send: email replies waiting to go out at a chosen time.

Revision ID: 035_scheduled_replies
Revises: 034_website_banners
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "035_scheduled_replies"
down_revision = "034_website_banners"
branch_labels = None
depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "scheduled_replies",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("subscriber_id", sa.String(128), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("cc", JSON_TYPE, nullable=True),
        sa.Column("bcc", JSON_TYPE, nullable=False, server_default="[]"),
        sa.Column("author", JSON_TYPE, nullable=False, server_default="{}"),
        sa.Column("send_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="scheduled"),
        sa.Column("error", sa.String(300), nullable=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_scheduled_replies_due", "scheduled_replies", ["status", "send_at_ms"])
    op.create_index(
        "idx_scheduled_replies_thread", "scheduled_replies", ["project_id", "subscriber_id"]
    )


def downgrade() -> None:
    op.drop_index("idx_scheduled_replies_thread", table_name="scheduled_replies")
    op.drop_index("idx_scheduled_replies_due", table_name="scheduled_replies")
    op.drop_table("scheduled_replies")
