"""The current teammate's notification bell."""

from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy import ColumnElement, and_, delete, desc, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.core.live import tell_after_commit
from app.models.lead import Lead
from app.models.notification import Notification
from app.models.project import Project
from app.models.team import ProjectMember
from app.services.chat_access import scope_for

router = APIRouter(prefix="/api/notifications", tags=["notifications"])


# About a chat, so only for people who can open it. Tickets and handed-over work are personal.
_CHAT_KINDS = ("message", "mention", "chat")


async def _still_theirs(db: AsyncSession, user: dict[str, Any]) -> list[ColumnElement[bool]]:
    """Leave out projects they've left, and chats they can't open any more (they were limited
    to their teams' chats, or the chat went to another team)."""
    if user.get("role") == "admin":
        return []
    uname = str(user["sub"])
    projects = (
        await db.scalars(
            select(ProjectMember.project_id).where(ProjectMember.user_id == user.get("uid"))
        )
    ).all()
    allowed: list[ColumnElement[bool]] = [Notification.project_id.in_(projects)]
    for pid in projects:
        scope = await scope_for(db, pid, uname)
        if scope is None:
            continue
        visible = select(Lead.subscriber_id).where(Lead.project_id == pid, scope.clause())
        allowed.append(
            or_(
                Notification.project_id != pid,
                Notification.kind.not_in(_CHAT_KINDS),
                Notification.subscriber_id.in_(visible),
            )
        )
    return [and_(*allowed)]


def _only(project_id: int | None) -> list[ColumnElement[bool]]:
    return [] if project_id is None else [Notification.project_id == project_id]


@router.get("")
async def list_notifications(
    project_id: int | None = None,
    current: int | None = None,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """`project_id`: only that project's entries (the bell's "All projects" switch is off).
    `current`: the selected project; unread_messages, the dot on Inbox, counts only that one."""
    uname = str(user["sub"])
    can_open = await _still_theirs(db, user)
    theirs = [*can_open, *_only(project_id)]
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
            .where(Notification.username == uname, *theirs)
            .order_by(desc(Notification.created_at_ms))
            .limit(40)
        )
    ).all()
    unread = await db.scalar(
        select(func.count())
        .select_from(Notification)
        .where(Notification.username == uname, Notification.is_read.is_(False), *theirs)
    )
    unread_messages = await db.scalar(
        select(func.count())
        .select_from(Notification)
        .where(
            Notification.username == uname,
            Notification.is_read.is_(False),
            Notification.kind == "message",
            *can_open,
            *_only(current),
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
    tell_after_commit(db, "bell.read", [str(user["sub"])])
    await db.commit()
    return {"status": "ok"}


@router.post("/read-all")
async def mark_all_read(
    project_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    await db.execute(
        update(Notification)
        .where(
            Notification.username == str(user["sub"]),
            Notification.is_read.is_(False),
            *_only(project_id),
        )
        .values(is_read=True)
    )
    tell_after_commit(db, "bell.read", [str(user["sub"])])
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
    tell_after_commit(db, "bell.read", [str(user["sub"])])
    await db.commit()
    return {"status": "ok"}


@router.delete("")
async def clear_notifications(
    read_only: bool = False,
    project_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    stmt = delete(Notification).where(
        Notification.username == str(user["sub"]), *_only(project_id)
    )
    if read_only:
        stmt = stmt.where(Notification.is_read.is_(True))
    await db.execute(stmt)
    tell_after_commit(db, "bell.read", [str(user["sub"])])
    await db.commit()
    return {"status": "ok"}
