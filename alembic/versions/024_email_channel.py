"""Email channel: a project's connected support mailbox.

Revision ID: 024_email_channel
Revises: 023_help_searches
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")

revision = "024_email_channel"
down_revision = "023_help_searches"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The mailbox address is unique: one mailbox can belong to one project only.
    op.add_column("projects", sa.Column("email_address", sa.String(254), nullable=True))
    op.create_unique_constraint("uq_projects_email_address", "projects", ["email_address"])
    op.add_column(
        "projects",
        sa.Column("email_settings", JSON, nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    op.drop_column("projects", "email_settings")
    op.drop_constraint("uq_projects_email_address", "projects", type_="unique")
    op.drop_column("projects", "email_address")
