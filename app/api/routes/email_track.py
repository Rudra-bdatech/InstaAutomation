"""Public links inside email replies: the "opened" image and tracked link clicks."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.services import email_tracking as track

logger = logging.getLogger(__name__)
router = APIRouter(include_in_schema=False)

NO_STORE = {
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    "X-Robots-Tag": "noindex",
}


@router.get("/e/o/{token}.gif")
async def email_opened(
    token: str, request: Request, db: AsyncSession = Depends(get_db)
) -> Response:
    data = track.read_token(token)
    if data is not None and len(data) == 2:
        try:
            await track.record(
                db,
                data[0],
                data[1],
                clicked=False,
                user_agent=request.headers.get("user-agent", ""),
            )
        except Exception:  # noqa: BLE001 - the image must always load
            await db.rollback()
            logger.exception("Recording an email open failed")
    return Response(content=track.GIF, media_type="image/gif", headers=NO_STORE)


@router.get("/e/c/{token}")
async def email_link_clicked(
    token: str, request: Request, db: AsyncSession = Depends(get_db)
) -> RedirectResponse:
    data = track.read_token(token)
    if data is None or len(data) != 3:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Link not found")
    try:
        await track.record(
            db, data[0], data[1], clicked=True, user_agent=request.headers.get("user-agent", "")
        )
    except Exception:  # noqa: BLE001 - the customer must still reach the page
        await db.rollback()
        logger.exception("Recording an email link click failed")
    return RedirectResponse(url=data[2], status_code=status.HTTP_302_FOUND, headers=NO_STORE)
