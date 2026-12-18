"""Teams get an icon and a colour, shown wherever the team appears.

Revision ID: 039_team_icon
Revises: 038_ticket_team
"""

import sqlalchemy as sa

from alembic import op

revision = "039_team_icon"
down_revision = "038_ticket_team"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("inbox_teams", sa.Column("icon", sa.String(length=30), nullable=True))
    op.add_column("inbox_teams", sa.Column("color", sa.String(length=12), nullable=True))


def downgrade() -> None:
    op.drop_column("inbox_teams", "color")
    op.drop_column("inbox_teams", "icon")
