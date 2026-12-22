"""Contacts' profile photos: WhatsApp and Instagram give links that expire, so keep a copy."""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import SplitResult, urlsplit

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import publish_inbox_event
from app.models.lead import Lead
from app.services.conversations import lock_lead
from app.services.media.cleanup import delete_unused_media
from app.services.media.cloudinary_svc import configure_cloudinary, upload_bytes_to_cloudinary

logger = logging.getLogger(__name__)

WHATSAPP_HOSTS = (".whatsapp.net",)
INSTAGRAM_HOSTS = (".cdninstagram.com", ".fbcdn.net", ".fbsbx.com")
MAX_PHOTO_BYTES = 2 * 1024 * 1024
# In metadata_json: which picture our copy is of, and the copy's address. If the contact's photo
# is a different address (their website sent one since), the copy is no longer the one shown.
COPY_KEY = "photo_copy"
COPY_URL = "photo_copy_url"


def copy_key(lead: Lead) -> str | None:
    """Which picture our copy shows, or None if the contact's photo isn't our copy."""
    meta = lead.metadata_json or {}
    if not lead.profile_pic_url or meta.get(COPY_URL) != lead.profile_pic_url:
        return None
    return str(meta.get(COPY_KEY) or "") or None


def has_copy(lead: Lead) -> bool:
    return copy_key(lead) is not None


def can_copy() -> bool:
    return configure_cloudinary()


async def _upload(project_id: int, data: bytes) -> str | None:
    try:
        return await upload_bytes_to_cloudinary(
            data, folder=f"instaflow/{project_id}/contacts", resource_type="image"
        )
    except Exception:  # noqa: BLE001 - a missing photo is never worth failing for
        logger.exception("Saving a contact photo failed (project %s)", project_id)
        return None


async def _show(
    db: AsyncSession, project_id: int, lead: Lead, photo: str | None, key: str | None
) -> None:
    """Save the photo (locked by the caller), tell the Inbox, and delete a replaced copy."""
    meta: dict[str, Any] = dict(lead.metadata_json or {})
    old = [u for u in {lead.profile_pic_url, meta.get(COPY_URL)} if u and u != photo]
    lead.profile_pic_url = photo
    if key:
        meta.update({COPY_KEY: key, COPY_URL: photo})
    else:
        meta.pop(COPY_KEY, None)
        meta.pop(COPY_URL, None)
    lead.metadata_json = meta
    await db.commit()
    await publish_inbox_event(
        project_id, lead.subscriber_id, "contact.photo", {"profile_pic_url": photo}
    )
    if old:
        await delete_unused_media(db, old)


async def store_copy(
    db: AsyncSession, project_id: int, lead: Lead, data: bytes, key: str, *, replaces: str
) -> bool:
    """Show this picture, unless the contact has a photo from another source."""
    photo = await _upload(project_id, data)
    if photo is None:
        return False
    await lock_lead(db, lead)
    if lead.profile_pic_url and not (copy_key(lead) or "").startswith(replaces):
        await db.commit()  # a better photo arrived meanwhile
        await delete_unused_media(db, [photo])
        return True
    await _show(db, project_id, lead, photo, key)
    return True


async def remove_copy(db: AsyncSession, project_id: int, lead: Lead, prefix: str) -> bool:
    """Take away our copy if it came from this source (its key starts with `prefix`)."""
    if not (copy_key(lead) or "").startswith(prefix):
        return False
    await lock_lead(db, lead)
    if not (copy_key(lead) or "").startswith(prefix):
        await db.commit()
        return False
    await _show(db, project_id, lead, None, None)
    return True


def _allowed(url: str, hosts: tuple[str, ...]) -> SplitResult | None:
    """Only the channel's own picture servers: we never fetch any other address."""
    try:
        parts = urlsplit(url)
        ok = (
            parts.scheme == "https"
            and (parts.hostname or "").endswith(hosts)
            and parts.port in (None, 443)
        )
    except ValueError:
        return None
    return parts if ok else None


async def _download(url: str) -> bytes | None:
    try:
        async with (
            httpx.AsyncClient(timeout=10, follow_redirects=False) as client,
            client.stream("GET", url) as res,
        ):
            if res.status_code != 200:
                return None
            if not res.headers.get("content-type", "").startswith("image/"):
                return None
            data = b""
            async for chunk in res.aiter_bytes():
                data += chunk
                if len(data) > MAX_PHOTO_BYTES:
                    return None
            return data or None
    except httpx.HTTPError:
        return None


async def save_contact_photo(
    db: AsyncSession, project_id: int, lead: Lead, url: str, hosts: tuple[str, ...]
) -> bool:
    """Show this photo on the contact, as our own copy when Cloudinary is set up.

    Returns True if the contact's photo changed. The link's path names the picture (the rest is
    its expiry), so an unchanged photo isn't copied again.
    """
    parts = _allowed(url, hosts)
    if parts is None:
        return False
    # Facebook's "lookaside" links name the picture in the query instead.
    in_query = (parts.hostname or "").endswith(".fbsbx.com")
    key = (f"{parts.path}?{parts.query}" if in_query else parts.path)[:500]
    if copy_key(lead) == key:
        return False
    copy: str | None = None
    if configure_cloudinary():
        data = await _download(url)
        if data is not None:
            copy = await _upload(project_id, data)
    if copy is None and has_copy(lead):
        return False  # an older lasting copy beats a link that expires
    photo = copy or url
    if len(photo) > 1024:  # the column's size
        return False
    await lock_lead(db, lead)
    if lead.profile_pic_url == photo:
        await db.commit()
        return False
    # Without a copy it's only a temporary link: no key, so it is copied next time.
    await _show(db, project_id, lead, photo, key if copy else None)
    return True
