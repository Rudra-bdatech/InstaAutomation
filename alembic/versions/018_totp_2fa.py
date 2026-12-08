"""Add TOTP 2FA fields to team_users.

Revision ID: 018_totp_2fa
Revises: 017_team_email_invites
Create Date: 2026-12-08 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "018_totp_2fa"
down_revision: str | None = "017_team_email_invites"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("team_users", sa.Column("totp_secret", sa.String(64), nullable=True))
    op.add_column(
        "team_users",
        sa.Column("totp_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("team_users", "totp_enabled")
    op.drop_column("team_users", "totp_secret")
