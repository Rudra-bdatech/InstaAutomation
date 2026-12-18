"""Project access level: a teammate sees all chats, or only their teams' chats.

Revision ID: 037_member_chat_scope
Revises: 036_chatbot_rule_stats
"""

import sqlalchemy as sa

from alembic import op

revision = "037_member_chat_scope"
down_revision = "036_chatbot_rule_stats"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "project_members",
        sa.Column("scope", sa.String(16), nullable=False, server_default="all"),
    )


def downgrade() -> None:
    op.drop_column("project_members", "scope")
