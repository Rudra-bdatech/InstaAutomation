"""Website banners: a message bar shown on the project's website by the chat script."""

from typing import Any

from sqlalchemy import BigInteger, Boolean, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.project import JSONVariant


class WebsiteBanner(Base):
    __tablename__ = "website_banners"
    __table_args__ = (Index("idx_website_banners_project", "project_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(60), nullable=False)  # only the team sees it
    enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # Look, button and who sees it (see app.services.banners.clean_design).
    design: Mapped[dict[str, Any]] = mapped_column(JSONVariant, default=dict, nullable=False)
    starts_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    ends_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    views: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    clicks: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    closes: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class BannerSignup(Base):
    """An email a visitor left in a banner."""

    __tablename__ = "banner_signups"
    __table_args__ = (Index("idx_banner_signups_banner", "banner_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    banner_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("website_banners.id", ondelete="CASCADE"), nullable=False
    )
    email: Mapped[str] = mapped_column(String(254), nullable=False)
    page_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
