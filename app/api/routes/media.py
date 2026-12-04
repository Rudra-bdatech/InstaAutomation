"""Cloudinary media upload endpoint for flow builder and inbox."""

from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status

from app.api.deps import get_current_user
from app.services.media.attachments import AttachmentError, store_attachment

router = APIRouter(prefix="/api/media", tags=["media"])

MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB


@router.post("/upload")
async def upload_media(
    file: UploadFile = File(...),
    _user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Upload an image, video, audio or document to Cloudinary (free tier)."""
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="File exceeds 15MB limit",
        )
    try:
        return await store_attachment(
            content,
            file.filename,
            file.content_type,
            folder="instaflow/assets",
            max_bytes=MAX_UPLOAD_BYTES,
            allow_video=True,
        )
    except AttachmentError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
