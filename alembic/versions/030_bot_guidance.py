"""Chatbot: plain-English guidance rules and a saved list of test questions.

Revision ID: 030_bot_guidance
Revises: 029_help_feedback
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "030_bot_guidance"
down_revision = "029_help_feedback"
branch_labels = None
depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.add_column("projects", sa.Column("bot_guidance", JSON_TYPE, nullable=False,
                                        server_default="[]"))
    op.add_column("projects", sa.Column("bot_test_questions", JSON_TYPE, nullable=False,
                                        server_default="[]"))


def downgrade() -> None:
    op.drop_column("projects", "bot_test_questions")
    op.drop_column("projects", "bot_guidance")
