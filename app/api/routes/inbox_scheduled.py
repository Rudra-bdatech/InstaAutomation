"""Schedule send: write an email reply now, have it go out later (like Gmail).

A scheduled reply is sent through the same code as the Send button, as the teammate who
scheduled it, so Cc, signature, auto-assign and the bot pause all behave the same.
"""

import logging
import time
from types import SimpleNamespace
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_inbox_project
from app.core.database import get_db
from app.core.redis import publish_inbox_event
from app.models.lead import Lead
from app.models.project import Project
from app.models.scheduled_reply import FAILED, SCHEDULED, SENDING, ScheduledReply
from app.models.team import ProjectMember, TeamUser
from app.services.chat_access import lead_visible, scope_for

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/inbox", tags=["inbox-scheduled"])

MIN_AHEAD_MS = 60_000  # at least a minute from now
MAX_AHEAD_MS = 365 * 24 * 3600 * 1000
MAX_PENDING = 20  # per conversation
STUCK_MS = 15 * 60_000  # a send that never finished (worker restarted) is reported


class ScheduleIn(BaseModel):
    text: str = Field(min_length=1, max_length=20_000)
    send_at_ms: int
    cc: list[str] | None = Field(default=None, max_length=20)
    bcc: list[str] | None = Field(default=None, max_length=20)


def scheduled_out(row: ScheduledReply) -> dict[str, Any]:
    return {
        "id": row.id,
        "text": row.text,
        "cc": row.cc,
        "bcc": list(row.bcc or []),
        "send_at_ms": row.send_at_ms,
        "status": row.status,
        "error": row.error,
        "author": str((row.author or {}).get("sub") or ""),
        "created_at_ms": row.created_at_ms,
    }


async def thread_scheduled(
    db: AsyncSession, project_id: int, subscriber_id: str
) -> list[dict[str, Any]]:
    rows = (
        await db.scalars(
            select(ScheduledReply)
            .where(
                ScheduledReply.project_id == project_id,
                ScheduledReply.subscriber_id == subscriber_id,
                ScheduledReply.status.in_([SCHEDULED, SENDING, FAILED]),
            )
            .order_by(ScheduledReply.send_at_ms)
        )
    ).all()
    return [scheduled_out(r) for r in rows]


def _clean(values: list[str] | None, skip: set[str]) -> list[str]:
    from app.services.email_channel import clean_cc

    typed = [v.strip().lower() for v in values or [] if v.strip()]
    out = clean_cc(typed, skip)
    bad = [v for v in typed if v not in out and v not in skip]
    if bad:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Not a valid email address: {bad[0][:80]}",
        )
    return out


@router.post("/threads/{subscriber_id}/scheduled")
async def schedule_reply(
    subscriber_id: str,
    body: ScheduleIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    from app.services.email_inbox import mailbox_connected

    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is None or not lead_visible(project, lead):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")
    if lead.channel != "email":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Schedule send is for email replies"
        )
    if not mailbox_connected(project):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="The support mailbox isn't connected."
        )
    now_ms = int(time.time() * 1000)
    if not now_ms + MIN_AHEAD_MS <= body.send_at_ms <= now_ms + MAX_AHEAD_MS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Pick a time at least a minute from now and within a year.",
        )
    pending = await db.scalars(
        select(ScheduledReply.id).where(
            ScheduledReply.project_id == project.id,
            ScheduledReply.subscriber_id == subscriber_id,
            ScheduledReply.status == SCHEDULED,
        )
    )
    if len(pending.all()) >= MAX_PENDING:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"This conversation already has {MAX_PENDING} scheduled replies.",
        )
    skip = {
        (lead.email or subscriber_id.removeprefix("email:")).lower(),
        str(project.email_address or "").lower(),
    }
    row = ScheduledReply(
        project_id=project.id,
        subscriber_id=subscriber_id,
        text=body.text.strip(),
        cc=_clean(body.cc, skip) if body.cc is not None else None,
        bcc=_clean(body.bcc, skip),
        author={k: user.get(k) for k in ("sub", "role", "uid")},
        send_at_ms=body.send_at_ms,
        status=SCHEDULED,
        created_at_ms=now_ms,
    )
    db.add(row)
    await db.commit()
    await publish_inbox_event(project.id, subscriber_id, "scheduled.changed", {})
    return scheduled_out(row)


async def _own_row(db: AsyncSession, project: Project, reply_id: int) -> ScheduledReply:
    row = await db.scalar(
        select(ScheduledReply).where(
            ScheduledReply.id == reply_id, ScheduledReply.project_id == project.id
        )
    )
    lead = (
        await db.scalar(
            select(Lead).where(
                Lead.project_id == project.id, Lead.subscriber_id == row.subscriber_id
            )
        )
        if row is not None
        else None
    )
    if row is None or not lead_visible(project, lead):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Scheduled reply not found"
        )
    return row


