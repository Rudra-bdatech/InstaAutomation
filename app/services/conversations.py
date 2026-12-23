"""Conversation status (Open / Snoozed / Closed), shared by the inbox, webhooks and widget.

Like Intercom: a conversation is Open until someone closes or snoozes it. A new message from
the contact reopens it, and a snooze ends on its own when its time is up.
"""

from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import publish_inbox_event
from app.models.lead import Lead, LeadTag
from app.models.message import Message

OPEN = "open"
SNOOZED = "snoozed"
CLOSED = "closed"
STATUSES = (OPEN, SNOOZED, CLOSED)

# Lead.status values: "active" and "paused" control the bot and flows; "blocked" also hides
# the contact from Open and keeps new messages from reopening the conversation.
BLOCKED = "blocked"


def apply_status(lead: Lead, status: str, now_ms: int, snoozed_until: int | None = None) -> None:
    """Change a conversation's status in the session (the caller commits)."""
    if lead.conversation_status == CLOSED and status != CLOSED and lead.closed_at:
        lead.last_closed_at_ms = lead.closed_at
    lead.conversation_status = status
    lead.snoozed_until = snoozed_until if status == SNOOZED else None
    lead.closed_at = now_ms if status == CLOSED else None
    if status == CLOSED:
        lead.needs_human = False
        # The next conversation starts fresh: chatbot rules may fire again.
        if (lead.metadata_json or {}).get("rules_fired"):
            lead.metadata_json = {
                k: v for k, v in (lead.metadata_json or {}).items() if k != "rules_fired"
            }


async def lock_lead(db: AsyncSession, lead: Lead) -> None:
    """Reload the contact and lock its row until the next commit.

    Several things update a contact's details (metadata_json) at once: a chatbot rule adding a
    note while the Inbox marks the chat as seen. Without the lock the later write would put back
    an older copy and erase the other one's change. Pending changes are flushed first, so
    nothing the caller already set is lost. (SQLite, used in tests, ignores the lock.)
    """
    await db.flush()
    await db.refresh(lead, with_for_update=True)


async def mark_receipt(
    db: AsyncSession, project_id: int, lead: Lead, at: int, *, seen: bool
) -> bool:
    """Our replies up to `at` reached the contact (and were read, if `seen`).

    Moves the chat's `visitor_delivered_at_ms` / `visitor_seen_at_ms` forward only, commits,
    and tells the Inbox so the ticks update live. Returns True if a mark moved.
    """
    if at <= 0:
        return False
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    keys = ["visitor_delivered_at_ms"] + (["visitor_seen_at_ms"] if seen else [])
    moved = [k for k in keys if at > int(meta.get(k) or 0)]
    if not moved:
        return False
    for k in moved:
        meta[k] = at
    lead.metadata_json = meta
    await db.commit()
    for k in moved:
        kind = "visitor.seen" if k == "visitor_seen_at_ms" else "visitor.delivered"
        await publish_inbox_event(project_id, lead.subscriber_id, kind, {"at_ms": at})
    return True


async def publish_status(lead: Lead) -> None:
    """Tell open dashboards and the visitor's widget about the new status."""
    await publish_inbox_event(
        lead.project_id,
        lead.subscriber_id,
        "conversation.status",
        {"status": lead.conversation_status, "snoozed_until": lead.snoozed_until},
    )


def reopen_on_message(lead: Lead, now_ms: int) -> bool:
    """A new message from the contact brings a snoozed or closed conversation back to Open."""
    if lead.conversation_status == OPEN or lead.status == BLOCKED:
        return False
    apply_status(lead, OPEN, now_ms)
    return True


async def wake_snoozed(db: AsyncSession, now_ms: int) -> int:
    """Reopen conversations whose snooze has ended. Returns how many."""
    due = list(
        (
            await db.scalars(
                select(Lead).where(
                    Lead.conversation_status == SNOOZED,
                    Lead.snoozed_until.is_not(None),
                    Lead.snoozed_until <= now_ms,
                )
            )
        ).all()
    )
    for lead in due:
        apply_status(lead, OPEN, now_ms)
    await db.commit()
    for lead in due:
        await publish_status(lead)
    return len(due)


async def delete_conversation(db: AsyncSession, project_id: int, subscriber_id: str) -> list[str]:
    """Permanently delete a contact's conversation: the contact, messages and tags.

    Returns the chat's Cloudinary file links: pass them to schedule_media_cleanup, which
    deletes the ones nothing else uses any more.
    """
    from app.services.media.cleanup import conversation_media, forget_cached

    media_urls, mids = await conversation_media(db, project_id, subscriber_id)
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project_id, Lead.subscriber_id == subscriber_id)
    )
    photo_copy = (lead.metadata_json or {}).get("photo_copy_url") if lead is not None else None
    if photo_copy:
        media_urls.append(str(photo_copy))  # our copy of their profile photo
    await forget_cached(db, mids)
    await db.execute(
        delete(Message).where(
            Message.project_id == project_id, Message.subscriber_id == subscriber_id
        )
    )
    await db.execute(
        delete(LeadTag).where(
            LeadTag.project_id == project_id, LeadTag.subscriber_id == subscriber_id
        )
    )
    # Automations forget them too: no follow-ups, and a new chat can go through them again.
    from app.models.flow import Flow, FlowLog, FlowRun, FlowStart

    project_flows = select(Flow.id).where(Flow.project_id == project_id)
    for table in (FlowRun, FlowStart, FlowLog):
        await db.execute(
            delete(table).where(
                table.subscriber_id == subscriber_id, table.flow_id.in_(project_flows)
            )
        )
    from app.models.scheduled_reply import ScheduledReply

    await db.execute(
        delete(ScheduledReply).where(
            ScheduledReply.project_id == project_id,
            ScheduledReply.subscriber_id == subscriber_id,
        )
    )
    await db.execute(
        delete(Lead).where(Lead.project_id == project_id, Lead.subscriber_id == subscriber_id)
    )
    await db.commit()
    # Open dashboards drop the thread; the visitor's widget starts a fresh chat.
    await publish_inbox_event(project_id, subscriber_id, "conversation.deleted", {})
    return media_urls


async def schedule_media_cleanup(pool: Any, urls: list[str]) -> None:
    """Delete unused files from Cloudinary in the background (the worker re-checks usage)."""
    if pool is not None and urls:
        await pool.enqueue_job("delete_media_job", urls)
