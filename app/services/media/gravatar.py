"""Gravatar photos for contacts who have an email address but no photo of their own.

Gravatar (gravatar.com) lets people attach a public photo to their email. We send it only a
SHA-256 hash of the address, from the server, so it never sees who is using the Inbox. The
photo is decoration, not identity: anyone can type any address into a website form.

On unless the project turns it off; turning it off removes the photos that came from here.
"""

from __future__ import annotations

import hashlib
import logging
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis
from app.models.lead import Lead
from app.models.project import Project
from app.services.media import contact_photo

logger = logging.getLogger(__name__)

SETTING = "gravatar_photos"  # in widget_settings; missing means on
PREFIX = "gravatar:"
RECHECK_SECONDS = 7 * 86_400
RETRY_SECONDS = 3_600
SCAN = 300  # most recent contacts looked at per project and run
MAX_LOOKUPS = 20  # per run, all projects together


def gravatar_on(project: Project) -> bool:
    return bool((project.widget_settings or {}).get(SETTING, True))


def _hash(email: str) -> str:
    return hashlib.sha256(email.strip().lower().encode()).hexdigest()


async def _fetch(email_hash: str) -> tuple[bool, bytes | None]:
    """(answered, photo): (True, None) means they have no photo, (False, None) try later."""
    url = f"https://www.gravatar.com/avatar/{email_hash}"
    try:
        async with httpx.AsyncClient(timeout=8, follow_redirects=False) as client:
            res = await client.get(url, params={"s": "160", "d": "404", "r": "g"})
    except httpx.HTTPError:
        return False, None
    if res.status_code == 404:
        return True, None
    data = res.content
    if (
        res.status_code != 200
        or not res.headers.get("content-type", "").startswith("image/")
        or not 0 < len(data) <= contact_photo.MAX_PHOTO_BYTES
    ):
        return False, None
    return True, data


async def _check(db: AsyncSession, project_id: int, lead: Lead, email_hash: str) -> bool:
    """Look one contact up. Returns False if Gravatar couldn't be asked."""
    answered, data = await _fetch(email_hash)
    if not answered:
        return False
    if data is None:
        await contact_photo.remove_copy(db, project_id, lead, PREFIX)
        return True
    key = f"{PREFIX}{email_hash}:{hashlib.sha256(data).hexdigest()[:16]}"
    if contact_photo.copy_key(lead) == key:
        return True
    return await contact_photo.store_copy(db, project_id, lead, data, key, replaces=PREFIX)


async def refresh_gravatars(db: AsyncSession) -> int:
    """Look up new contacts, and known ones once a week. Returns how many were looked up."""
    if not contact_photo.can_copy():
        return 0
    redis = get_redis()
    lookups = 0
    projects: list[Any] = list((await db.scalars(select(Project))).all())
    for project_id, on in [(p.id, gravatar_on(p)) for p in projects]:
        query = select(Lead).where(Lead.project_id == project_id, Lead.email.is_not(None))
        if not on:
            query = query.where(Lead.profile_pic_url.is_not(None))
        leads = (
            await db.scalars(query.order_by(Lead.last_inbound_at.desc().nulls_last()).limit(SCAN))
        ).all()
        # Plain values first: a rollback below would expire the loaded rows.
        todo = [
            (lead.subscriber_id, _hash(lead.email or ""))
            for lead in leads
            if "@" in (lead.email or "")
            and (
                (contact_photo.copy_key(lead) or "").startswith(PREFIX)
                or (on and not lead.profile_pic_url)
            )
        ]
        for subscriber_id, email_hash in todo:
            gate = f"instaflow:{project_id}:gravatar:{subscriber_id}:{email_hash[:16]}"
            if on:
                if lookups >= MAX_LOOKUPS:
                    return lookups
                if not await redis.set(gate, "1", nx=True, ex=RECHECK_SECONDS):
                    continue
                lookups += 1
            try:
                lead = await db.get(Lead, (project_id, subscriber_id))
                if lead is None:
                    continue
                if not on:
                    await contact_photo.remove_copy(db, project_id, lead, PREFIX)
                    await redis.delete(gate)  # switched on again: look it up straight away
                elif not await _check(db, project_id, lead, email_hash):
                    await redis.expire(gate, RETRY_SECONDS)
            except Exception:  # noqa: BLE001 - one contact must not stop the others
                await db.rollback()
                logger.exception("Gravatar photo failed (project %s)", project_id)
    return lookups
