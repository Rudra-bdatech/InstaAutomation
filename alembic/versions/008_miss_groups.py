"""Group repeated unanswered questions and let teams mark them not relevant.

Revision ID: 008_miss_groups
Revises: 007_conversation_status
Create Date: 2026-12-03 15:00:00.000000
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "008_miss_groups"
down_revision: str | None = "007_conversation_status"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NON_WORD = re.compile(r"[^\w\s]", re.UNICODE)


def _key(text: str) -> str:
    # Same rule as app.services.bot.misses.question_key, frozen here for this migration.
    return " ".join(_NON_WORD.sub(" ", text.lower()).split())[:256]


def upgrade() -> None:
    op.add_column(
        "bot_misses",
        sa.Column("question_key", sa.String(256), nullable=False, server_default=""),
    )
    op.add_column(
        "bot_misses",
        sa.Column("ignored", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index("ix_bot_misses_question_key", "bot_misses", ["question_key"])
    conn = op.get_bind()
    for row_id, question in conn.execute(sa.text("SELECT id, question FROM bot_misses")):
        conn.execute(
            sa.text("UPDATE bot_misses SET question_key = :k WHERE id = :id").bindparams(
                k=_key(question or ""), id=row_id
            )
        )


def downgrade() -> None:
    op.drop_index("ix_bot_misses_question_key", table_name="bot_misses")
    op.drop_column("bot_misses", "ignored")
    op.drop_column("bot_misses", "question_key")
