"""Tickets API for the team: list, view, create from a chat, change status, assign, notes.

Phase C adds reports, similar / trending tickets, the card's extra info and suggested replies.
"""

from typing import Any

from arq.jobs import Job
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, desc, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_inbox_project, get_project
from app.api.routes.inbox_teams import people_with_access, project_teams
from app.core.config import get_settings
from app.core.database import get_db
from app.core.redis import publish_inbox_event
from app.models.handover import HandedOver
from app.models.inbox_read import TicketLink
from app.models.lead import Lead
from app.models.notification import Notification
from app.models.project import Project
from app.models.setting import AppSetting
from app.models.team import ProjectMember, TeamUser
from app.models.ticket import Ticket, TicketEvent
from app.services import custom_fields as cf
from app.services import ticket_ai
from app.services import tickets as svc
from app.services.bot.ticket_flow import notify_status, tell_customers
from app.services.chat_access import lead_visible, pinned_scope
from app.services.chatbot_rules import apply_chatbot_rules
from app.services.notifications import add_notifications, contact_name, project_usernames

router = APIRouter(prefix="/api/tickets", tags=["tickets"])


class TicketCreate(BaseModel):
    subscriber_id: str = Field(min_length=1, max_length=128)
    subject: str = Field(min_length=1, max_length=300)
    category: str = "other"


class TicketUpdate(BaseModel):
    status: str | None = None
    assignee: str | None = None
    team_id: int | None = None
    category: str | None = None
    # Custom field values to set, by field id (None or "" clears one).
    fields: dict[str, str | int | float | bool | None] | None = Field(default=None, max_length=20)


class BulkTicketUpdate(BaseModel):
    """The same change for several tickets. Only the fields that are sent are changed."""

    ids: list[int] = Field(min_length=1, max_length=200)
    status: str | None = None
    assignee: str | None = Field(default=None, max_length=64)
    team_id: int | None = None
    category: str | None = None


class DeleteTickets(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)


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
    if scope is None or ticket.assignee == scope.username or ticket.team_id in scope.team_ids:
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


def _base_query(
    project: Project,
    status_filter: str | None,
    overdue: bool,
    category: str | None,
    q: str | None,
) -> Any:
    """Tickets this person may see, with the filters shared by the list and its counts."""
    if category is not None and category not in svc.CATEGORIES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown category")
    stmt = select(Ticket, Lead).outerjoin(
        Lead,
        (Lead.project_id == Ticket.project_id) & (Lead.subscriber_id == Ticket.subscriber_id),
    )
    stmt = stmt.where(Ticket.project_id == project.id)
    scope = pinned_scope(project)
    if scope is not None:
        stmt = stmt.where(
            or_(
                scope.clause(),
                Ticket.assignee == scope.username,
                Ticket.team_id.in_(sorted(scope.team_ids)),
            )
        )
    if status_filter == "active":
        stmt = stmt.where(Ticket.status.in_(svc.ACTIVE))
    elif status_filter in svc.STATUSES:
        stmt = stmt.where(Ticket.status == status_filter)
    if overdue:
        stmt = stmt.where(
            Ticket.status.in_(svc.ACTIVE),
            Ticket.first_response_at_ms.is_(None),
            Ticket.due_at_ms < svc.now_ms(),
        )
    if category is not None:
        stmt = stmt.where(Ticket.category == category)
    if q and q.strip():
        term = q.strip().upper().removeprefix("#").removeprefix("TKT-")
        like = f"%{q.strip()}%"
        conditions: list[Any] = [Ticket.subject.ilike(like), Lead.first_name.ilike(like)]
        conditions += [Lead.username.ilike(like), Ticket.contact_email.ilike(like)]
        if term.isdigit():
            conditions.append(Ticket.id == int(term))
        stmt = stmt.where(or_(*conditions))
    return stmt


