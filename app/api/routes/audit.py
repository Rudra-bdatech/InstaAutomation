"""The Activity list. Only the main admin account sees it, not teammates made admins."""

from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_main_admin
from app.core.database import get_db
from app.models.audit import AuditLog

router = APIRouter(prefix="/api/audit", tags=["audit"])


@router.get("")
async def list_activity(
    before: int | None = Query(None, ge=1, le=2**31 - 1),
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_main_admin),
) -> list[dict[str, Any]]:
    """Newest first. `before` (an id) gives the ones older than that."""
    stmt = select(AuditLog).order_by(AuditLog.id.desc()).limit(limit)
    if before is not None:
        stmt = stmt.where(AuditLog.id < before)
    return [
        {
            "id": r.id, "at_ms": r.created_at_ms, "username": r.username, "action": r.action,
            "detail": r.detail, "project": r.project, "ip": r.ip,
        }
        for r in (await db.scalars(stmt)).all()
    ]
