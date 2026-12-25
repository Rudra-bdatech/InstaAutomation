"""Website banners: admins make them here; the chat script shows them on the project's website.

The website reads live banners from the widget config (see widget.py) and reports views,
clicks and closes, and emails left in a banner, to the public endpoints at the bottom.
"""

import csv
import io
import time
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_project
from app.api.routes.exports import _cell
from app.api.routes.widget import (
    EMAIL_RE,
    _check_origin,
    _project_by_key,
    _rate_limit,
    _request_origin,
)
from app.core.client_ip import client_ip
from app.core.database import get_db
from app.models.banner import BannerSignup, WebsiteBanner
from app.models.project import Project
from app.services import banners as svc
from app.services.audit import audited

router = APIRouter(tags=["banners"])


def _now() -> int:
    return int(time.time() * 1000)


class BannerIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    enabled: bool = False
    design: dict[str, Any] = Field(default_factory=dict)
    starts_at_ms: int | None = Field(default=None, ge=0)
    ends_at_ms: int | None = Field(default=None, ge=0)


class BannerPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    enabled: bool | None = None
    design: dict[str, Any] | None = None
    starts_at_ms: int | None = Field(default=None, ge=0)
    ends_at_ms: int | None = Field(default=None, ge=0)


class OrderIn(BaseModel):
    ids: list[int] = Field(max_length=svc.MAX_BANNERS)


def _out(banner: WebsiteBanner, signups: int, now_ms: int) -> dict[str, Any]:
    return {
        "id": banner.id,
        "name": banner.name,
        "enabled": banner.enabled,
        "status": svc.status_of(banner, now_ms),
        "design": svc.clean_design(banner.design or {}, strict=False),
        "starts_at_ms": banner.starts_at_ms,
        "ends_at_ms": banner.ends_at_ms,
        "views": banner.views,
        "clicks": banner.clicks,
        "closes": banner.closes,
        "signups": signups,
        "updated_at_ms": banner.updated_at_ms,
    }


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


def _check_dates(starts: int | None, ends: int | None) -> None:
    if starts and ends and ends <= starts:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The end date must be after the start date.",
        )


async def _banner(db: AsyncSession, project: Project, banner_id: int) -> WebsiteBanner:
    banner = await db.scalar(
        select(WebsiteBanner).where(
            WebsiteBanner.id == banner_id, WebsiteBanner.project_id == project.id
        )
    )
    if banner is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Banner not found")
    return banner


async def _signup_counts(db: AsyncSession, project_id: int) -> dict[int, int]:
    rows = await db.execute(
        select(BannerSignup.banner_id, func.count())
        .where(BannerSignup.project_id == project_id)
        .group_by(BannerSignup.banner_id)
    )
    return {int(b): int(n) for b, n in rows.all()}