async def _in_folder(
    stmt: Any,
    db: AsyncSession,
    project: Project,
    user: dict[str, Any],
    *,
    mine: bool,
    unassigned: bool,
    assignee: str | None,
    team: str | None,
) -> Any:
    """Only the tickets of one side-list entry: a person, nobody, or a team."""
    if mine:
        stmt = stmt.where(Ticket.assignee == user.get("sub"))
    if unassigned:
        stmt = stmt.where(Ticket.assignee.is_(None))
    if assignee:
        stmt = stmt.where(Ticket.assignee == assignee)
    if team is not None:
        teams = await project_teams(db, project.id)
        if team == "none":
            stmt = stmt.where(
                or_(Ticket.team_id.is_(None), Ticket.team_id.not_in([t.id for t in teams]))
            )
        else:
            ids = (
                [t.id for t in teams if user.get("sub") in (t.members or [])]
                if team == "mine"
                else [int(team)]
            )
            stmt = stmt.where(Ticket.team_id.in_(ids))
    return stmt


@router.get("")
async def list_tickets(
    status_filter: str | None = Query(None, alias="status"),
    mine: bool = False,
    unassigned: bool = False,
    assignee: str | None = Query(None, max_length=64),
    overdue: bool = False,
    category: str | None = Query(None, max_length=32),
    q: str | None = Query(None, max_length=100),
    subscriber_id: str | None = None,
    team: str | None = Query(None, pattern=r"^(none|mine|\d{1,9})$"),
    before: int | None = Query(None, ge=1, le=2**31 - 1),
    limit: int = Query(200, ge=1, le=2000),
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    """Newest first. `before` (a ticket id) gives the ones older than that."""
    stmt = _base_query(project, status_filter, overdue, category, q)
    stmt = await _in_folder(
        stmt, db, project, user, mine=mine, unassigned=unassigned, assignee=assignee, team=team
    )
    if subscriber_id:
        stmt = stmt.where(Ticket.subscriber_id == subscriber_id)
    if before is not None:
        stmt = stmt.where(Ticket.id < before)
    rows = (await db.execute(stmt.order_by(desc(Ticket.id)).limit(limit))).all()
    return [{**svc.serialize(t), "contact": _contact(lead)} for t, lead in rows]


@router.get("/counts")
async def ticket_counts(
    status_filter: str | None = Query(None, alias="status"),
    mine: bool = False,
    unassigned: bool = False,
    assignee: str | None = Query(None, max_length=64),
    overdue: bool = False,
    category: str | None = Query(None, max_length=32),
    q: str | None = Query(None, max_length=100),
    team: str | None = Query(None, pattern=r"^(none|mine|\d{1,9})$"),
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """How many tickets each side-list entry would show.

    People and teams are counted within the picked status; each status and "overdue" within the
    picked person or team.
    """
    base = _base_query(project, status_filter, overdue, category, q)
    # The database counts per (assignee, team) pair, so this stays quick with many tickets.
    rows = (
        await db.execute(
            base.with_only_columns(Ticket.assignee, Ticket.team_id, func.count()).group_by(
                Ticket.assignee, Ticket.team_id
            )
        )
    ).all()

    async def in_folder(stmt: Any) -> Any:
        return await _in_folder(
            stmt, db, project, user, mine=mine, unassigned=unassigned, assignee=assignee, team=team
        )

    by_status = await in_folder(_base_query(project, None, overdue, category, q))
    statuses = {
        s: n
        for s, n in (
            await db.execute(
                by_status.with_only_columns(Ticket.status, func.count()).group_by(Ticket.status)
            )
        ).all()
    }
    late = await in_folder(_base_query(project, status_filter, True, category, q))
    team_ids = {t.id for t in await project_teams(db, project.id)}
    me = user.get("sub")
    teams: dict[str, int] = {}
    none = 0
    for _assignee, team_id, n in rows:
        if team_id in team_ids:
            teams[str(team_id)] = teams.get(str(team_id), 0) + n
        else:
            none += n
    return {
        "all": sum(n for _, _, n in rows),
        "mine": sum(n for a, _, n in rows if a == me),
        "unassigned": sum(n for a, _, n in rows if a is None),
        "teams": teams,
        "none": none,
        "statuses": statuses,
        "overdue": await db.scalar(late.with_only_columns(func.count())) or 0,
    }


@router.get("/teams/{team_id}/summary")
async def team_summary(
    team_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, Any]:
    """Who is in a team, and how many of its active tickets each of them has."""
    team = next((t for t in await project_teams(db, project.id) if t.id == team_id), None)
    if team is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Team not found")
    base = _base_query(project, "active", False, None, None).where(Ticket.team_id == team.id)
    assignees = (await db.execute(base.with_only_columns(Ticket.assignee))).scalars().all()
    load: dict[str | None, int] = {}
    for a in assignees:
        load[a] = load.get(a, 0) + 1
    members = list(team.members or [])
    users = {
        u.username: u
        for u in (
            await db.scalars(select(TeamUser).where(TeamUser.username.in_(members)))
        ).all()
    }
    have = await people_with_access(db, project)
    admin = get_settings().ADMIN_USERNAME
    # The main admin has no account row: their picture is kept in settings.
    admin_photo = (
        await db.scalar(select(AppSetting.value).where(AppSetting.key == f"user_avatar:{admin}"))
        if admin in members
        else None
    )
    people = []
    for name in members:
        user = users.get(name)
        photo = admin_photo if name == admin else (user.avatar_url if user else None)
        people.append(
            {
                "username": name,
                "display_name": "Admin" if name == admin else (user.display_name if user else name),
                "has_access": name in have,
                "active": name == admin or bool(user and user.is_active),
                "avatar_url": photo or None,
                "open": load.get(name, 0),
            }
        )
    return {
        "id": team.id,
        "name": team.name,
        "icon": team.icon,
        "color": team.color,
        "members": people,
        "open": len(assignees),
        "unassigned": load.get(None, 0),
    }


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
        "linked_chats": await _linked_chats(db, project, ticket),
    }


async def _linked_chats(db: AsyncSession, project: Project, ticket: Ticket) -> list[dict[str, Any]]:
    """Other chats linked to this ticket (e.g. more customers with the same problem)."""
    rows = (
        await db.execute(
            select(Lead, TicketLink.created_at_ms)
            .join(
                TicketLink,
                (TicketLink.project_id == Lead.project_id)
                & (TicketLink.subscriber_id == Lead.subscriber_id),
            )
            .where(TicketLink.project_id == project.id, TicketLink.ticket_id == ticket.id)
            .order_by(TicketLink.created_at_ms)
        )
    ).all()
    return [
        {"subscriber_id": ld.subscriber_id, "name": contact_name(ld), "linked_at_ms": at}
        for ld, at in rows
        if lead_visible(project, ld)
    ]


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
        "linked_chats": await _linked_chats(db, project, ticket),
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


@router.post("/bulk")
async def update_tickets(
    body: BulkTicketUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Change several tickets at once. One that can't be changed is skipped, not an error."""
    sent = body.model_fields_set
    if body.status is not None and body.status not in svc.STATUSES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown status")
    if body.category is not None and body.category not in svc.CATEGORIES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown category")
    team = None
    if body.team_id is not None:
        team = next((t for t in await project_teams(db, project.id) if t.id == body.team_id), None)
        if team is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="That team no longer exists"
            )
    assignee = (body.assignee or "").strip() or None
    if assignee:
        await _check_assignee(db, project, assignee)

    rows = await db.scalars(
        _base_query(project, None, False, None, None)
        .where(Ticket.id.in_(set(body.ids)))
        .order_by(Ticket.id)
    )
    me = str(user.get("sub"))
    actor = _actor(user)
    updated = 0
    skipped: list[dict[str, Any]] = []
    assigned: list[Ticket] = []
    teamed: list[Ticket] = []
    status_changes: list[tuple[int, str]] = []
    for ticket in list(rows.all()):
        at = svc.now_ms()
        previous = ticket.status
        new_person = "assignee" in sent and assignee != ticket.assignee
        new_team = "team_id" in sent and body.team_id != ticket.team_id
        new_category = body.category is not None and body.category != ticket.category
        if body.status is not None and body.status != previous:
            try:
                await svc.set_status(db, ticket, body.status, actor, at)
            except svc.TicketExists as exc:
                skipped.append(
                    {
                        "id": ticket.id,
                        "number": svc.display_id(ticket),
                        "open_number": svc.display_id(exc.ticket),
                    }
                )
                continue
            status_changes.append((ticket.id, previous))
        elif not (new_person or new_team or new_category):
            continue
        if new_person or new_team or new_category:
            await svc.update_fields(
                db,
                ticket,
                actor,
                at,
                assignee=assignee,
                assignee_set=new_person,
                category=body.category,
                team_id=body.team_id,
                team_set=new_team,
            )
        updated += 1
        if new_person:
            assigned.append(ticket)
        if new_team:
            teamed.append(ticket)

    # One bell for the lot, not one per ticket.
    allowed = set(await project_usernames(db, project.id))
    if assigned and assignee and assignee != me and assignee in allowed:
        db.add(_many_bell(
            project.id, assignee, "handover_tickets", "", assigned, f"{me} assigned you",
        ))
    if teamed and team is not None:
        for member in team.members or []:
            if member != me and member in allowed:
                db.add(_many_bell(
                    project.id, member, "team_tickets", f"team:{team.id}", teamed,
                    f"{me} sent {team.name}",
                ))
    await db.commit()

    if status_changes and body.status is not None:
        # The customers hear about it one by one in the background: WhatsApp and email
        # take seconds each.
        pool = getattr(request.app.state, "arq", None)
        if pool is not None:
            await pool.enqueue_job(
                "tell_ticket_customers_job", project.id, status_changes, body.status, svc.now_ms()
            )
        else:
            await tell_customers(db, project, status_changes, body.status, svc.now_ms())
    return {"updated": updated, "skipped": skipped}



@router.post("/delete")
async def delete_tickets(
    body: DeleteTickets,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, int]:
    """Permanently delete tickets with their notes and history. Admins only: it can't be undone.
    The customers and their chats stay, and nobody is told."""
    found = (
        await db.execute(
            select(Ticket.id, Ticket.subscriber_id).where(
                Ticket.project_id == project.id, Ticket.id.in_(set(body.ids))
            )
        )
    ).all()
    ids = [ticket_id for ticket_id, _ in found]
    if ids:
        await db.execute(
            delete(HandedOver).where(
                HandedOver.project_id == project.id, HandedOver.ticket_id.in_(ids)
            )
        )
        await db.execute(
            update(Ticket)
            .where(Ticket.project_id == project.id, Ticket.previous_ticket_id.in_(ids))
            .values(previous_ticket_id=None)
        )
        # Its timeline and links to other chats go with it (ON DELETE CASCADE).
        await db.execute(delete(Ticket).where(Ticket.project_id == project.id, Ticket.id.in_(ids)))
        await db.commit()
        for subscriber_id in {sub for _, sub in found}:
            await publish_inbox_event(project.id, subscriber_id, "ticket.deleted", {})
    return {"deleted": len(ids)}


def _many_bell(
    project_id: int, username: str, kind: str, opens: str, tickets: list[Ticket], start: str
) -> Notification:
    count = len(tickets)
    return Notification(
        username=username,
        project_id=project_id,
        kind=kind,
        subscriber_id=opens,
        title=f"{start} {count} ticket{'' if count == 1 else 's'}"[:200],
        body=", ".join(t.subject for t in tickets[:5])[:300],
        created_at_ms=svc.now_ms(),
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
    team_set = "team_id" in body.model_fields_set
    if team_set and body.team_id is not None and body.team_id not in {
        t.id for t in await project_teams(db, project.id)
    }:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="That team no longer exists"
        )
    team_changed = team_set and body.team_id is not None and body.team_id != ticket.team_id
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
        if assignee_set or team_set or body.category is not None:
            await svc.update_fields(
                db,
                ticket,
                actor,
                at,
                assignee=assignee,
                assignee_set=assignee_set,
                category=body.category,
                team_id=body.team_id,
                team_set=team_set,
            )
        if team_changed and body.team_id is not None:
            await svc.notify_ticket_team(
                db,
                ticket,
                body.team_id,
                str(user.get("sub")).replace("{", "{{").replace("}", "}}")
                + " sent ticket {number} to {team}",
                skip=str(user.get("sub")),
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
