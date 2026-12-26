"""Which chats a teammate may see in a project.

Most teammates see every chat of the projects they're on. A teammate whose project access
is set to "only their teams' chats" sees just the chats given to one of their teams, plus
chats assigned to them personally. A project's manager sees every chat and runs the whole
project (see `get_project` in app/api/deps.py), but no other one. Admins always see everything.

Routes get the signed-in person's scope through `get_inbox_project`, which pins it to the
request's Project object; `lead_visible` / `visible_clause` then read it from there.
"""

from dataclasses import dataclass
from typing import Any

from sqlalchemy import ColumnElement, false, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.inbox_team import InboxTeam
from app.models.lead import Lead
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser
from app.models.ticket import Ticket

SCOPE_ALL = "all"
SCOPE_TEAMS = "teams"
SCOPE_MANAGER = "manager"
SCOPES = (SCOPE_ALL, SCOPE_TEAMS, SCOPE_MANAGER)

_ATTR = "_chat_scope"


@dataclass(frozen=True)
class ChatScope:
    """A team-only teammate: their username and the ids of the teams they're in."""

    username: str
    team_ids: frozenset[int]

    def allows(self, lead: Lead | None) -> bool:
        if lead is None:
            return False
        meta = lead.metadata_json or {}
        return meta.get("assigned_to") == self.username or meta.get("team_id") in self.team_ids

    def clause(self) -> ColumnElement[bool]:
        """The same rule as `allows`, for a SQL query on Lead."""
        parts: list[ColumnElement[bool]] = [
            Lead.metadata_json["assigned_to"].as_string() == self.username
        ]
        if self.team_ids:
            parts.append(Lead.metadata_json["team_id"].as_integer().in_(sorted(self.team_ids)))
        return or_(*parts) if parts else false()


async def _team_ids(db: AsyncSession, project_id: int, username: str) -> frozenset[int]:
    teams = (await db.scalars(select(InboxTeam).where(InboxTeam.project_id == project_id))).all()
    return frozenset(t.id for t in teams if username in (t.members or []))


async def scope_for(db: AsyncSession, project_id: int, username: str) -> ChatScope | None:
    """The teammate's scope on this project, or None when they see every chat."""
    row = await db.scalar(
        select(ProjectMember.scope)
        .join(TeamUser, TeamUser.id == ProjectMember.user_id)
        .where(
            TeamUser.username == username,
            TeamUser.is_admin.is_(False),
            ProjectMember.project_id == project_id,
        )
    )
    if row != SCOPE_TEAMS:
        return None
    return ChatScope(username, await _team_ids(db, project_id, username))


async def team_only_scopes(db: AsyncSession, project_id: int) -> dict[str, ChatScope]:
    """Every team-only teammate on the project, by username (for bells and pushes)."""
    names = (
        await db.scalars(
            select(TeamUser.username)
            .join(ProjectMember, ProjectMember.user_id == TeamUser.id)
            .where(
                ProjectMember.project_id == project_id,
                ProjectMember.scope == SCOPE_TEAMS,
                TeamUser.is_admin.is_(False),
            )
        )
    ).all()
    if not names:
        return {}
    teams = (await db.scalars(select(InboxTeam).where(InboxTeam.project_id == project_id))).all()
    return {
        n: ChatScope(n, frozenset(t.id for t in teams if n in (t.members or []))) for n in names
    }


async def who_can_see(
    db: AsyncSession, project_id: int, lead: Lead | None, usernames: list[str]
) -> list[str]:
    """The usernames minus team-only teammates who can't see this chat."""
    scopes = await team_only_scopes(db, project_id)
    return [u for u in usernames if u not in scopes or scopes[u].allows(lead)]


def pin_scope(project: Project, scope: ChatScope | None) -> None:
    """Remember the signed-in person's scope on this request's Project object."""
    object.__setattr__(project, _ATTR, scope)


def pinned_scope(project: Project) -> ChatScope | None:
    scope: Any = getattr(project, _ATTR, None)
    return scope if isinstance(scope, ChatScope) else None


def lead_visible(project: Project, lead: Lead | None) -> bool:
    scope = pinned_scope(project)
    return lead is not None and (scope is None or scope.allows(lead))


def visible_clause(project: Project) -> list[ColumnElement[bool]]:
    """Extra WHERE conditions for a Lead query (none for people who see every chat)."""
    scope = pinned_scope(project)
    return [] if scope is None else [scope.clause()]


async def ticket_visible(db: AsyncSession, project: Project, ticket: Ticket) -> bool:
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
