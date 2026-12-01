"""Dashboard analytics, contacts directory, and settings routes."""

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin
from app.core.database import get_db
from app.models.comment import CommentEvent
from app.models.flow import Flow, FlowSend
from app.models.lead import Lead
from app.models.link import LinkClick
from app.models.message import Message
from app.models.setting import AppSetting, ErrorLog

router = APIRouter(prefix="/api", tags=["analytics-settings"])


class SettingsUpdate(BaseModel):
    """Save Instagram credentials or brand settings."""

    ig_token: str | None = None
    ig_user_id: str | None = None
    ig_handle: str | None = None
    ai_enabled: bool | None = None
    ai_system_prompt: str | None = None


@router.get("/analytics/summary")
async def analytics_summary(
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    """Return key console KPIs."""
    total_leads = await db.scalar(select(func.count()).select_from(Lead)) or 0
    total_messages = await db.scalar(select(func.count()).select_from(Message)) or 0
    total_flows = await db.scalar(select(func.count()).select_from(Flow)) or 0
    total_sends = await db.scalar(select(func.count()).select_from(FlowSend)) or 0
    total_clicks = await db.scalar(select(func.count()).select_from(LinkClick)) or 0
    total_comments = await db.scalar(select(func.count()).select_from(CommentEvent)) or 0

    ctr = round((total_clicks / total_sends) * 100, 1) if total_sends > 0 else 0.0

    recent_errors = list(
        (await db.scalars(select(ErrorLog).order_by(desc(ErrorLog.id)).limit(10))).all()
    )

    return {
        "leads": total_leads,
        "messages": total_messages,
        "flows": total_flows,
        "flow_sends": total_sends,
        "link_clicks": total_clicks,
        "comments_processed": total_comments,
        "ctr_percent": ctr,
        "recent_errors": [
            {"id": e.id, "kind": e.kind, "ref": e.ref, "detail": e.detail}
            for e in recent_errors
        ],
    }


@router.get("/contacts")
async def list_contacts(
    q: str = "",
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> list[dict[str, Any]]:
    """Searchable contact CRM list."""
    stmt = select(Lead).order_by(desc(Lead.created_at)).limit(200)
    if q.strip():
        pattern = f"%{q.strip()}%"
        stmt = (
            select(Lead)
            .where((Lead.username.ilike(pattern)) | (Lead.first_name.ilike(pattern)))
            .order_by(desc(Lead.created_at))
            .limit(200)
        )
    leads = list((await db.scalars(stmt)).all())
    return [
        {
            "subscriber_id": lead.subscriber_id,
            "username": lead.username,
            "first_name": lead.first_name,
            "status": lead.status,
            "stage": lead.stage,
            "created_at": lead.created_at.isoformat(),
        }
        for lead in leads
    ]


@router.get("/settings")
async def get_app_settings(
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    """Fetch current Instagram connection status (redacts raw token)."""
    rows = list((await db.scalars(select(AppSetting))).all())
    kv = {r.key: r.value for r in rows}
    return {
        "ig_connected": bool(kv.get("ig_token") and kv.get("ig_user_id")),
        "ig_user_id": kv.get("ig_user_id", ""),
        "ig_handle": kv.get("ig_handle", ""),
        "ai_enabled": kv.get("ai_enabled", "false") == "true",
        "ai_system_prompt": kv.get("ai_system_prompt", ""),
    }


@router.post("/settings")
async def save_app_settings(
    body: SettingsUpdate,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, str]:
    """Update Instagram token, user ID, or handle."""
    updates: dict[str, str | None] = {
        "ig_token": body.ig_token,
        "ig_user_id": body.ig_user_id,
        "ig_handle": body.ig_handle,
        "ai_system_prompt": body.ai_system_prompt,
    }
    if body.ai_enabled is not None:
        updates["ai_enabled"] = "true" if body.ai_enabled else "false"
    for k, v in updates.items():
        if v is not None:
            existing = await db.scalar(select(AppSetting).where(AppSetting.key == k))
            if existing:
                existing.value = v.strip()
            else:
                db.add(AppSetting(key=k, value=v.strip()))
    await db.commit()
    return {"status": "saved"}
