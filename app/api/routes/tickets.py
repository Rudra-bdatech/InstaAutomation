"""Tickets API for the team: list, view, create from a chat, change status, assign, notes.

Phase C adds reports, similar / trending tickets, the card's extra info and suggested replies.
"""

from typing import Any

from arq.jobs import Job
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_inbox_project
from app.core.config import get_settings
from app.core.database import get_db
from app.models.lead import Lead
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser
from app.models.ticket import Ticket, TicketEvent
from app.services import custom_fields as cf
from app.services import ticket_ai
from app.services import tickets as svc
from app.services.bot.ticket_flow import notify_status
from app.services.chat_access import lead_visible, pinned_scope
from app.services.chatbot_rules import apply_chatbot_rules
from app.services.notifications import add_notifications

router = APIRouter(prefix="/api/tickets", tags=["tickets"])


class TicketCreate(BaseModel):
    subscriber_id: str = Field(min_length=1, max_length=128)
    subject: str = Field(min_length=1, max_length=300)
    category: str = "other"


class TicketUpdate(BaseModel):
    status: str | None = None
    assignee: str | None = None
    category: str | None = None
    # Custom field values to set, by field id (None or "" clears one).
    fields: dict[str, str | int | float | bool | None] | None = Field(default=None, max_length=20)


class NoteIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


class SuggestReplyIn(BaseModel):
    subscriber_id: str = Field(min_length=1, max_length=128)


SUGGEST_TIMEOUT_SECONDS = 20


def _actor(user: dict[str, Any]) -> str:
    return f"agent:{user.get('sub', 'team')}"


async def _ticket(db: AsyncSession, project: Project, ticket_id: int) -> Ticket:
    ticket = await db.scalar(
        select(Ticket).where(Ticket.id == ticket_id, Ticket.project_id == project.id)
    )
    if ticket is None or not await _ticket_visible(db, project, ticket):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ticket not found")
    return ticket


async def _ticket_visible(db: AsyncSession, project: Project, ticket: Ticket) -> bool:
    """Team-only teammates see tickets of chats they can see, and tickets given to them."""
    scope = pinned_scope(project)
    if scope is None or ticket.assignee == scope.username:
        return True
    lead = await db.scalar(
        select(Lead).where(
            Lead.project_id == project.id, Lead.subscriber_id == ticket.subscriber_id
        )
    )
    return scope.allows(lead)


def _contact(lead: Lead | None) -> dict[str, Any]:
    if lead is None:
        return {"name": None, "username": None}
    return {"name": lead.first_name, "username": lead.username}


def _exists(exc: svc.TicketExists) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail=f"This chat already has an open ticket, #{svc.display_id(exc.ticket)}.",
    )


@router.get("/presence")
async def presence(project: Project = Depends(get_inbox_project)) -> dict[str, Any]:
    """Whether visitors currently see the team as online."""
    at = svc.now_ms()
    return {
        "team_live": await svc.team_live(project, at),
        "within_hours": svc.within_working_hours(project, at),
    }


@router.get("/report")
async def report(
    days: int = Query(7, ge=1, le=90),
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, Any]:
    """Ticket numbers for the last N days, compared with the N days before."""
    return await ticket_ai.ticket_report(db, project, svc.now_ms(), days)


