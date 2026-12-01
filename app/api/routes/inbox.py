"""Live Inbox API routes and real-time Redis Pub/Sub WebSocket."""

import asyncio
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin
from app.core.database import get_db
from app.core.redis import INBOX_GLOBAL_CHANNEL, get_redis, publish_inbox_event
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.setting import AppSetting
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


@router.get("/api/inbox/threads")
async def list_threads(
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> list[dict[str, Any]]:
    """List contacts ordered by most recent inbound activity."""
    leads = list(
        (
            await db.scalars(
                select(Lead).order_by(desc(Lead.last_inbound_at)).limit(100)
            )
        ).all()
    )
    now_ms = int(time.time() * 1000)
    threads: list[dict[str, Any]] = []
    for lead in leads:
        last_msg = await db.scalar(
            select(Message)
            .where(Message.subscriber_id == lead.subscriber_id)
            .order_by(desc(Message.id))
            .limit(1)
        )
        window_ms = (
            max(0, (lead.last_inbound_at + WINDOW_24H_MS) - now_ms)
            if lead.last_inbound_at
            else 0
        )
        threads.append(
            {
                "subscriber_id": lead.subscriber_id,
                "username": lead.username,
                "first_name": lead.first_name,
                "profile_pic_url": lead.profile_pic_url,
                "status": lead.status,
                "stage": lead.stage,
                "window_remaining_ms": window_ms,
                "last_message": last_msg.text if last_msg else "",
                "last_message_at": last_msg.created_at_ms if last_msg else None,
            }
        )
    return threads


@router.get("/api/inbox/threads/{subscriber_id}")
async def get_thread(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    """Fetch full message history and tags for a specific contact."""
    lead = await db.scalar(select(Lead).where(Lead.subscriber_id == subscriber_id))
    if lead is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contact not found")

    msgs = list(
        (
            await db.scalars(
                select(Message)
                .where(Message.subscriber_id == subscriber_id)
                .order_by(Message.id)
            )
        ).all()
    )
    tags = list(
        (
            await db.scalars(select(LeadTag.tag).where(LeadTag.subscriber_id == subscriber_id))
        ).all()
    )
    now_ms = int(time.time() * 1000)
    window_ms = (
        max(0, (lead.last_inbound_at + WINDOW_24H_MS) - now_ms) if lead.last_inbound_at else 0
    )

    return {
        "lead": {
            "subscriber_id": lead.subscriber_id,
            "username": lead.username,
            "first_name": lead.first_name,
            "profile_pic_url": lead.profile_pic_url,
            "status": lead.status,
            "stage": lead.stage,
            "window_remaining_ms": window_ms,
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
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    """Send a manual DM reply from the Web Inbox (enforces 24h Meta window)."""
    lead = await db.scalar(select(Lead).where(Lead.subscriber_id == subscriber_id))
    if lead is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contact not found")

    now_ms = int(time.time() * 1000)
    if not is_within_24h_window(lead, now_ms):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="24-hour Meta messaging window has expired for this contact",
        )

    token_row = await db.scalar(select(AppSetting).where(AppSetting.key == "ig_token"))
    user_row = await db.scalar(select(AppSetting).where(AppSetting.key == "ig_user_id"))
    if not token_row or not user_row:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Instagram account is not connected yet",
        )

    try:
        mid = await send_dm(
            token_row.value,
            user_row.value,
            subscriber_id,
            body.text,
            attachment_url=body.attachment_url,
        )
    except MetaAPIError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    msg = Message(
        subscriber_id=subscriber_id,
        role="agent",
        text=body.text,
        mid=mid,
        attachments=(
            [{"type": "image", "url": body.attachment_url}] if body.attachment_url else []
        ),
        created_at_ms=now_ms,
    )
    db.add(msg)
    # Pause AI replies for 24h so manual conversations stay uninterrupted.
    pause_key = f"ai_paused:{subscriber_id}"
    pause_row = await db.scalar(select(AppSetting).where(AppSetting.key == pause_key))
    if pause_row:
        pause_row.value = str(now_ms)
    else:
        db.add(AppSetting(key=pause_key, value=str(now_ms)))
    await db.commit()

    await publish_inbox_event(
        subscriber_id,
        "message.created",
        {"role": "agent", "text": body.text, "mid": mid, "created_at_ms": now_ms},
    )
    return {"status": "sent", "mid": mid}


@router.post("/api/inbox/threads/{subscriber_id}/toggle-pause")
async def toggle_pause(
    subscriber_id: str,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, str]:
    """Pause or resume automated flows on a lead thread."""
    lead = await db.scalar(select(Lead).where(Lead.subscriber_id == subscriber_id))
    if lead is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contact not found")
    lead.status = "paused" if lead.status == "active" else "active"
    await db.commit()
    return {"status": lead.status}


@router.post("/api/inbox/threads/{subscriber_id}/tags")
async def add_tag(
    subscriber_id: str,
    body: TagRequest,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, str]:
    """Assign a tag to a contact."""
    existing = await db.scalar(
        select(LeadTag).where(
            LeadTag.subscriber_id == subscriber_id,
            LeadTag.tag == body.tag.strip(),
        )
    )
    if existing is None:
        db.add(LeadTag(subscriber_id=subscriber_id, tag=body.tag.strip()))
        await db.commit()
    return {"status": "ok"}


@router.websocket("/ws/inbox")
async def inbox_websocket(websocket: WebSocket) -> None:
    """Real-time WebSocket stream backed by Redis Pub/Sub (replaces Durable Objects)."""
    await websocket.accept()
    r = get_redis()
    pubsub = r.pubsub()
    await pubsub.subscribe(INBOX_GLOBAL_CHANNEL)
    try:
        while True:
            message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
            if message and message.get("data"):
                await websocket.send_text(str(message["data"]))
            await asyncio.sleep(0.05)
    except WebSocketDisconnect:
        pass
    finally:
        await pubsub.unsubscribe(INBOX_GLOBAL_CHANNEL)
        await pubsub.aclose()  # type: ignore[no-untyped-call]
