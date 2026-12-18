"""Tickets can be given to a team, like chats.

Revision ID: 038_ticket_team
Revises: 037_member_chat_scope
"""

import sqlalchemy as sa

from alembic import op

revision = "038_ticket_team"
down_revision = "037_member_chat_scope"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tickets", sa.Column("team_id", sa.Integer(), nullable=True))
    op.create_index("idx_tickets_project_team", "tickets", ["project_id", "team_id"])


def downgrade() -> None:
    op.drop_index("idx_tickets_project_team", table_name="tickets")
    op.drop_column("tickets", "team_id")