@router.delete("/scheduled/{reply_id}")
async def cancel_scheduled(
    reply_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    _user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    row = await _own_row(db, project, reply_id)
    if row.status == SENDING:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="It's being sent right now"
        )
    sub = row.subscriber_id
    await db.delete(row)
    await db.commit()
    await publish_inbox_event(project.id, sub, "scheduled.changed", {})
    return {"status": "cancelled"}


@router.post("/scheduled/{reply_id}/send")
async def send_scheduled_now(
    reply_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    row = await _own_row(db, project, reply_id)
    if not await _claim(db, row.id, (SCHEDULED, FAILED)):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="It's being sent right now"
        )
    await db.refresh(row)
    error = await deliver(db, row, user)
    if error:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=error)
    return {"status": "sent"}


async def _claim(db: AsyncSession, reply_id: int, from_status: tuple[str, ...]) -> bool:
    """Mark a row as sending, only if nobody else did first (cron and Send now can race)."""
    res = await db.execute(
        update(ScheduledReply)
        .where(ScheduledReply.id == reply_id, ScheduledReply.status.in_(from_status))
        .values(status=SENDING, error=None)
    )
    await db.commit()
    return bool(getattr(res, "rowcount", 0))


async def _author_still_allowed(
    db: AsyncSession, author: dict[str, Any], project: Project, subscriber_id: str
) -> bool:
    """They still have an account, and can still open this chat."""
    uid = author.get("uid")
    if author.get("role") != "agent" and uid is None:
        return True  # the main admin
    if not isinstance(uid, int):
        return False
    person = await db.scalar(
        select(TeamUser).where(TeamUser.id == uid, TeamUser.is_active.is_(True))
    )
    if person is None or person.is_admin:
        return person is not None
    member = await db.scalar(
        select(ProjectMember.project_id).where(
            ProjectMember.user_id == uid, ProjectMember.project_id == project.id
        )
    )
    if member is None:
        return False
    scope = await scope_for(db, project.id, person.username)
    if scope is None:
        return True
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    return scope.allows(lead)


async def deliver(
    db: AsyncSession, row: ScheduledReply, user: dict[str, Any] | None = None
) -> str | None:
    """Send a claimed row. Returns None when sent, or the reason it failed (row kept, red)."""
    from app.api.routes.inbox import ManualReplyRequest, send_manual_reply

    project_id, sub = row.project_id, row.subscriber_id
    error: str | None = None
    project = await db.get(Project, project_id)
    author = dict(row.author or {})
    sender = user or author
    if project is None:
        error = "The project no longer exists."
    elif user is None and not await _author_still_allowed(db, author, project, sub):
        error = "The teammate who scheduled this no longer has access."
    else:
        body = ManualReplyRequest(text=row.text, cc=row.cc, bcc=list(row.bcc or []) or None)
        no_request: Any = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
        try:
            await send_manual_reply(sub, body, no_request, db, project, sender)
        except HTTPException as exc:
            await db.rollback()
            error = str(exc.detail)[:300]
        except Exception:
            await db.rollback()
            logger.exception("Scheduled reply %s failed", row.id)
            error = "Something went wrong while sending."
    fresh = await db.get(ScheduledReply, row.id)
    if fresh is not None:
        if error:
            fresh.status = FAILED
            fresh.error = error
        else:
            await db.delete(fresh)  # it's a normal message in the chat now
        await db.commit()
    await publish_inbox_event(project_id, sub, "scheduled.changed", {})
    return error


async def send_due_replies(db: AsyncSession, now_ms: int) -> int:
    """Cron: send replies whose time has come; report sends that got interrupted."""
    stuck = (
        await db.scalars(
            select(ScheduledReply).where(
                ScheduledReply.status == SENDING,
                ScheduledReply.send_at_ms < now_ms - STUCK_MS,
            )
        )
    ).all()
    for row in stuck:
        row.status = FAILED
        row.error = "Sending was interrupted. Check the conversation before trying again."
    if stuck:
        await db.commit()
    due = (
        await db.scalars(
            select(ScheduledReply.id)
            .where(ScheduledReply.status == SCHEDULED, ScheduledReply.send_at_ms <= now_ms)
            .order_by(ScheduledReply.send_at_ms)
            .limit(50)
        )
    ).all()
    sent = 0
    for reply_id in due:
        if not await _claim(db, reply_id, (SCHEDULED,)):
            continue
        row = await db.get(ScheduledReply, reply_id)
        if row is None:
            continue
        await db.refresh(row)
        if await deliver(db, row) is None:
            sent += 1
    return sent
