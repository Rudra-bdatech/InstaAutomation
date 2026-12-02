"""FastAPI dependencies for authentication, database access, and the selected project."""

from fastapi import Cookie, Depends, Header, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import verify_session_token
from app.models.project import Project

SESSION_COOKIE_NAME = "instaflow_session"


async def get_current_admin(
    instaflow_session: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
) -> dict[str, str]:
    """Require a valid signed admin session cookie."""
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
    return payload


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
    return project


async def get_project(
    x_project_id: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> Project:
    """The project the admin has selected in the UI (sent as the X-Project-Id header)."""
    return await load_project(db, x_project_id)
