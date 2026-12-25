"""Keeps the Activity list: add `dependencies=[Depends(audited("Deleted a teammate"))]` to a
route and a line is saved each time it succeeds. `audit_note("Priya")` inside the route says
who or what it was about."""

import logging
import time
from collections.abc import AsyncGenerator, Callable
from contextvars import ContextVar
from typing import Any

from fastapi import Depends, Request
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.client_ip import client_ip
from app.core.database import get_db
from app.models.audit import AuditLog
from app.models.project import Project

logger = logging.getLogger(__name__)
KEEP_MS = 180 * 24 * 60 * 60 * 1000
_note: ContextVar[dict[str, str] | None] = ContextVar("audit_note", default=None)


def audit_note(text: str) -> None:
    box = _note.get()
    if box is not None:
        box["text"] = text


async def record(
    db: AsyncSession, request: Request, username: str, action: str,
    detail: str = "", project: str = "", merge: bool = False,
) -> None:
    """Save one line. A failure is only logged: the work itself is already done.
    `merge`: the same thing again within 10 minutes (settings save as you go) is one line."""
    now_ms = int(time.time() * 1000)
    try:
        if merge:
            last = await db.scalar(
                select(AuditLog)
                .where(AuditLog.username == username[:64])
                .order_by(AuditLog.id.desc())
                .limit(1)
            )
            if (
                last is not None
                and now_ms - last.created_at_ms < 600_000
                and (last.action, last.detail, last.project)
                == (action[:120], detail[:300], project[:128])
            ):
                return
        db.add(
            AuditLog(
                created_at_ms=now_ms,
                username=username[:64],
                action=action[:120],
                detail=detail[:300],
                project=project[:128],
                ip=client_ip(request)[:64],
            )
        )
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("Saving the activity %r failed", action)


def audited(action: str, merge: bool = False) -> Callable[..., AsyncGenerator[None, None]]:
    async def _record(
        request: Request,
        db: AsyncSession = Depends(get_db),
        user: dict[str, Any] = Depends(get_current_user),
    ) -> AsyncGenerator[None, None]:
        box = {"text": ""}
        _note.set(box)
        raw = request.path_params.get("project_id") or request.headers.get("x-project-id") or ""
        project = ""
        if str(raw).isdigit() and not request.url.path.startswith("/api/team"):
            project = await db.scalar(select(Project.name).where(Project.id == int(raw))) or ""
        yield  # an error in the route ends it here: nothing is saved
        await record(db, request, str(user["sub"]), action, box["text"], project, merge)

    return _record


async def prune(db: AsyncSession, now_ms: int) -> None:
    await db.execute(delete(AuditLog).where(AuditLog.created_at_ms < now_ms - KEEP_MS))
    await db.commit()
