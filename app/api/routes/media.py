"""Cloudinary media upload endpoint for flow builder and inbox."""

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status

from app.api.deps import get_current_admin
from app.services.media.cloudinary_svc import upload_bytes_to_cloudinary

router = APIRouter(prefix="/api/media", tags=["media"])

MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB


@router.post("/upload")
async def upload_media(
    file: UploadFile = File(...),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, str]:
    """Upload image, video, or audio asset to Cloudinary Free Tier CDN."""
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="File exceeds 15MB limit",
        )

    content_type = file.content_type or ""
    res_type = "video" if content_type.startswith(("video/", "audio/")) else "image"

    try:
        url = await upload_bytes_to_cloudinary(
            content,
            folder="instaflow/assets",
            resource_type=res_type,
        )
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    return {"url": url, "media_type": res_type}
