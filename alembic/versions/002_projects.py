"""Multi-project support: projects table, project_id on scoped tables, Default project.

The existing single account (Instagram credentials and AI settings in `settings`) becomes the
"Default" project, and every existing row is assigned to it.

Revision ID: 002_projects
Revises: 001_initial
Create Date: 2026-12-02 10:00:00.000000
"""

import secrets
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "002_projects"
down_revision: str | None = "001_initial"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")

DEFAULT_HANDOFF = "Thanks for your message! A member of our team will get back to you shortly."

MOVED_SETTING_KEYS = (
    "ig_token",
    "ig_user_id",
    "ig_handle",
    "ai_enabled",
    "ai_system_prompt",
    "comments_watermark",
)


def _add_project_id(table: str, project_id: int, *, nullable: bool = False) -> None:
    op.add_column(
        table,
        sa.Column("project_id", sa.Integer(), nullable=True),
    )
    if not nullable:
        op.execute(sa.text(f"UPDATE {table} SET project_id = :pid").bindparams(pid=project_id))
        op.alter_column(table, "project_id", nullable=False)


def upgrade() -> None:
    op.create_table(
        "projects",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("ig_user_id", sa.String(128), nullable=True, unique=True),
        sa.Column("ig_page_id", sa.String(128), nullable=True),
        sa.Column("ig_handle", sa.String(128), nullable=True),
        sa.Column("ig_token", sa.Text(), nullable=True),
        sa.Column("comments_watermark", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("ai_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("ai_system_prompt", sa.Text(), nullable=False, server_default=""),
        sa.Column("bot_threshold", sa.Float(), nullable=False, server_default="0.6"),
        sa.Column("handoff_message", sa.Text(), nullable=False, server_default=DEFAULT_HANDOFF),
        sa.Column("widget_key", sa.String(64), nullable=False, unique=True),
        sa.Column("widget_origins", JSON_TYPE, nullable=False, server_default="[]"),
        sa.Column("widget_settings", JSON_TYPE, nullable=False, server_default="{}"),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index("ix_projects_ig_page_id", "projects", ["ig_page_id"])

    conn = op.get_bind()
    old = {
        row.key: row.value
        for row in conn.execute(
            sa.text("SELECT key, value FROM settings WHERE key = ANY(:keys)").bindparams(
                keys=list(MOVED_SETTING_KEYS)
            )
        )
    }
    watermark = old.get("comments_watermark") or "0"
    project_id = conn.execute(
        sa.text(
            """
            INSERT INTO projects (
                name, ig_user_id, ig_handle, ig_token, comments_watermark,
                ai_enabled, ai_system_prompt, widget_key
            )
            VALUES (
                'Default', :ig_user_id, :ig_handle, :ig_token, :watermark,
                :ai_enabled, :ai_system_prompt, :widget_key
            )
            RETURNING id
            """
        ).bindparams(
            ig_user_id=old.get("ig_user_id") or None,
            ig_handle=old.get("ig_handle") or None,
            ig_token=old.get("ig_token") or None,
            watermark=int(watermark) if watermark.isdigit() else 0,
            ai_enabled=old.get("ai_enabled") == "true",
            ai_system_prompt=old.get("ai_system_prompt") or "",
            widget_key=secrets.token_urlsafe(16),
        )
    ).scalar_one()

    # Drop constraints that reference the old single-column keys before rebuilding them.
    op.drop_constraint("lead_tags_subscriber_id_fkey", "lead_tags", type_="foreignkey")
    op.drop_constraint("messages_subscriber_id_fkey", "messages", type_="foreignkey")
    op.drop_constraint("messages_mid_key", "messages", type_="unique")
    op.drop_index("idx_lead_tags_tag", table_name="lead_tags")
    op.drop_index("idx_messages_lead_id", table_name="messages")
    op.drop_index("idx_links_lead_url", table_name="links")
    op.drop_index("idx_comments_time", table_name="comments")

    for table in ("leads", "lead_tags", "messages", "flows", "comments", "links"):
        _add_project_id(table, project_id)
    _add_project_id("errors", project_id, nullable=True)

    # leads: composite primary key plus new per-contact state.
    op.drop_constraint("leads_pkey", "leads", type_="primary")
    op.create_primary_key("leads_pkey", "leads", ["project_id", "subscriber_id"])
    op.create_foreign_key(
        "leads_project_id_fkey", "leads", "projects", ["project_id"], ["id"], ondelete="CASCADE"
    )
    op.add_column(
        "leads",
        sa.Column("channel", sa.String(16), nullable=False, server_default="instagram"),
    )
    op.add_column("leads", sa.Column("bot_paused_at", sa.BigInteger(), nullable=True))
    op.add_column(
        "leads",
        sa.Column("needs_human", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.execute(
        "UPDATE leads SET bot_paused_at = CAST(s.value AS BIGINT) "
        "FROM settings s WHERE s.key = 'ai_paused:' || leads.subscriber_id "
        "AND s.value ~ '^[0-9]+$'"
    )

    op.drop_constraint("lead_tags_pkey", "lead_tags", type_="primary")
    op.create_primary_key("lead_tags_pkey", "lead_tags", ["project_id", "subscriber_id", "tag"])
    op.create_foreign_key(
        "lead_tags_lead_fkey",
        "lead_tags",
        "leads",
        ["project_id", "subscriber_id"],
        ["project_id", "subscriber_id"],
        ondelete="CASCADE",
    )
    op.create_index("idx_lead_tags_tag", "lead_tags", ["project_id", "tag"])

    op.create_foreign_key(
        "messages_lead_fkey",
        "messages",
        "leads",
        ["project_id", "subscriber_id"],
        ["project_id", "subscriber_id"],
        ondelete="CASCADE",
    )
    op.create_unique_constraint("uq_messages_project_mid", "messages", ["project_id", "mid"])
    op.create_index("idx_messages_lead_id", "messages", ["project_id", "subscriber_id", "id"])

    op.create_foreign_key(
        "flows_project_id_fkey", "flows", "projects", ["project_id"], ["id"], ondelete="CASCADE"
    )
    op.create_index("ix_flows_project_id", "flows", ["project_id"])

    op.drop_constraint("comments_pkey", "comments", type_="primary")
    op.create_primary_key("comments_pkey", "comments", ["project_id", "comment_id"])
    op.create_foreign_key(
        "comments_project_id_fkey",
        "comments",
        "projects",
        ["project_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_index("idx_comments_status_time", "comments", ["status", "created_at_ms"])

    op.create_foreign_key(
        "links_project_id_fkey", "links", "projects", ["project_id"], ["id"], ondelete="CASCADE"
    )
    op.create_index(
        "idx_links_lead_url",
        "links",
        ["project_id", "subscriber_id", "target_url"],
        unique=True,
    )

    op.create_foreign_key(
        "errors_project_id_fkey", "errors", "projects", ["project_id"], ["id"], ondelete="CASCADE"
    )

    op.execute(
        sa.text("DELETE FROM settings WHERE key = ANY(:keys) OR key LIKE 'ai_paused:%'").bindparams(
            keys=list(MOVED_SETTING_KEYS)
        )
    )


def downgrade() -> None:
    raise NotImplementedError(
        "002_projects cannot be reversed automatically; restore the pre-upgrade database backup."
    )
