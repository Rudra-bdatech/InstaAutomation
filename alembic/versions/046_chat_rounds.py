"""When a chat was handed to the team, and when it was closed before it was reopened.

Revision ID: 046_chat_rounds
Revises: 045_message_emailed_at
"""

import sqlalchemy as sa

from alembic import op

revision = "046_chat_rounds"
down_revision = "045_message_emailed_at"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("leads", sa.Column("handed_at_ms", sa.BigInteger(), nullable=True))
    op.add_column("leads", sa.Column("last_closed_at_ms", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("leads", "last_closed_at_ms")
    op.drop_column("leads", "handed_at_ms")
