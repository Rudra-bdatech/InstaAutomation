"""Teammate email addresses and pending invites.

Revision ID: 017_team_email_invites
Revises: 016_team_admins
Create Date: 2026-12-07 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "017_team_email_invites"
down_revision: str | None = "016_team_admins"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("team_users", sa.Column("email", sa.String(254), nullable=True))
    op.create_unique_constraint("uq_team_users_email", "team_users", ["email"])
    op.add_column(
        "team_users",
        sa.Column("invite_pending", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("team_users", "invite_pending")
    op.drop_constraint("uq_team_users_email", "team_users", type_="unique")
    op.drop_column("team_users", "email")
