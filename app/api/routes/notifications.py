"""The current teammate's notification bell."""

from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy import delete, desc, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.lead import Lead
from app.models.notification import Notification
from app.models.project import Project

router = APIRouter(prefix="/api/notifications", tags=["notifications"])


@router.get("")
async def list_notifications(
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    uname = str(user["sub"])
    rows = (
        await db.execute(
            select(
                Notification,
                Project.name,
                Lead.profile_pic_url,
                Lead.first_name,
                Lead.username,
                Lead.channel,
            )
            .join(Project, Project.id == Notification.project_id)
            .outerjoin(
                Lead,
                (Lead.project_id == Notification.project_id)
                & (Lead.subscriber_id == Notification.subscriber_id),
            )
            .where(Notification.username == uname)
            .order_by(desc(Notification.created_at_ms))
            .limit(40)
        )
    ).all()
    unread = await db.scalar(
        select(func.count())
        .select_from(Notification)
        .where(Notification.username == uname, Notification.is_read.is_(False))
    )
    unread_messages = await db.scalar(
        select(func.count())
        .select_from(Notification)
        .where(
            Notification.username == uname,
            Notification.is_read.is_(False),
            Notification.kind == "message",
        )
    )
    return {
        "unread": int(unread or 0),
        "unread_messages": int(unread_messages or 0),
        "items": [
            {
                "id": n.id,
                "kind": n.kind,
                "project_id": n.project_id,
                "project_name": pname,
                "subscriber_id": n.subscriber_id,
                "title": n.title,
                "body": n.body,
                "is_read": n.is_read,
                "created_at_ms": n.created_at_ms,
                "avatar_url": pic_url or None,
                "sender_name": (first_name or lead_username or "").strip() or None,
                "channel": channel or None,
            }
            for n, pname, pic_url, first_name, lead_username, channel in rows
        ],
    }


@router.post("/{notification_id}/read")
async def mark_read(
    notification_id: int,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    await db.execute(
        update(Notification)
        .where(Notification.id == notification_id, Notification.username == str(user["sub"]))
        .values(is_read=True)
    )
    await db.commit()
    return {"status": "ok"}


@router.post("/read-all")
async def mark_all_read(
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    await db.execute(
        update(Notification)
        .where(Notification.username == str(user["sub"]), Notification.is_read.is_(False))
        .values(is_read=True)
    )
    await db.commit()
    return {"status": "ok"}


@router.delete("/{notification_id}")
async def delete_notification(
    notification_id: int,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    await db.execute(
        delete(Notification).where(
            Notification.id == notification_id,
            Notification.username == str(user["sub"]),
        )
    )
    await db.commit()
    return {"status": "ok"}


@router.delete("")
async def clear_notifications(
    read_only: bool = False,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    stmt = delete(Notification).where(Notification.username == str(user["sub"]))
    if read_only:
        stmt = stmt.where(Notification.is_read.is_(True))
    await db.execute(stmt)
    await db.commit()
    return {"status": "ok"}
