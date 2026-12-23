"""When a website chat reply was also emailed to the visitor.

Revision ID: 045_message_emailed_at
Revises: 044_flow_history
"""

import sqlalchemy as sa

from alembic import op

revision = "045_message_emailed_at"
down_revision = "044_flow_history"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("messages", sa.Column("emailed_at_ms", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("messages", "emailed_at_ms")
