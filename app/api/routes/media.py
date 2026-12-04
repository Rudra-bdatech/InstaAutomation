"""Cloudinary media upload endpoint for flow builder and inbox."""

import re
import uuid
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status

from app.api.deps import get_current_user
from app.services.media.cloudinary_svc import upload_bytes_to_cloudinary

router = APIRouter(prefix="/api/media", tags=["media"])

MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB


# Documents a teammate can send in a chat. Anything else (programs, scripts) is refused.
DOCUMENT_TYPES = {"pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "txt", "zip"}


def _safe_stem(name: str) -> str:
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", name.rsplit(".", 1)[0]).strip("-")
    return (stem or "file")[:60]


@router.post("/upload")
async def upload_media(
    file: UploadFile = File(...),
    _user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Upload an image, video, audio or document to Cloudinary (free tier).

    Images and video use Cloudinary's media types. Documents go up as "raw" files with their
    own name and extension: free accounts block viewing PDFs uploaded as images.
    """
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="File exceeds 15MB limit",
        )

    name = (file.filename or "file").replace("\\", "/").rsplit("/", 1)[-1][:200]
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    content_type = file.content_type or ""
    public_id: str | None = None
    if content_type.startswith("image/"):
        res_type, media_type = "image", "image"
    elif content_type.startswith(("video/", "audio/")):
        res_type, media_type = "video", "video"
    elif ext in DOCUMENT_TYPES:
        res_type, media_type = "raw", "file"
        public_id = f"{_safe_stem(name)}-{uuid.uuid4().hex[:8]}.{ext}"
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This file type can't be sent. Use an image, video, PDF, Word, Excel, "
            "PowerPoint, CSV, TXT or ZIP file.",
        )

    try:
        url = await upload_bytes_to_cloudinary(
            content,
            folder="instaflow/assets",
            resource_type=res_type,
            public_id=public_id,
        )
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    return {"url": url, "media_type": media_type, "name": name, "size": len(content)}
