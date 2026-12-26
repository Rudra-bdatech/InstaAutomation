"""FastAPI dependencies for authentication, database access, and the selected project."""

import hmac
from typing import Any

from fastapi import Cookie, Depends, Header, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.redis import session_ended
from app.core.security import password_fingerprint, verify_session_token
from app.models.project import Project
from app.models.setting import AppSetting
from app.models.team import ProjectMember, TeamUser
from app.services.chat_access import SCOPE_MANAGER, pin_scope, scope_for

SESSION_COOKIE_NAME = "instaflow_session"


async def get_current_user(
    instaflow_session: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Require a valid signed session cookie (admin or active teammate)."""
    if not instaflow_session:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )
    payload = verify_session_token(instaflow_session)
    if payload is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session",
        )
    if await session_ended(instaflow_session):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Signed out")
    uid = payload.get("uid")
    # Teammates and extra admins have an account row: disabling it (or removing admin rights)
    # takes effect on their very next request. Only the main admin has no row.
    if payload.get("role") == "agent" or uid is not None:
        user = (
            await db.scalar(
                select(TeamUser).where(TeamUser.id == uid, TeamUser.is_active.is_(True))
            )
            if isinstance(uid, int)
            else None
        )
        if user is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Account disabled or not found",
            )
        if not _same_password(payload, user.password_hash):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Password changed, please sign in again",
            )
        if payload.get("role") == "admin" and not user.is_admin:
            payload = {**payload, "role": "agent"}
        elif payload.get("role") == "agent" and user.is_admin:
            payload = {**payload, "role": "admin"}
    else:
        # The main admin: their password hash lives in the settings table.
        row = await db.scalar(select(AppSetting).where(AppSetting.key == ADMIN_HASH_KEY))
        if row is not None and row.value and not _same_password(payload, row.value):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Password changed, please sign in again",
            )
    return payload


ADMIN_HASH_KEY = "admin_password_hash"


def _same_password(payload: dict[str, Any], password_hash: str) -> bool:
    fp = payload.get("fp")
    return isinstance(fp, str) and hmac.compare_digest(fp, password_fingerprint(password_hash))


async def get_current_admin(
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Require an admin session (blocks teammate/agent accounts)."""
    if user.get("role") != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required",
        )
    return user


async def get_main_admin(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    """Require the first account itself: teammates who were made admins don't count."""
    if user.get("role") != "admin" or user.get("uid") is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Only for the main admin account."
        )
    return user


async def is_manager(db: AsyncSession, user: dict[str, Any], project_id: int) -> bool:
    """May this person run the whole project? Admins: any project. Teammates: only the ones
    they are the manager of."""
    if user.get("role") == "admin":
        return True
    uid = user.get("uid")
    if not isinstance(uid, int):
        return False
    scope = await db.scalar(
        select(ProjectMember.scope).where(
            ProjectMember.user_id == uid, ProjectMember.project_id == project_id
        )
    )
    return scope == SCOPE_MANAGER


async def require_manager(db: AsyncSession, user: dict[str, Any], project_id: int) -> None:
    if not await is_manager(db, user, project_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only an admin or this project's manager can do this.",
        )


async def get_project_manager(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """For routes with the project's number in their address: an admin, or its manager."""
    await require_manager(db, user, project_id)
    return user


_MANAGES = "_viewer_manages"


def viewer_manages(project: Project) -> bool:
    """Is the signed-in person an admin or this project's manager? Known once `get_project` or
    `get_inbox_project` has loaded the project."""
    return getattr(project, _MANAGES, False) is True


async def load_project(db: AsyncSession, project_id: int | str | None) -> Project:
    """Return the project with this ID, or raise 400/404."""
    if project_id is None or not str(project_id).isdigit():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Select a project first (X-Project-Id header)",
        )
    project = await db.scalar(select(Project).where(Project.id == int(project_id)))
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    # Sees every chat unless get_inbox_project narrows it for a team-only teammate.
    pin_scope(project, None)
    return project


async def get_project(
    x_project_id: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> Project:
    """The project selected in the UI (sent as the X-Project-Id header), for its admin pages:
    open to admins and to that project's manager."""
    if user.get("role") != "admin":
        chosen = int(x_project_id) if x_project_id and x_project_id.isdigit() else 0
        await require_manager(db, user, chosen)
    project = await load_project(db, x_project_id)
    setattr(project, _MANAGES, True)
    return project


async def get_inbox_project(
    x_project_id: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> Project:
    """Project for Inbox routes: admins see any project; agents see only assigned projects."""
    project = await load_project(db, x_project_id)
    setattr(project, _MANAGES, await is_manager(db, user, project.id))
    if user.get("role") == "agent":
        assigned = await db.scalar(
            select(ProjectMember.project_id).where(
                ProjectMember.user_id == user["uid"],
                ProjectMember.project_id == project.id,
            )
        )
        if assigned is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You are not assigned to this project",
            )
        pin_scope(project, await scope_for(db, project.id, str(user["sub"])))
    return project
