"""Help Center: public articles grouped into collections, with published versions."""

from sqlalchemy import (
    BigInteger,
    Boolean,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class HelpCollection(Base):
    """A section of the help site, like "Shipping" or "Returns"."""

    __tablename__ = "help_collections"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    slug: Mapped[str] = mapped_column(String(140), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    icon: Mapped[str] = mapped_column(String(32), default="book", nullable=False)
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (UniqueConstraint("project_id", "slug", name="uq_help_collections_slug"),)


class HelpSection(Base):
    """A heading inside a collection that groups some of its articles, like "Tracking"."""

    __tablename__ = "help_sections"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    collection_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("help_collections.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class HelpArticle(Base):
    """One article. The editor works on `title/description/body_html`; the public site shows
    the `published_*` copy, so edits stay private until the team presses Publish."""

    __tablename__ = "help_articles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    collection_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("help_collections.id", ondelete="SET NULL"), nullable=True
    )
    # Optional heading inside the collection (always one of that collection's sections).
    section_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("help_sections.id", ondelete="SET NULL"), nullable=True
    )
    slug: Mapped[str] = mapped_column(String(160), nullable=False)
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    # Working copy (what the editor shows).
    title: Mapped[str] = mapped_column(String(200), default="", nullable=False)
    description: Mapped[str] = mapped_column(String(300), default="", nullable=False)
    body_html: Mapped[str] = mapped_column(Text, default="", nullable=False)

    # Live copy (what customers and the bot see). NULL = never published / unpublished.
    published_title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    published_description: Mapped[str | None] = mapped_column(String(300), nullable=True)
    published_body_html: Mapped[str | None] = mapped_column(Text, nullable=True)
    published_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)

    author: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # The chatbot's copy of this article (a knowledge doc whose source link is the article).
    knowledge_doc_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("knowledge_docs.id", ondelete="SET NULL"), nullable=True
    )
    # Internal: team-only. Never on the public site, never used by the customer chatbot;
    # the Inbox's "Suggest reply" can still use it.
    internal: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Only customers the website has signed in (verified in the chat widget) can read it.
    signed_in_only: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    views: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    helpful: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    not_helpful: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (
        UniqueConstraint("project_id", "slug", name="uq_help_articles_slug"),
        Index("idx_help_articles_collection", "project_id", "collection_id"),
    )


class HelpArticleVersion(Base):
    """A snapshot saved every time an article is published, so it can be restored."""

    __tablename__ = "help_article_versions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    article_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("help_articles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(String(300), default="", nullable=False)
    body_html: Mapped[str] = mapped_column(Text, nullable=False)
    author: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class HelpSearch(Base):
    """One search on the public help site, so the team can see what people look for."""

    __tablename__ = "help_searches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    query: Mapped[str] = mapped_column(String(200), nullable=False)
    # Lower-cased, tidied query, so "Refund " and "refund" count as one.
    query_key: Mapped[str] = mapped_column(String(200), nullable=False)
    results: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (Index("idx_help_searches_project_time", "project_id", "created_at_ms"),)


class HelpArticleView(Base):
    """How many times an article was read on one day (for the weekly chart)."""

    __tablename__ = "help_article_views"
    __table_args__ = (UniqueConstraint("article_id", "day", name="uq_help_article_views_day"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    article_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("help_articles.id", ondelete="CASCADE"), nullable=False
    )
    day: Mapped[int] = mapped_column(Integer, nullable=False)  # days since 1970-01-01 (UTC)
    views: Mapped[int] = mapped_column(Integer, default=0, nullable=False)



class HelpFeedback(Base):
    """Why a reader said an article wasn't helpful (a reason, plus an optional comment)."""

    __tablename__ = "help_feedback"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    article_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("help_articles.id", ondelete="CASCADE"), nullable=False
    )
    reason: Mapped[str] = mapped_column(String(20), nullable=False)
    comment: Mapped[str] = mapped_column(String(500), default="", nullable=False)
    source: Mapped[str] = mapped_column(String(10), default="site", nullable=False)  # site | chat
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
