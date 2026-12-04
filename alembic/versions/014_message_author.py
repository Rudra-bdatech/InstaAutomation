"""Remember which teammate sent each Inbox reply (their name and face show in the widget).

Revision ID: 014_message_author
Revises: 013_team_avatar
Create Date: 2026-12-05 16:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "014_message_author"
down_revision: str | None = "013_team_avatar"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("messages", sa.Column("author", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("messages", "author")
