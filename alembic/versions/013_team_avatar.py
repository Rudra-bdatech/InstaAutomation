"""Add avatar_url column to team_users.

Revision ID: 013_team_avatar
Revises: 012_ticket_ai
Create Date: 2026-12-05 14:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "013_team_avatar"
down_revision: str | None = "012_ticket_ai"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("team_users", sa.Column("avatar_url", sa.String(length=1024), nullable=True))


def downgrade() -> None:
    op.drop_column("team_users", "avatar_url")
