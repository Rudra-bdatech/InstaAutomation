"""Hand over someone's open chats and tickets, take them back, undo.

Agents can only move their own work; admins can move anyone's.
"""

import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin, get_current_user, get_inbox_project, viewer_manages
from app.api.routes.inbox_teams import people_with_access, project_teams
from app.core.database import get_db
from app.models.project import Project
from app.services import handover as svc

router = APIRouter(prefix="/api/inbox/handover", tags=["handover"])


class HandOverIn(BaseModel):
    owner: str = Field(min_length=1, max_length=64)
    chats: bool = True
    tickets: bool = True
    # One of these; neither means nobody (Unassigned).
    to_user: str | None = Field(default=None, min_length=1, max_length=64)
    to_team: int | None = None


class OwnerIn(BaseModel):
    owner: str = Field(min_length=1, max_length=64)


def _bad(detail: str, code: int = status.HTTP_400_BAD_REQUEST) -> HTTPException:
    return HTTPException(status_code=code, detail=detail)


def _check_theirs(project: Project, user: dict[str, Any], owner: str) -> str:
    """Your own work, or anyone's for an admin or the project's manager. Returns who is asking."""
    me = str(user.get("sub") or "")
    if owner != me and not viewer_manages(project):
        raise _bad("You can only move your own chats and tickets.", status.HTTP_403_FORBIDDEN)
    return me


def _now_ms() -> int:
    return int(time.time() * 1000)


@router.get("")
async def overview(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Open work per person, and handed-over work that can be taken back."""
    work = await svc.open_work(db, project.id)
    have = await people_with_access(db, project)
    lent = {k: v for k, v in (await svc.lent_out(db, project.id)).items() if k in have}
    if not viewer_manages(project):
        me = str(user.get("sub") or "")
        work = {k: v for k, v in work.items() if k == me}
        lent = {k: v for k, v in lent.items() if k == me}
    return {"work": work, "lent": lent}


@router.get("/everywhere")
async def everywhere(
    username: str,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_current_admin),
) -> list[dict[str, Any]]:
    """Someone's open work in every project, before their account is removed."""
    out = []
    projects = (await db.execute(select(Project.id, Project.name).order_by(Project.name))).all()
    for pid, name in projects:
        mine = (await svc.open_work(db, pid)).get(username)
        if mine:
            out.append({"project_id": pid, "project_name": name, **mine})
    return out


@router.post("")
async def hand_over(
    body: HandOverIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    actor = _check_theirs(project, user, body.owner)
    if not (body.chats or body.tickets):
        raise _bad("Pick chats, tickets or both.")
    if body.to_user is not None and body.to_team is not None:
        raise _bad("Pick one person or one team.")
    if body.to_user == body.owner:
        raise _bad("They already have this work. Pick someone else.")
    if body.to_user is not None and body.to_user not in await people_with_access(db, project):
        raise _bad("That person can’t open this project any more. Pick someone else.")
    team = None
    if body.to_team is not None:
        team = next(
            (t for t in await project_teams(db, project.id) if t.id == body.to_team), None
        )
        if team is None:
            raise _bad("That team no longer exists.")
    moved = await svc.hand_over(
        db, project.id, owner=body.owner, actor=actor, chats=body.chats, tickets=body.tickets,
        to_user=body.to_user, to_team=team, at_ms=_now_ms(),
    )
    return {**moved.counts(), "undo_id": moved.undo_id}


@router.post("/take-back")
async def take_back(
    body: OwnerIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, int]:
    actor = _check_theirs(project, user, body.owner)
    if body.owner not in await people_with_access(db, project):
        raise _bad("That person can’t open this project any more.")
    moved = await svc.take_back(
        db, project.id, owner=body.owner, actor=actor, at_ms=_now_ms()
    )
    return moved.counts()


@router.post("/leave")
async def leave_there(
    body: OwnerIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    """Stop offering to take it back; the work stays where it is."""
    _check_theirs(project, user, body.owner)
    await svc.leave_there(db, project.id, body.owner)
    return {"status": "ok"}


@router.post("/{undo_id}/undo")
async def undo(
    undo_id: str,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, int]:
    moved = await svc.undo(
        db, project.id, undo_id, actor=str(user.get("sub") or ""), at_ms=_now_ms()
    )
    if moved is None:
        raise _bad("It’s too late to undo this.", status.HTTP_409_CONFLICT)
    return moved.counts()
