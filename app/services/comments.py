"""Comment-to-DM handling shared by the webhook and the missed-comment backfill."""

import random

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import acquire_dm_rate_slot
from app.models.comment import CommentEvent
from app.models.flow import Flow
from app.models.lead import Lead
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services.alerts import record_send_failure
from app.services.conversations import lock_lead
from app.services.flow.engine import ScheduleDelayFn, start_flow_for_lead
from app.services.flow.matcher import match_comment_flow
from app.services.meta.client import MetaAPIError, send_public_reply
from app.services.meta.parser import ParsedComment


async def handle_comment(
    db: AsyncSession,
    c: ParsedComment,
    *,
    project: Project,
    flows: list[Flow],
    hourly_dm_limit: int,
    now_ms: int,
    schedule_delay: ScheduleDelayFn | None = None,
) -> str | None:
    """Match a comment to a flow and send its DM, recording the outcome.

    Returns the stored status (sent | repeat | queued | failed | ignored), or None if this
    comment was already handled before (by the webhook or an earlier backfill pass).
    """
    existing = await db.scalar(
        select(CommentEvent).where(
            CommentEvent.project_id == project.id, CommentEvent.comment_id == c.comment_id
        )
    )
    if existing is not None:
        return None
    token, ig_user_id = project.ig_token, project.ig_user_id

    def _record(status: str, flow_id: int | None = None, error: str | None = None) -> None:
        db.add(
            CommentEvent(
                project_id=project.id,
                comment_id=c.comment_id,
                subscriber_id=c.subscriber_id,
                username=c.username,
                media_id=c.media_id,
                text=c.text,
                flow_id=flow_id,
                status=status,
                error=error,
                created_at_ms=c.created_at_ms,
            )
        )

    matched = match_comment_flow(flows, c.text, c.media_id)
    if matched is None:
        _record("ignored")
        await db.commit()
        return "ignored"

    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == c.subscriber_id)
    )
    if lead is None:
        lead = Lead(
            project_id=project.id,
            subscriber_id=c.subscriber_id,
            username=c.username,
            status="active",
            stage="opener",
            last_inbound_at=c.created_at_ms,
        )
        db.add(lead)
        await db.flush()
    if not (lead.metadata_json or {}).get("entry_source"):
        await lock_lead(db, lead)
        meta = dict(lead.metadata_json or {})
        entry_source: dict[str, object] = {
            "type": "ig_comment",
            "label": "IG Reel/Post Comment",
            "flow_name": matched.name,
        }
        if c.media_id:
            entry_source["media_id"] = c.media_id
        if matched.keyword:
            entry_source["keyword"] = matched.keyword
        meta["entry_source"] = entry_source
        lead.metadata_json = meta
        await db.commit()  # release the lock before any DM is sent
    if lead.status == "blocked":
        _record("ignored")
        await db.commit()
        return "ignored"

    if not token or not ig_user_id:
        _record("failed", matched.id, "Missing Instagram access token")
        await db.commit()
        return "failed"

    # Rate limit check (viral spike protection); drain_queued_comments retries these.
    if not await acquire_dm_rate_slot(project.id, hourly_dm_limit):
        _record("queued", matched.id)
        await db.commit()
        return "queued"

    try:
        started = await start_flow_for_lead(
            db=db,
            flow=matched,
            lead=lead,
            token=token,
            ig_user_id=ig_user_id,
            comment_id=c.comment_id,
            schedule_delay=schedule_delay,
        )
        if started and matched.public_replies:
            await send_public_reply(token, c.comment_id, random.choice(matched.public_replies))
        status = "sent" if started else "repeat"
        _record(status, matched.id)
        await db.commit()
        return status
    except MetaAPIError as exc:
        db.add(
            ErrorLog(
                project_id=project.id,
                kind="comment_dm",
                ref=c.comment_id,
                detail=str(exc),
                created_at_ms=now_ms,
            )
        )
        status = "queued" if exc.status_code == 429 else "failed"
        _record(status, matched.id, str(exc))
        await db.commit()
        if status == "failed":
            await record_send_failure(str(exc), project.name)
        return status
