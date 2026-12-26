"""Teams: admins make named groups of teammates; chats can then be given to a team."""

import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_inbox_project, get_project
from app.core.config import get_settings
from app.core.database import get_db
from app.models.inbox_team import InboxTeam
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser
from app.services.audit import audited
from app.services.chat_access import SCOPE_TEAMS, team_only_scopes

router = APIRouter(prefix="/api/inbox/teams", tags=["inbox-teams"])

MAX_TEAMS = 20
# Icon names are checked by shape only (the app keeps the list); colours come from a fixed set.
ICON_PATTERN = r"^[a-z0-9-]{1,30}$"
TEAM_COLORS = ("sky", "violet", "emerald", "amber", "rose", "orange", "teal", "zinc")
COLOR_PATTERN = "^(" + "|".join(TEAM_COLORS) + ")$"


class TeamIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    members: list[str] = Field(default_factory=list, max_length=100)
    icon: str | None = Field(default=None, pattern=ICON_PATTERN)
    color: str | None = Field(default=None, pattern=COLOR_PATTERN)
    # Teammates from other projects: give them access to this project, then add them.
    grant_access: list[str] = Field(default_factory=list, max_length=100)


class TeamPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=40)
    members: list[str] | None = Field(default=None, max_length=100)
    icon: str | None = Field(default=None, pattern=ICON_PATTERN)
    color: str | None = Field(default=None, pattern=COLOR_PATTERN)
    grant_access: list[str] = Field(default_factory=list, max_length=100)


def team_out(team: InboxTeam, me: str | None = None) -> dict[str, Any]:
    return {
        "id": team.id,
        "name": team.name,
        "members": list(team.members or []),
        "icon": team.icon,
        "color": team.color,
        "mine": bool(me and me in (team.members or [])),
    }


async def project_teams(db: AsyncSession, project_id: int) -> list[InboxTeam]:
    return list(
        (
            await db.scalars(
                select(InboxTeam)
                .where(InboxTeam.project_id == project_id)
                .order_by(InboxTeam.name, InboxTeam.id)
            )
        ).all()
    )


async def _with_access(db: AsyncSession, project: Project) -> set[str]:
    """Everyone who can open this project's Inbox: main admin, extra admins, members."""
    members = (
        await db.scalars(
            select(TeamUser.username)
            .join(ProjectMember, ProjectMember.user_id == TeamUser.id)
            .where(TeamUser.is_active.is_(True), ProjectMember.project_id == project.id)
        )
    ).all()
    admins = (
        await db.scalars(
            select(TeamUser.username).where(
                TeamUser.is_active.is_(True), TeamUser.is_admin.is_(True)
            )
        )
    ).all()
    return {get_settings().ADMIN_USERNAME, *members, *admins}


# Public name for other routes (Tickets' team summary).
people_with_access = _with_access


async def _grant_access(
    db: AsyncSession,
    project: Project,
    user: dict[str, Any],
    usernames: list[str],
    members: list[str] | None,
) -> None:
    """Give these teammates access to the project (only the ones being added to the team).
    Admins only: a manager runs the project but doesn't decide who gets into it."""
    wanted = {m.strip() for m in members or []}
    have = await _with_access(db, project)
    for name in dict.fromkeys(u.strip() for u in usernames):
        if not name or name not in wanted or name in have:
            continue
        if user.get("role") != "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only an admin can bring someone new into the project.",
            )
        person = await db.scalar(select(TeamUser).where(TeamUser.username == name))
        if person is None or not person.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"{name}'s account is turned off or doesn't exist",
            )
        # Brought in for this team, so they see only their teams' chats here.
        db.add(ProjectMember(user_id=person.id, project_id=project.id, scope=SCOPE_TEAMS))
    await db.flush()


async def _clean_members(db: AsyncSession, project: Project, members: list[str]) -> list[str]:
    """Usernames kept as given, minus repeats; each must be on this project."""
    wanted = list(dict.fromkeys(m.strip() for m in members if m.strip()))
    allowed = await _with_access(db, project)
    unknown = [m for m in wanted if m not in allowed]
    if unknown:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{unknown[0]} isn't a teammate on this project",
        )
    return wanted


def _clean_name(name: str) -> str:
    name = " ".join(name.split())
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Give the team a name")
    return name


async def _check_unique(db: AsyncSession, project: Project, name: str, skip: int | None) -> None:
    for t in await project_teams(db, project.id):
        if t.id != skip and t.name.lower() == name.lower():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"There's already a team called “{t.name}”",
            )


async def _team(db: AsyncSession, project: Project, team_id: int) -> InboxTeam:
    team = await db.scalar(
        select(InboxTeam).where(InboxTeam.id == team_id, InboxTeam.project_id == project.id)
    )
    if team is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Team not found")
    return team


@router.get("")
async def list_teams(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    """The project's teams (everyone on the project sees them)."""
    return [team_out(t, user.get("sub")) for t in await project_teams(db, project.id)]


@router.get("/people")
async def team_people(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    """Everyone who could be in a team, and whether they can open this project.

    Lists the main admin and every teammate account; `has_access` is false for people who
    are only on other projects (they can be given access from the team editor).
    Giving access is for admins, so a project's manager only gets the people already on it.
    """
    is_admin = user.get("role") == "admin"
    admin = get_settings().ADMIN_USERNAME
    have = await _with_access(db, project)
    users = (await db.scalars(select(TeamUser).order_by(TeamUser.display_name))).all()
    team_only = await team_only_scopes(db, project.id)
    return [
        {
            "username": admin,
            "display_name": "Admin",
            "has_access": True,
            "active": True,
            "team_chats_only": False,
        },
        *(
            {
                "username": u.username,
                "display_name": u.display_name,
                "has_access": u.username in have,
                "active": u.is_active,
                "team_chats_only": u.username in team_only,
            }
            for u in users
            if u.username != admin and (is_admin or u.username in have)
        ),
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_team(
    body: TeamIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Make a team (admins and the project's manager)."""
    if len(await project_teams(db, project.id)) >= MAX_TEAMS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=f"You can have up to {MAX_TEAMS} teams"
        )
    name = _clean_name(body.name)
    await _check_unique(db, project, name, None)
    await _grant_access(db, project, user, body.grant_access, body.members)
    team = InboxTeam(
        project_id=project.id,
        name=name,
        members=await _clean_members(db, project, body.members),
        icon=body.icon,
        color=body.color,
        created_at_ms=int(time.time() * 1000),
    )
    db.add(team)
    await db.commit()
    return team_out(team)


@router.patch("/{team_id}")
async def update_team(
    team_id: int,
    body: TeamPatch,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Rename a team or change who is in it (admins and the project's manager)."""
    team = await _team(db, project, team_id)
    if body.name is not None:
        name = _clean_name(body.name)
        await _check_unique(db, project, name, team.id)
        team.name = name
    if body.members is not None:
        await _grant_access(db, project, user, body.grant_access, body.members)
        team.members = await _clean_members(db, project, body.members)
    if "icon" in body.model_fields_set:
        team.icon = body.icon
    if "color" in body.model_fields_set:
        team.color = body.color
    await db.commit()
    return team_out(team)


@router.delete(
    "/{team_id}", status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(audited("Deleted a team"))],
)
async def delete_team(
    team_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> Response:
    """Delete a team. Its chats simply have no team any more (admins and the manager)."""
    team = await _team(db, project, team_id)
    await db.delete(team)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
