"""Remove a deleted chat's (or project's) files from Cloudinary, safely.

Every upload is its own Cloudinary file, so a file normally belongs to one chat. Some files
are shared on purpose (an automation's image sent to many chats, the chatbot's logo). So a
file is deleted only when nothing in the database still uses it: no message, automation,
chatbot setting or saved Instagram copy. It's reference counting, like Intercom.

Only files InstaFlow uploaded itself are touched: our cloud name, under "instaflow/".
"""

import asyncio
import json
import logging
import re
from typing import Any
from urllib.parse import unquote

from sqlalchemy import String, cast, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.flow import Flow
from app.models.help import HelpArticle, HelpArticleVersion
from app.models.lead import Lead
from app.models.message import MediaCache, Message
from app.models.project import Project
from app.models.ticket import Ticket

logger = logging.getLogger(__name__)

_CLOUDINARY_URL = re.compile(
    r"^https://res\.cloudinary\.com/([^/]+)/(image|video|raw)/upload/(?:v\d+/)?([^?#]+)$"
)
_URL_IN_TEXT = re.compile(r"https://res\.cloudinary\.com/[^\s\"'<>\\]+")
BATCH = 100  # Cloudinary's limit per delete call


def asset_of(url: str) -> tuple[str, str] | None:
    """(resource_type, public_id) for a file InstaFlow uploaded, else None."""
    match = _CLOUDINARY_URL.match(url or "")
    if not match:
        return None
    cloud, resource_type, path = match.groups()
    if not cloud or cloud != get_settings().CLOUDINARY_CLOUD_NAME:
        return None
    path = unquote(path)
    if not path.startswith("instaflow/"):
        return None  # never touch anything else in the account
    if resource_type != "raw" and "." in path.rsplit("/", 1)[-1]:
        path = path.rsplit(".", 1)[0]  # image/video public ids have no extension
    return resource_type, path


def attachment_urls(attachments: list[Any] | None) -> list[str]:
    urls: list[str] = []
    for item in attachments or []:
        if not isinstance(item, dict):
            continue
        url = item.get("url") or (item.get("payload") or {}).get("url")
        if isinstance(url, str) and url.startswith("https://res.cloudinary.com/"):
            urls.append(url)
    return urls


async def conversation_media(
    db: AsyncSession, project_id: int, subscriber_id: str
) -> tuple[list[str], list[str]]:
    """The chat's Cloudinary file links, and the message ids of its saved Instagram copies."""
    rows = (
        await db.execute(
            select(Message.attachments, Message.mid).where(
                Message.project_id == project_id, Message.subscriber_id == subscriber_id
            )
        )
    ).all()
    return await _with_cached(db, rows)


async def project_media(db: AsyncSession, project: Project) -> tuple[list[str], list[str]]:
    """Every Cloudinary file of a project: chats, automations, help center, tickets and settings."""
    rows = (
        await db.execute(
            select(Message.attachments, Message.mid).where(Message.project_id == project.id)
        )
    ).all()
    urls, mids = await _with_cached(db, rows)
    for draft, published in (
        await db.execute(
            select(Flow.draft_graph, Flow.published_graph).where(Flow.project_id == project.id)
        )
    ).all():
        urls += _URL_IN_TEXT.findall(f"{draft} {published}")
    for body, published_body in (
        await db.execute(
            select(HelpArticle.body_html, HelpArticle.published_body_html).where(
                HelpArticle.project_id == project.id
            )
        )
    ).all():
        urls += _URL_IN_TEXT.findall(f"{body} {published_body or ''}")
    for rev_body in (
        await db.scalars(
            select(HelpArticleVersion.body_html)
            .join(HelpArticle, HelpArticleVersion.article_id == HelpArticle.id)
            .where(HelpArticle.project_id == project.id)
        )
    ).all():
        urls += _URL_IN_TEXT.findall(rev_body or "")
    for video_url in (
        await db.scalars(
            select(Ticket.video_url).where(
                Ticket.project_id == project.id, Ticket.video_url.is_not(None)
            )
        )
    ).all():
        urls += _URL_IN_TEXT.findall(video_url or "")
    for pic_url in (
        await db.scalars(
            select(Lead.profile_pic_url).where(
                Lead.project_id == project.id, Lead.profile_pic_url.is_not(None)
            )
        )
    ).all():
        urls += _URL_IN_TEXT.findall(pic_url or "")
    for settings_blob in (project.widget_settings, project.help_settings):
        if settings_blob:
            urls += _URL_IN_TEXT.findall(json.dumps(settings_blob))
    return list(dict.fromkeys(urls)), mids


