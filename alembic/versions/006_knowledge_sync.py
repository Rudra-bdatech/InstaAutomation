"""URL knowledge sync fields on knowledge_docs.

Revision ID: 006_knowledge_sync
Revises: 005_team
Create Date: 2026-12-02 17:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "006_knowledge_sync"
down_revision: str | None = "005_team"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("knowledge_docs", sa.Column("source_url", sa.String(1024), nullable=True))
    op.add_column("knowledge_docs", sa.Column("content_hash", sa.String(64), nullable=True))
    op.add_column("knowledge_docs", sa.Column("last_synced_at_ms", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("knowledge_docs", "last_synced_at_ms")
    op.drop_column("knowledge_docs", "content_hash")
    op.drop_column("knowledge_docs", "source_url")
