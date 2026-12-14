"""Help Center: articles only signed-in (verified) customers can read.

Revision ID: 028_help_signed_in
Revises: 027_help_sections
"""

import sqlalchemy as sa

from alembic import op

revision = "028_help_signed_in"
down_revision = "027_help_sections"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("help_articles", "knowledge_docs"):
        op.add_column(
            table,
            sa.Column("signed_in_only", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade() -> None:
    for table in ("knowledge_docs", "help_articles"):
        op.drop_column(table, "signed_in_only")
