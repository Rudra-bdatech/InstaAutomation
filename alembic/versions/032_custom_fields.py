"""Custom fields: the project's field definitions, and values on tickets.

Chat values live in leads.metadata_json["fields"], so leads need no new column.

Revision ID: 032_custom_fields
Revises: 031_inbox_views
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "032_custom_fields"
down_revision = "031_inbox_views"
branch_labels = None
depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column("custom_fields", JSON_TYPE, nullable=False, server_default="[]"),
    )
    op.add_column("tickets", sa.Column("fields", JSON_TYPE, nullable=False, server_default="{}"))


def downgrade() -> None:
    op.drop_column("tickets", "fields")
    op.drop_column("projects", "custom_fields")
