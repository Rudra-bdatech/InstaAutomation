"""Live Inbox API routes and real-time Redis Pub/Sub WebSocket."""

import asyncio
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SESSION_COOKIE_NAME, get_project
from app.core.database import AsyncSessionLocal, get_db
from app.core.redis import get_redis, inbox_project_channel, publish_inbox_event
from app.core.security import verify_session_token
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.project import Project
from app.services.flow.engine import WINDOW_24H_MS, is_within_24h_window
from app.services.meta.client import MetaAPIError, send_dm

router = APIRouter(tags=["inbox"])


class ManualReplyRequest(BaseModel):
    """Manual DM reply sent by a human agent from the Web Inbox."""

    text: str
    attachment_url: str | None = None


class TagRequest(BaseModel):
    """Add or remove a tag on a contact."""

    tag: str


async def _get_lead(db: AsyncSession, project: Project, subscriber_id: str) -> Lead:
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contact not found")
    return lead


def _window_remaining_ms(lead: Lead, now_ms: int) -> int:
    if lead.channel != "instagram":
        return WINDOW_24H_MS  # Only Instagram enforces Meta's 24-hour messaging window.
    if not lead.last_inbound_at:
        return 0
    return max(0, (lead.last_inbound_at + WINDOW_24H_MS) - now_ms)


@router.get("/api/inbox/threads")
async def list_threads(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> list[dict[str, Any]]:
    """List the project's contacts ordered by most recent inbound activity."""
    leads = list(
        (
            await db.scalars(
                select(Lead)
                .where(Lead.project_id == project.id)
                .order_by(desc(Lead.last_inbound_at))
                .limit(100)
            )
        ).all()
    )
    now_ms = int(time.time() * 1000)
    threads: list[dict[str, Any]] = []
    for lead in leads:
        last_msg = await db.scalar(
            select(Message)
            .where(Message.project_id == project.id, Message.subscriber_id == lead.subscriber_id)
            .order_by(desc(Message.id))
            .limit(1)
        )
        threads.append(
            {
                "subscriber_id": lead.subscriber_id,
                "username": lead.username,
                "first_name": lead.first_name,
                "profile_pic_url": lead.profile_pic_url,
                "channel": lead.channel,
                "status": lead.status,
                "stage": lead.stage,
                "needs_human": lead.needs_human,
                "window_remaining_ms": _window_remaining_ms(lead, now_ms),
                "last_message": last_msg.text if last_msg else "",
                "last_message_at": last_msg.created_at_ms if last_msg else None,
            }
        )
    return threads


@router.get("/api/inbox/threads/{subscriber_id}")
async def get_thread(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Fetch full message history and tags for a specific contact."""
    lead = await _get_lead(db, project, subscriber_id)
    msgs = list(
        (
            await db.scalars(
                select(Message)
                .where(Message.project_id == project.id, Message.subscriber_id == subscriber_id)
                .order_by(Message.id)
            )
        ).all()
    )
    tags = list(
        (
            await db.scalars(
                select(LeadTag.tag).where(
                    LeadTag.project_id == project.id, LeadTag.subscriber_id == subscriber_id
                )
            )
        ).all()
    )
    now_ms = int(time.time() * 1000)
    return {
        "lead": {
            "subscriber_id": lead.subscriber_id,
            "username": lead.username,
            "first_name": lead.first_name,
            "profile_pic_url": lead.profile_pic_url,
            "channel": lead.channel,
            "status": lead.status,
            "stage": lead.stage,
            "needs_human": lead.needs_human,
            "window_remaining_ms": _window_remaining_ms(lead, now_ms),
            "tags": tags,
        },
        "messages": [
            {
                "id": m.id,
                "role": m.role,
                "text": m.text,
                "attachments": m.attachments,
                "created_at_ms": m.created_at_ms,
            }
            for m in msgs
        ],
    }


@router.post("/api/inbox/threads/{subscriber_id}/reply")
async def send_manual_reply(
    subscriber_id: str,
    body: ManualReplyRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Send a manual reply from the Web Inbox (Instagram enforces Meta's 24h window)."""
    lead = await _get_lead(db, project, subscriber_id)
    now_ms = int(time.time() * 1000)
    mid: str | None = None

    if lead.channel == "instagram":
        if not is_within_24h_window(lead, now_ms):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="24-hour Meta messaging window has expired for this contact",
            )
        if not project.ig_token or not project.ig_user_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Instagram account is not connected yet",
            )
        try:
            mid = await send_dm(
                project.ig_token,
                project.ig_user_id,
                subscriber_id,
                body.text,
                attachment_url=body.attachment_url,
            )
        except MetaAPIError as exc:
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    # Website chats need no send call: the visitor's widget receives the inbox event below.

    db.add(
        Message(
            project_id=project.id,
            subscriber_id=subscriber_id,
            role="agent",
            text=body.text,
            mid=mid,
            attachments=(
                [{"type": "image", "url": body.attachment_url}] if body.attachment_url else []
            ),
            created_at_ms=now_ms,
        )
    )
    # Pause the bot for 24h so a human conversation stays uninterrupted.
    lead.bot_paused_at = now_ms
    lead.needs_human = False
    await db.commit()

    await publish_inbox_event(
        project.id,
        subscriber_id,
        "message.created",
        {"role": "agent", "text": body.text, "mid": mid, "created_at_ms": now_ms},
    )
    return {"status": "sent", "mid": mid}


@router.post("/api/inbox/threads/{subscriber_id}/toggle-pause")
async def toggle_pause(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, str]:
    """Pause or resume automated flows on a lead thread."""
    lead = await _get_lead(db, project, subscriber_id)
    lead.status = "paused" if lead.status == "active" else "active"
    await db.commit()
    return {"status": lead.status}


@router.post("/api/inbox/threads/{subscriber_id}/tags")
async def add_tag(
    subscriber_id: str,
    body: TagRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, str]:
    """Assign a tag to a contact."""
    await _get_lead(db, project, subscriber_id)
    tag = body.tag.strip()
    existing = await db.scalar(
        select(LeadTag).where(
            LeadTag.project_id == project.id,
            LeadTag.subscriber_id == subscriber_id,
            LeadTag.tag == tag,
        )
    )
    if existing is None and tag:
        db.add(LeadTag(project_id=project.id, subscriber_id=subscriber_id, tag=tag))
        await db.commit()
    return {"status": "ok"}


@router.websocket("/ws/inbox")
async def inbox_websocket(websocket: WebSocket) -> None:
    """Real-time stream of one project's inbox events, for logged-in admins only."""
    session = websocket.cookies.get(SESSION_COOKIE_NAME)
    project_id = websocket.query_params.get("project_id", "")
    if not session or verify_session_token(session) is None or not project_id.isdigit():
        await websocket.close(code=4401)
        return
    async with AsyncSessionLocal() as db:
        if await db.scalar(select(Project.id).where(Project.id == int(project_id))) is None:
            await websocket.close(code=4404)
            return

    await websocket.accept()
    channel = inbox_project_channel(int(project_id))
    pubsub = get_redis().pubsub()
    await pubsub.subscribe(channel)
    try:
        while True:
            message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
            if message and message.get("data"):
                await websocket.send_text(str(message["data"]))
            await asyncio.sleep(0.05)
    except WebSocketDisconnect:
        pass
    finally:
        await pubsub.unsubscribe(channel)
        await pubsub.aclose()  # type: ignore[no-untyped-call]
