"""Website visitor identity: per-project widget secret, contact email, verified flag.

Revision ID: 004_visitor_identity
Revises: 003_knowledge
Create Date: 2026-12-02 18:00:00.000000
"""

import secrets
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "004_visitor_identity"
down_revision: str | None = "003_knowledge"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("projects", sa.Column("widget_secret", sa.String(64), nullable=True))
    conn = op.get_bind()
    for (project_id,) in conn.execute(sa.text("SELECT id FROM projects")):
        conn.execute(
            sa.text("UPDATE projects SET widget_secret = :s WHERE id = :id").bindparams(
                s=secrets.token_hex(32), id=project_id
            )
        )
    op.alter_column("projects", "widget_secret", nullable=False)

    op.add_column("leads", sa.Column("email", sa.String(256), nullable=True))
    op.create_index("ix_leads_email", "leads", ["email"])
    op.add_column(
        "leads",
        sa.Column("identity_verified", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("leads", "identity_verified")
    op.drop_index("ix_leads_email", table_name="leads")
    op.drop_column("leads", "email")
    op.drop_column("projects", "widget_secret")