@router.get("/api/banners")
async def list_banners(
    db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> list[dict[str, Any]]:
    banners = (
        await db.scalars(
            select(WebsiteBanner)
            .where(WebsiteBanner.project_id == project.id)
            .order_by(WebsiteBanner.sort_order, WebsiteBanner.id)
        )
    ).all()
    counts = await _signup_counts(db, project.id)
    now = _now()
    return [_out(b, counts.get(b.id, 0), now) for b in banners]


@router.post("/api/banners", status_code=status.HTTP_201_CREATED)
async def create_banner(
    body: BannerIn, db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> dict[str, Any]:
    count = await db.scalar(
        select(func.count()).select_from(WebsiteBanner).where(
            WebsiteBanner.project_id == project.id
        )
    )
    if int(count or 0) >= svc.MAX_BANNERS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"You can have up to {svc.MAX_BANNERS} banners.",
        )
    try:
        design = svc.clean_design(body.design)
    except svc.BannerError as exc:
        raise _bad(exc) from exc
    _check_dates(body.starts_at_ms, body.ends_at_ms)
    now = _now()
    banner = WebsiteBanner(
        project_id=project.id,
        name=" ".join(body.name.split()) or "Banner",
        enabled=body.enabled,
        sort_order=int(count or 0),
        design=design,
        starts_at_ms=body.starts_at_ms or None,
        ends_at_ms=body.ends_at_ms or None,
        created_at_ms=now,
        updated_at_ms=now,
    )
    db.add(banner)
    await db.commit()
    return _out(banner, 0, now)


@router.patch("/api/banners/{banner_id}")
async def update_banner(
    banner_id: int,
    body: BannerPatch,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    banner = await _banner(db, project, banner_id)
    sent = body.model_fields_set
    if body.name is not None:
        banner.name = " ".join(body.name.split()) or banner.name
    if body.enabled is not None:
        banner.enabled = body.enabled
    if body.design is not None:
        try:
            banner.design = svc.clean_design(body.design)
        except svc.BannerError as exc:
            raise _bad(exc) from exc
    if "starts_at_ms" in sent:
        banner.starts_at_ms = body.starts_at_ms or None
    if "ends_at_ms" in sent:
        banner.ends_at_ms = body.ends_at_ms or None
    _check_dates(banner.starts_at_ms, banner.ends_at_ms)
    # A new version: visitors who closed the old one see the changed banner again.
    if body.design is not None or body.enabled:
        banner.updated_at_ms = _now()
    await db.commit()
    counts = await _signup_counts(db, project.id)
    return _out(banner, counts.get(banner.id, 0), _now())


@router.put("/api/banners/order")
async def reorder_banners(
    body: OrderIn, db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> dict[str, str]:
    """The first live banner that fits a page is the one shown (one at the top, one at the
    bottom), so order decides which wins."""
    for i, bid in enumerate(body.ids):
        await db.execute(
            update(WebsiteBanner)
            .where(WebsiteBanner.id == bid, WebsiteBanner.project_id == project.id)
            .values(sort_order=i)
        )
    await db.commit()
    return {"status": "ok"}


@router.delete(
    "/api/banners/{banner_id}", status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(audited("Deleted a banner"))],
)
async def delete_banner(
    banner_id: int, db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> Response:
    banner = await _banner(db, project, banner_id)
    await db.execute(delete(BannerSignup).where(BannerSignup.banner_id == banner.id))
    await db.delete(banner)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/api/banners/{banner_id}/reset-stats")
async def reset_stats(
    banner_id: int, db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> dict[str, Any]:
    banner = await _banner(db, project, banner_id)
    banner.views = banner.clicks = banner.closes = 0
    await db.commit()
    counts = await _signup_counts(db, project.id)
    return _out(banner, counts.get(banner.id, 0), _now())


@router.get("/api/banners/{banner_id}/signups")
async def list_signups(
    banner_id: int, db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> list[dict[str, Any]]:
    banner = await _banner(db, project, banner_id)
    rows = (
        await db.scalars(
            select(BannerSignup)
            .where(BannerSignup.banner_id == banner.id)
            .order_by(BannerSignup.id.desc())
            .limit(200)
        )
    ).all()
    return [
        {"email": r.email, "page_url": r.page_url, "created_at_ms": r.created_at_ms} for r in rows
    ]


@router.get(
    "/api/banners/{banner_id}/signups.csv",
    dependencies=[Depends(audited("Downloaded banner emails"))],
)
async def signups_csv(
    banner_id: int, db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> Response:
    banner = await _banner(db, project, banner_id)
    rows = (
        await db.scalars(
            select(BannerSignup)
            .where(BannerSignup.banner_id == banner.id)
            .order_by(BannerSignup.id)
        )
    ).all()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["Email", "Page", "Date (UTC)"])
    for r in rows:
        when = time.strftime("%Y-%m-%d %H:%M", time.gmtime(r.created_at_ms / 1000))
        writer.writerow([_cell(r.email), _cell(r.page_url), when])
    slug = "".join(c if c.isalnum() else "-" for c in banner.name.lower()).strip("-") or "banner"
    return Response(
        content="﻿" + buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{slug}-emails.csv"'},
    )


# --- Public: called by the chat script on the project's website ----------------------------


class BannerEventIn(BaseModel):
    banner_id: int
    kind: Literal["view", "click", "close"]


class BannerEmailIn(BaseModel):
    banner_id: int
    email: str = Field(max_length=254)
    page: str | None = Field(default=None, max_length=500)


async def _public_banner(
    db: AsyncSession, key: str, request: Request, banner_id: int
) -> WebsiteBanner:
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    if not svc.enabled_for(project):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Banner not found")
    banner = await db.scalar(
        select(WebsiteBanner).where(
            WebsiteBanner.id == banner_id, WebsiteBanner.project_id == project.id
        )
    )
    if banner is None or not svc.is_live(banner, _now()):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Banner not found")
    return banner


@router.post("/api/widget/{key}/banner-event", status_code=status.HTTP_204_NO_CONTENT)
async def banner_event(
    key: str, body: BannerEventIn, request: Request, db: AsyncSession = Depends(get_db)
) -> Response:
    await _rate_limit("banner-ip", client_ip(request), 30)
    banner = await _public_banner(db, key, request, body.banner_id)
    column = {"view": WebsiteBanner.views, "click": WebsiteBanner.clicks,
              "close": WebsiteBanner.closes}[body.kind]
    await db.execute(
        update(WebsiteBanner).where(WebsiteBanner.id == banner.id).values({column: column + 1})
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/api/widget/{key}/banner-email")
async def banner_email(
    key: str, body: BannerEmailIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    await _rate_limit("banner-email-ip", client_ip(request), 5)
    banner = await _public_banner(db, key, request, body.banner_id)
    if (banner.design or {}).get("action") != "email":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No email asked here")
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Please enter a valid email."
        )
    already = await db.scalar(
        select(BannerSignup.id).where(
            BannerSignup.banner_id == banner.id, BannerSignup.email == email
        )
    )
    if already is None:
        page = (body.page or "").strip()
        db.add(
            BannerSignup(
                project_id=banner.project_id,
                banner_id=banner.id,
                email=email,
                page_url=page[:500] if page.startswith(("http://", "https://")) else None,
                created_at_ms=_now(),
            )
        )
        await db.execute(
            update(WebsiteBanner)
            .where(WebsiteBanner.id == banner.id)
            .values(clicks=WebsiteBanner.clicks + 1)
        )
        await db.commit()
    return {"status": "ok"}
