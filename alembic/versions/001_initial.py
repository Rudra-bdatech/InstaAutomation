"""Initial InstaFlow PostgreSQL schema.

Revision ID: 001_initial
Revises:
Create Date: 2026-11-30 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "001_initial"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "leads",
        sa.Column("subscriber_id", sa.String(128), primary_key=True),
        sa.Column("username", sa.String(128), nullable=True),
        sa.Column("first_name", sa.String(256), nullable=True),
        sa.Column("profile_pic_url", sa.String(1024), nullable=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="active"),
        sa.Column("stage", sa.String(64), nullable=False, server_default="opener"),
        sa.Column("last_inbound_at", sa.BigInteger(), nullable=True),
        sa.Column("is_test", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("metadata_json", JSON_TYPE, nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_leads_username", "leads", ["username"])
    op.create_index("ix_leads_stage", "leads", ["stage"])
    op.create_index("ix_leads_last_inbound_at", "leads", ["last_inbound_at"])

    op.create_table(
        "lead_tags",
        sa.Column(
            "subscriber_id",
            sa.String(128),
            sa.ForeignKey("leads.subscriber_id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("tag", sa.String(128), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("idx_lead_tags_tag", "lead_tags", ["tag"])

    op.create_table(
        "messages",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "subscriber_id",
            sa.String(128),
            sa.ForeignKey("leads.subscriber_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("role", sa.String(16), nullable=False),
        sa.Column("text", sa.Text(), nullable=False, server_default=""),
        sa.Column("mid", sa.String(256), unique=True, nullable=True),
        sa.Column("attachments", JSON_TYPE, nullable=False, server_default="[]"),
        sa.Column("reply_to_mid", sa.String(256), nullable=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_messages_lead_id", "messages", ["subscriber_id", "id"])
    op.create_index("ix_messages_created_at_ms", "messages", ["created_at_ms"])

    op.create_table(
        "media_cache",
        sa.Column("mid", sa.String(256), primary_key=True),
        sa.Column("cloudinary_url", sa.String(1024), nullable=False),
        sa.Column("media_type", sa.String(32), nullable=False),
        sa.Column("fetched_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "flows",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("name", sa.String(256), nullable=False),
        sa.Column("trigger_type", sa.String(32), nullable=False, server_default="comment"),
        sa.Column("keyword", sa.String(512), nullable=True),
        sa.Column("media_id", sa.String(128), nullable=True),
        sa.Column("public_replies", JSON_TYPE, nullable=False, server_default="[]"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("status", sa.String(32), nullable=False, server_default="published"),
        sa.Column("draft_graph", JSON_TYPE, nullable=False, server_default="{}"),
        sa.Column("published_graph", JSON_TYPE, nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_flows_trigger_type", "flows", ["trigger_type"])

    op.create_table(
        "flow_starts",
        sa.Column(
            "flow_id",
            sa.Integer(),
            sa.ForeignKey("flows.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("subscriber_id", sa.String(128), primary_key=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="sending"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )

    op.create_table(
        "flow_runs",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "flow_id",
            sa.Integer(),
            sa.ForeignKey("flows.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("subscriber_id", sa.String(128), nullable=False),
        sa.Column("next_node_id", sa.String(128), nullable=False),
        sa.Column("after_msg_id", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("run_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="scheduled"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_flow_runs_due", "flow_runs", ["status", "run_at_ms"])

    op.create_table(
        "flow_sends",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "flow_id",
            sa.Integer(),
            sa.ForeignKey("flows.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("node_id", sa.String(128), nullable=False),
        sa.Column("subscriber_id", sa.String(128), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="sending"),
        sa.Column("mid", sa.String(256), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("clicked_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("tapped_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_flow_sends_flow", "flow_sends", ["flow_id", "node_id"])
    op.create_index("idx_flow_sends_lead", "flow_sends", ["subscriber_id", "flow_id"])

    op.create_table(
        "flow_taps",
        sa.Column(
            "send_id",
            sa.Integer(),
            sa.ForeignKey("flow_sends.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("port", sa.String(128), primary_key=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )

    op.create_table(
        "comments",
        sa.Column("comment_id", sa.String(128), primary_key=True),
        sa.Column("subscriber_id", sa.String(128), nullable=False),
        sa.Column("username", sa.String(128), nullable=True),
        sa.Column("media_id", sa.String(128), nullable=True),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("flow_id", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_comments_time", "comments", ["created_at_ms"])

    op.create_table(
        "links",
        sa.Column("code", sa.String(32), primary_key=True),
        sa.Column("subscriber_id", sa.String(128), nullable=False),
        sa.Column("target_url", sa.Text(), nullable=False),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_links_lead_url", "links", ["subscriber_id", "target_url"], unique=True)

    op.create_table(
        "clicks",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("code", sa.String(32), nullable=False),
        sa.Column("subscriber_id", sa.String(128), nullable=False),
        sa.Column("user_agent", sa.String(512), nullable=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_clicks_time", "clicks", ["created_at_ms"])

    op.create_table(
        "settings",
        sa.Column("key", sa.String(128), primary_key=True),
        sa.Column("value", sa.Text(), nullable=False),
    )

    op.create_table(
        "errors",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("kind", sa.String(64), nullable=False),
        sa.Column("ref", sa.String(256), nullable=True),
        sa.Column("detail", sa.Text(), nullable=False),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("idx_errors_time", "errors", ["created_at_ms"])


def downgrade() -> None:
    for table in [
        "errors",
        "settings",
        "clicks",
        "links",
        "comments",
        "flow_taps",
        "flow_sends",
        "flow_runs",
        "flow_starts",
        "flows",
        "media_cache",
        "messages",
        "lead_tags",
        "leads",
    ]:
        op.drop_table(table)
