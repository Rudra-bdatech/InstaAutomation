"""Cloudinary Free Tier media upload and Instagram CDN caching service."""

import asyncio
from datetime import UTC, datetime
from typing import Any

import cloudinary
import cloudinary.uploader
import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.message import MediaCache


def configure_cloudinary() -> bool:
    """Configure Cloudinary SDK if credentials are present."""
    settings = get_settings()
    if not (
        settings.CLOUDINARY_CLOUD_NAME
        and settings.CLOUDINARY_API_KEY
        and settings.CLOUDINARY_API_SECRET
    ):
        return False
    cloudinary.config(
        cloud_name=settings.CLOUDINARY_CLOUD_NAME,
        api_key=settings.CLOUDINARY_API_KEY,
        api_secret=settings.CLOUDINARY_API_SECRET,
        secure=True,
    )
    return True


async def upload_bytes_to_cloudinary(
    file_bytes: bytes,
    *,
    folder: str = "instaflow",
    resource_type: str = "auto",
    public_id: str | None = None,
) -> str:
    """Upload raw bytes to Cloudinary in a threadpool and return the HTTPS secure_url."""
    if not configure_cloudinary():
        raise RuntimeError("Cloudinary credentials are not configured.")

    def _upload() -> dict[str, Any]:
        options: dict[str, Any] = {"folder": folder, "resource_type": resource_type}
        if public_id:
            options["public_id"] = public_id
        res: dict[str, Any] = cloudinary.uploader.upload(file_bytes, **options)
        return res

    result = await asyncio.to_thread(_upload)
    return str(result["secure_url"])


async def cache_instagram_media(
    db: AsyncSession,
    mid: str,
    ig_cdn_url: str,
    media_type: str = "image",
) -> str:
    """Download expiring Instagram CDN media and persist it permanently on Cloudinary."""
    existing = await db.scalar(select(MediaCache).where(MediaCache.mid == mid))
    if existing is not None:
        return existing.cloudinary_url

    if not configure_cloudinary():
        return ig_cdn_url  # Graceful fallback if Cloudinary isn't configured yet

    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(ig_cdn_url)
        resp.raise_for_status()
        file_bytes = resp.content

    res_type = "video" if media_type in ("video", "audio") else "image"
    secure_url = await upload_bytes_to_cloudinary(
        file_bytes,
        folder="instaflow/inbox_cache",
        resource_type=res_type,
    )

    db.add(
        MediaCache(
            mid=mid,
            cloudinary_url=secure_url,
            media_type=media_type,
            fetched_at=datetime.now(UTC),
        )
    )
    await db.commit()
    return secure_url
