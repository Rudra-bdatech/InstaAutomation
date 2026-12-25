"""Security: activity list, phone codes at sign-in, Instagram keys encrypted.

Revision ID: 049_security
Revises: 048_project_updates
"""

import sqlalchemy as sa

from alembic import op
from app.core.crypto import PREFIX, decrypt, encrypt

revision = "049_security"
down_revision = "048_project_updates"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "audit_log",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("username", sa.String(64), nullable=False),
        sa.Column("action", sa.String(120), nullable=False),
        sa.Column("detail", sa.String(300), nullable=False),
        sa.Column("project", sa.String(128), nullable=False),
        sa.Column("ip", sa.String(64), nullable=False),
    )
    op.create_index("idx_audit_time", "audit_log", ["created_at_ms"])
    op.alter_column("team_users", "totp_secret", type_=sa.Text(), existing_nullable=True)
    op.add_column("team_users", sa.Column("totp_backup", sa.JSON(), nullable=True))
    db = op.get_bind()
    for pid, token in db.execute(
        sa.text("select id, ig_token from projects where ig_token <> ''")
    ).all():
        if not token.startswith(PREFIX):
            db.execute(
                sa.text("update projects set ig_token = :t where id = :i"),
                {"t": PREFIX + encrypt(token), "i": pid},
            )


def downgrade() -> None:
    db = op.get_bind()
    for pid, token in db.execute(
        sa.text("select id, ig_token from projects where ig_token like 'enc:%'")
    ).all():
        db.execute(
            sa.text("update projects set ig_token = :t where id = :i"),
            {"t": decrypt(token.removeprefix(PREFIX)), "i": pid},
        )
    op.drop_column("team_users", "totp_backup")
    op.execute("update team_users set totp_secret = null, totp_enabled = false")
    op.alter_column("team_users", "totp_secret", type_=sa.String(64), existing_nullable=True)
    op.drop_table("audit_log")