async def _with_cached(db: AsyncSession, rows: Any) -> tuple[list[str], list[str]]:
    urls: list[str] = []
    mids: list[str] = []
    for attachments, mid in rows:
        urls += attachment_urls(attachments)
        if mid:
            mids.append(mid)
    if mids:
        cached = await db.scalars(select(MediaCache.cloudinary_url).where(MediaCache.mid.in_(mids)))
        urls += [u for u in cached.all() if u]
    return list(dict.fromkeys(urls)), mids


async def forget_cached(db: AsyncSession, mids: list[str]) -> None:
    """Drop the saved-copy records of deleted messages (their files are cleaned up next)."""
    for start in range(0, len(mids), 500):
        await db.execute(delete(MediaCache).where(MediaCache.mid.in_(mids[start : start + 500])))


async def still_used(db: AsyncSession, url: str) -> bool:
    """True if any message, automation, help article, ticket, setting or saved copy still uses the file."""
    checks = [
        select(Message.id).where(cast(Message.attachments, String).contains(url)).limit(1),
        select(MediaCache.mid).where(MediaCache.cloudinary_url == url).limit(1),
        select(Flow.id)
        .where(
            cast(Flow.draft_graph, String).contains(url)
            | cast(Flow.published_graph, String).contains(url)
        )
        .limit(1),
        select(HelpArticle.id)
        .where(
            HelpArticle.body_html.contains(url)
            | HelpArticle.published_body_html.contains(url)
        )
        .limit(1),
        select(HelpArticleVersion.id)
        .where(HelpArticleVersion.body_html.contains(url))
        .limit(1),
        select(Ticket.id).where(Ticket.video_url.contains(url)).limit(1),
        select(Lead.subscriber_id).where(Lead.profile_pic_url.contains(url)).limit(1),
        select(Project.id)
        .where(
            cast(Project.widget_settings, String).contains(url)
            | cast(Project.help_settings, String).contains(url)
        )
        .limit(1),
    ]
    for stmt in checks:
        if await db.scalar(stmt) is not None:
            return True
    return False


async def delete_unused_media(db: AsyncSession, urls: list[str]) -> int:
    """Delete from Cloudinary the files no longer used anywhere. Returns how many."""
    by_type: dict[str, list[str]] = {}
    for url in dict.fromkeys(urls):
        asset = asset_of(url)
        if asset is None or await still_used(db, url):
            continue
        resource_type, public_id = asset
        by_type.setdefault(resource_type, []).append(public_id)
    if not by_type:
        return 0

    from app.services.media.cloudinary_svc import configure_cloudinary

    if not configure_cloudinary():
        logger.warning("Cloudinary is not configured; %d files not deleted", len(urls))
        return 0
    import cloudinary.api

    deleted = 0
    for resource_type, public_ids in by_type.items():
        for start in range(0, len(public_ids), BATCH):
            batch = public_ids[start : start + BATCH]
            try:
                await asyncio.to_thread(
                    cloudinary.api.delete_resources,
                    batch,
                    resource_type=resource_type,
                    type="upload",
                    invalidate=True,  # old links stop working too, not just new ones
                )
                deleted += len(batch)
            except Exception:  # keep going; a failed batch just stays in Cloudinary
                logger.exception(
                    "Couldn't delete %d %s files from Cloudinary", len(batch), resource_type
                )
    return deleted
