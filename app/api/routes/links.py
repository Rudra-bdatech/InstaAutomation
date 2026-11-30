"""Tracked short-link redirect endpoint (`/l/{code}`)."""

import time

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.models.link import LinkClick, TrackedLink

router = APIRouter(tags=["links"])


@router.get("/l/{code}")
async def redirect_tracked_link(
    code: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> RedirectResponse:
    """Log click attribution for the subscriber and redirect to target URL."""
    link = await db.scalar(select(TrackedLink).where(TrackedLink.code == code))
    if link is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Link not found")

    db.add(
        LinkClick(
            code=code,
            subscriber_id=link.subscriber_id,
            user_agent=request.headers.get("user-agent", "")[:500],
            created_at_ms=int(time.time() * 1000),
        )
    )
    await db.commit()
    return RedirectResponse(url=link.target_url, status_code=status.HTTP_302_FOUND)
