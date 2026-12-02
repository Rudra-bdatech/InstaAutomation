"""Knowledge-base chatbot: documents, knowledge items, unanswered questions.

Revision ID: 003_knowledge
Revises: 002_projects
Create Date: 2026-12-02 14:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "003_knowledge"
down_revision: str | None = "002_projects"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column("knowledge_version", sa.Integer(), nullable=False, server_default="0"),
    )
    # 0.6 was a placeholder; calibration on the real embedding model put it at 0.8.
    op.alter_column("projects", "bot_threshold", server_default="0.8")
    op.execute("UPDATE projects SET bot_threshold = 0.8 WHERE bot_threshold = 0.6")

    op.create_table(
        "knowledge_docs",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("filename", sa.String(256), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="processing"),
        sa.Column("chunk_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("ix_knowledge_docs_project_id", "knowledge_docs", ["project_id"])

    op.create_table(
        "knowledge_items",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("question", sa.Text(), nullable=True),
        sa.Column("alt_questions", JSON_TYPE, nullable=False, server_default="[]"),
        sa.Column("answer", sa.Text(), nullable=True),
        sa.Column(
            "doc_id",
            sa.Integer(),
            sa.ForeignKey("knowledge_docs.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("text", sa.Text(), nullable=True),
        sa.Column("embedding", sa.LargeBinary(), nullable=True),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index(
        "idx_knowledge_items_project_kind", "knowledge_items", ["project_id", "kind"]
    )

    op.create_table(
        "bot_misses",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "project_id",
            sa.Integer(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("best_score", sa.Float(), nullable=False, server_default="0"),
        sa.Column("channel", sa.String(16), nullable=False),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
    )
    op.create_index("ix_bot_misses_project_id", "bot_misses", ["project_id"])


def downgrade() -> None:
    op.drop_table("bot_misses")
    op.drop_table("knowledge_items")
    op.drop_table("knowledge_docs")
    op.drop_column("projects", "knowledge_version")
    op.alter_column("projects", "bot_threshold", server_default="0.6")
