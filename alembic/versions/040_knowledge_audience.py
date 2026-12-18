"""Q&As get an audience (everyone, signed-in customers, team only), and a whole-site link
remembers the pages the team unticked so a re-sync doesn't add them back.

Revision ID: 040_knowledge_audience
Revises: 039_team_icon
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "040_knowledge_audience"
down_revision = "039_team_icon"
branch_labels = None
depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.add_column(
        "knowledge_items",
        sa.Column("audience", sa.String(length=16), nullable=False, server_default="everyone"),
    )
    op.add_column(
        "knowledge_docs",
        sa.Column("skipped_urls", JSON_TYPE, nullable=False, server_default="[]"),
    )


def downgrade() -> None:
    op.drop_column("knowledge_docs", "skipped_urls")
    op.drop_column("knowledge_items", "audience")
