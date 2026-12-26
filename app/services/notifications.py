"""Notification bell: mentions, assignments and new customer messages per teammate."""

import logging
import os
import time

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal
from app.models.lead import Lead
from app.models.notification import Notification
from app.models.team import ProjectMember, TeamUser
from app.services.chat_access import who_can_see

logger = logging.getLogger(__name__)


def contact_name(lead: Lead | None) -> str:
    if lead is None:
        return "A visitor"
    return (
        lead.first_name
        or (f"@{lead.username}" if lead.username else None)
        or lead.email
        or ("Instagram user" if lead.channel == "instagram" else "Website visitor")
    )


async def project_usernames(db: AsyncSession, project_id: int) -> list[str]:
    """Everyone who can open this project's Inbox: the main admin, extra admins, members."""
    members = (
        await db.scalars(
            select(TeamUser.username)
            .join(ProjectMember, ProjectMember.user_id == TeamUser.id)
            .where(ProjectMember.project_id == project_id, TeamUser.is_active.is_(True))
        )
    ).all()
    admins = (
        await db.scalars(
            select(TeamUser.username).where(
                TeamUser.is_admin.is_(True), TeamUser.is_active.is_(True)
            )
        )
    ).all()
    return list(dict.fromkeys([get_settings().ADMIN_USERNAME, *admins, *members]))


async def add_notifications(
    db: AsyncSession,
    project_id: int,
    usernames: list[str],
    kind: str,
    subscriber_id: str,
    title: str,
    body: str,
) -> None:
    """Add a bell entry for each user (caller commits).

    New-message entries are merged: while one for the same chat is still unread, it is
    refreshed instead of adding another, so a chatty visitor can't flood the bell.
    """
    now_ms = int(time.time() * 1000)
    body = body[:300]
    # Team-only teammates only hear about chats they can open. No autoflush: callers may
    # still be changing the chat, and an early flush would hide later in-place edits.
    with db.no_autoflush:
        lead = await db.scalar(
            select(Lead).where(
                Lead.project_id == project_id, Lead.subscriber_id == subscriber_id
            )
        )
        # A ticket's bell goes to the people it was given to, who can open it on any chat.
        if kind != "ticket":
            usernames = await who_can_see(db, project_id, lead, list(usernames))
        # Nobody gets a bell for a project they can't open (e.g. a team member whose
        # access was never given or was taken away).
        allowed = set(await project_usernames(db, project_id))
        usernames = [u for u in usernames if u in allowed]
    for uname in dict.fromkeys(usernames):
        existing = None
        if kind == "message":
            existing = await db.scalar(
                select(Notification).where(
                    Notification.username == uname,
                    Notification.project_id == project_id,
                    Notification.subscriber_id == subscriber_id,
                    Notification.kind == "message",
                    Notification.is_read.is_(False),
                )
            )
        if existing is not None:
            existing.title = title[:200]
            existing.body = body
            existing.created_at_ms = now_ms
        else:
            db.add(
                Notification(
                    username=uname,
                    project_id=project_id,
                    kind=kind,
                    subscriber_id=subscriber_id,
                    title=title[:200],
                    body=body,
                    created_at_ms=now_ms,
                )
            )


async def notify_new_message(project_id: int, subscriber_id: str, text: str) -> None:
    """Background task: a customer wrote, so everyone on the project gets a bell entry."""
    if os.getenv("PYTEST_CURRENT_TEST"):
        return
    try:
        async with AsyncSessionLocal() as db:
            lead = await db.scalar(
                select(Lead).where(
                    Lead.project_id == project_id, Lead.subscriber_id == subscriber_id
                )
            )
            await add_notifications(
                db,
                project_id,
                await project_usernames(db, project_id),
                "message",
                subscriber_id,
                f"New message from {contact_name(lead)}",
                text.strip() or "Sent a photo or file",
            )
            await db.commit()
    except Exception as exc:
        logger.debug("Message notification skipped: %s", exc)
