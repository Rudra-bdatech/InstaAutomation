"""Dashboard analytics and contacts directory routes, scoped to the selected project."""

from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_project
from app.core.database import get_db
from app.models.comment import CommentEvent
from app.models.flow import Flow, FlowSend
from app.models.lead import Lead
from app.models.link import LinkClick, TrackedLink
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog

router = APIRouter(prefix="/api", tags=["analytics"])


@router.get("/analytics/summary")
async def analytics_summary(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Return key console KPIs for the selected project."""
    pid = project.id

    async def count(stmt: Any) -> int:
        return int(await db.scalar(stmt) or 0)

    total_leads = await count(select(func.count()).select_from(Lead).where(Lead.project_id == pid))
    total_messages = await count(
        select(func.count()).select_from(Message).where(Message.project_id == pid)
    )
    total_flows = await count(select(func.count()).select_from(Flow).where(Flow.project_id == pid))
    total_sends = await count(
        select(func.count())
        .select_from(FlowSend)
        .join(Flow, Flow.id == FlowSend.flow_id)
        .where(Flow.project_id == pid)
    )
    total_clicks = await count(
        select(func.count())
        .select_from(LinkClick)
        .join(TrackedLink, TrackedLink.code == LinkClick.code)
        .where(TrackedLink.project_id == pid)
    )
    total_comments = await count(
        select(func.count()).select_from(CommentEvent).where(CommentEvent.project_id == pid)
    )

    ctr = round((total_clicks / total_sends) * 100, 1) if total_sends > 0 else 0.0

    recent_errors = list(
        (
            await db.scalars(
                select(ErrorLog)
                .where(or_(ErrorLog.project_id == pid, ErrorLog.project_id.is_(None)))
                .order_by(desc(ErrorLog.id))
                .limit(10)
            )
        ).all()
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
    project: Project = Depends(get_project),
) -> list[dict[str, Any]]:
    """Searchable contact list for the selected project."""
    stmt = select(Lead).where(Lead.project_id == project.id)
    if q.strip():
        pattern = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                Lead.username.ilike(pattern),
                Lead.first_name.ilike(pattern),
                Lead.email.ilike(pattern),
            )
        )
    leads = list((await db.scalars(stmt.order_by(desc(Lead.created_at)).limit(200))).all())
    return [
        {
            "subscriber_id": lead.subscriber_id,
            "username": lead.username,
            "first_name": lead.first_name,
            "email": lead.email,
            "channel": lead.channel,
            "status": lead.status,
            "stage": lead.stage,
            "created_at": lead.created_at.isoformat(),
        }
        for lead in leads
    ]