@router.get("/trending")
async def trending(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> list[dict[str, Any]]:
    """Groups of 3+ look-alike tickets from the last 24 hours."""
    if pinned_scope(project) is not None:
        return []  # It quotes tickets from the whole project.
    return await ticket_ai.trending(db, project, svc.now_ms())


@router.post("/suggest-reply")
async def suggest_reply(
    body: SuggestReplyIn,
    request: Request,
    project: Project = Depends(get_inbox_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Draft a reply to the customer's latest question from Knowledge (runs on the worker)."""
    if pinned_scope(project) is not None:
        lead = await db.scalar(
            select(Lead).where(
                Lead.project_id == project.id, Lead.subscriber_id == body.subscriber_id
            )
        )
        if not lead_visible(project, lead):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found")
    pool = getattr(request.app.state, "arq", None)
    job: Job | None = (
        await pool.enqueue_job("suggest_reply_job", project.id, body.subscriber_id)
        if pool is not None
        else None
    )
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Background worker is unavailable; try again shortly.",
        )
    try:
        result: dict[str, Any] = await job.result(timeout=SUGGEST_TIMEOUT_SECONDS)
    except TimeoutError as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="That took too long. Try again in a minute.",
        ) from exc
    return result


@router.get("")
async def list_tickets(
    status_filter: str | None = Query(None, alias="status"),
    mine: bool = False,
    overdue: bool = False,
    q: str | None = Query(None, max_length=100),
    subscriber_id: str | None = None,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    stmt = select(Ticket, Lead).outerjoin(
        Lead,
        (Lead.project_id == Ticket.project_id) & (Lead.subscriber_id == Ticket.subscriber_id),
    )
    stmt = stmt.where(Ticket.project_id == project.id)
    scope = pinned_scope(project)
    if scope is not None:
        stmt = stmt.where(or_(scope.clause(), Ticket.assignee == scope.username))
    if status_filter == "active":
        stmt = stmt.where(Ticket.status.in_(svc.ACTIVE))
    elif status_filter in svc.STATUSES:
        stmt = stmt.where(Ticket.status == status_filter)
    if mine:
        stmt = stmt.where(Ticket.assignee == user.get("sub"))
    if overdue:
        stmt = stmt.where(
            Ticket.status.in_(svc.ACTIVE),
            Ticket.first_response_at_ms.is_(None),
            Ticket.due_at_ms < svc.now_ms(),
        )
    if subscriber_id:
        stmt = stmt.where(Ticket.subscriber_id == subscriber_id)
    if q and q.strip():
        term = q.strip().upper().removeprefix("#").removeprefix("TKT-")
        like = f"%{q.strip()}%"
        conditions: list[Any] = [Ticket.subject.ilike(like), Lead.first_name.ilike(like)]
        conditions += [Lead.username.ilike(like), Ticket.contact_email.ilike(like)]
        if term.isdigit():
            conditions.append(Ticket.id == int(term))
        stmt = stmt.where(or_(*conditions))
    rows = (await db.execute(stmt.order_by(desc(Ticket.id)).limit(200))).all()
    return [{**svc.serialize(t), "contact": _contact(lead)} for t, lead in rows]


@router.get("/{ticket_id}")
async def get_ticket(
    ticket_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, Any]:
    ticket = await _ticket(db, project, ticket_id)
    events = (
        await db.scalars(
            select(TicketEvent).where(TicketEvent.ticket_id == ticket.id).order_by(TicketEvent.id)
        )
    ).all()
    return {
        **svc.serialize(ticket),
        "events": [
            {"kind": e.kind, "actor": e.actor, "data": e.data, "created_at_ms": e.created_at_ms}
            for e in events
        ],
    }


@router.get("/{ticket_id}/insights")
async def insights(
    ticket_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, Any]:
    """The ticket card's extra info: summary, latest message, similar tickets, bot category."""
    ticket = await _ticket(db, project, ticket_id)
    return {
        "summary": ticket.summary,
        "analyzed": ticket.analyzed_at_ms is not None,
        "latest_message": await ticket_ai.latest_from_customer(db, ticket),
        "category_by_bot": await ticket_ai.category_by_bot(db, ticket),
        "similar": [
            s
            for s in await ticket_ai.similar_tickets(db, ticket, svc.now_ms())
            if pinned_scope(project) is None or await _similar_visible(db, project, s)
        ],
    }


async def _similar_visible(db: AsyncSession, project: Project, item: dict[str, Any]) -> bool:
    other = await db.scalar(
        select(Ticket).where(Ticket.id == item.get("id"), Ticket.project_id == project.id)
    )
    return other is not None and await _ticket_visible(db, project, other)


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_ticket(
    body: TicketCreate,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """A teammate opens a ticket for a chat, e.g. after a live chat that needs follow-up."""
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == body.subscriber_id)
    )
    if lead is None or not lead_visible(project, lead):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contact not found")
    try:
        ticket = await svc.create_ticket(
            db,
            project,
            lead,
            subject=body.subject,
            category=body.category,
            source="agent",
            actor=_actor(user),
            at_ms=svc.now_ms(),
        )
    except svc.TicketExists as exc:
        raise _exists(exc) from exc
    # The same "Ticket raised" chatbot rules run as when the bot raises one.
    await apply_chatbot_rules(
        db, project, lead, trigger="ticket_raised", text=body.subject or "", now_ms=svc.now_ms()
    )
    return svc.serialize(ticket)


async def _check_assignee(db: AsyncSession, project: Project, username: str) -> None:
    if username == get_settings().ADMIN_USERNAME:
        return
    member = await db.scalar(
        select(TeamUser.id)
        .join(ProjectMember, ProjectMember.user_id == TeamUser.id)
        .where(
            TeamUser.username == username,
            TeamUser.is_active.is_(True),
            ProjectMember.project_id == project.id,
        )
    )
    if member is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown or unassigned teammate"
        )


@router.patch("/{ticket_id}")
async def update_ticket(
    ticket_id: int,
    body: TicketUpdate,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Change status (only teammates can resolve), assignee or category."""
    ticket = await _ticket(db, project, ticket_id)
    at = svc.now_ms()
    actor = _actor(user)
    assignee_set = "assignee" in body.model_fields_set
    assignee = (body.assignee or "").strip() or None
    if assignee_set and assignee:
        await _check_assignee(db, project, assignee)
        if assignee != ticket.assignee and assignee != user.get("sub"):
            await add_notifications(
                db,
                project.id,
                [assignee],
                "ticket",
                ticket.subscriber_id,
                f"{user.get('sub')} assigned you ticket #TKT-{ticket.id}",
                ticket.subject,
            )
    if body.fields:
        try:
            ticket.fields = cf.set_values(
                ticket.fields, cf.definitions(project.custom_fields, "ticket"), body.fields
            )
        except cf.FieldError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        await db.commit()
    try:
        if assignee_set or body.category is not None:
            await svc.update_fields(
                db,
                ticket,
                actor,
                at,
                assignee=assignee,
                assignee_set=assignee_set,
                category=body.category,
            )
        if body.status is not None:
            previous = ticket.status
            await svc.set_status(db, ticket, body.status, actor, at)
            # Tell the customer in the chat (resolved + rating, or reopened).
            await notify_status(db, project, ticket, previous, at)
    except svc.TicketExists as exc:
        raise _exists(exc) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return svc.serialize(ticket)


@router.post("/{ticket_id}/notes", status_code=status.HTTP_201_CREATED)
async def add_note(
    ticket_id: int,
    body: NoteIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    ticket = await _ticket(db, project, ticket_id)
    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Note is empty")
    await svc.add_note(db, ticket, _actor(user), text, svc.now_ms())
    return {"status": "ok"}
