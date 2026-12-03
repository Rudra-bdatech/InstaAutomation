"""Project (workspace) management: create, rename, settings, Instagram disconnect."""

from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin, get_current_user, load_project
from app.core.database import get_db
from app.models.project import Project, new_widget_key, new_widget_secret
from app.models.team import ProjectMember
from app.services.tickets import clean_settings, ticket_settings

router = APIRouter(prefix="/api/projects", tags=["projects"])


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)


class ProjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    ig_token: str | None = None
    ig_user_id: str | None = None
    ig_handle: str | None = None
    ai_enabled: bool | None = None
    ai_system_prompt: str | None = None
    bot_threshold: float | None = Field(default=None, ge=0.0, le=1.0)
    handoff_message: str | None = None
    widget_origins: list[str] | None = None
    widget_settings: dict[str, Any] | None = None
    ticket_settings: dict[str, Any] | None = None


def _normalize_origin(value: str) -> str:
    """Turn 'example.com' or 'https://example.com/page' into 'https://example.com'."""
    value = value.strip()
    if not value:
        return ""
    if "://" not in value:
        value = f"https://{value}"
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=f"Invalid website: {value}"
        )
    return f"{parts.scheme}://{parts.netloc.lower()}"


def _summary(p: Project) -> dict[str, Any]:
    return {
        "id": p.id,
        "name": p.name,
        "ig_connected": p.ig_connected,
        "ig_handle": p.ig_handle or "",
    }


def _detail(p: Project) -> dict[str, Any]:
    return {
        **_summary(p),
        "ig_user_id": p.ig_user_id or "",
        "ai_enabled": p.ai_enabled,
        "ai_system_prompt": p.ai_system_prompt,
        "bot_threshold": p.bot_threshold,
        "handoff_message": p.handoff_message,
        "widget_key": p.widget_key,
        "widget_secret": p.widget_secret,
        "widget_origins": p.widget_origins,
        "widget_settings": p.widget_settings,
        "ticket_settings": ticket_settings(p),
    }


@router.get("")
async def list_projects(
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    stmt = select(Project).order_by(Project.id)
    if user.get("role") == "agent":
        stmt = stmt.join(ProjectMember, ProjectMember.project_id == Project.id).where(
            ProjectMember.user_id == user["uid"]
        )
    projects = (await db.scalars(stmt)).all()
    return [_summary(p) for p in projects]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_project(
    body: ProjectCreate,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    project = Project(name=body.name.strip())
    db.add(project)
    await db.commit()
    await db.refresh(project)
    return _detail(project)


@router.get("/{project_id}")
async def get_project_detail(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    return _detail(await load_project(db, project_id))


@router.patch("/{project_id}")
async def update_project(
    project_id: int,
    body: ProjectUpdate,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    project = await load_project(db, project_id)
    data = body.model_dump(exclude_unset=True)

    ig_fields: dict[str, str | None] = {
        key: (data.pop(key) or "").strip() or None
        for key in ("ig_token", "ig_user_id", "ig_handle")
        if key in data
    }
    if ig_fields.get("ig_user_id"):
        clash = await db.scalar(
            select(Project).where(
                Project.ig_user_id == ig_fields["ig_user_id"], Project.id != project.id
            )
        )
        if clash is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"This Instagram account is already connected to project {clash.name}",
            )
    for ig_key, ig_value in ig_fields.items():
        setattr(project, ig_key, ig_value)
    if "widget_origins" in data:
        origins = [_normalize_origin(o) for o in data.pop("widget_origins") or []]
        project.widget_origins = list(dict.fromkeys(o for o in origins if o))
    if "name" in data:
        project.name = data.pop("name").strip()
    if "ticket_settings" in data:
        try:
            project.ticket_settings = clean_settings(data.pop("ticket_settings") or {})
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    for key, value in data.items():
        setattr(project, key, value.strip() if isinstance(value, str) else value)

    await db.commit()
    return _detail(project)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> None:
    project = await load_project(db, project_id)
    if int(await db.scalar(select(func.count()).select_from(Project)) or 0) <= 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="You can't delete the last project"
        )
    await db.delete(project)
    await db.commit()


@router.post("/{project_id}/disconnect-instagram")
async def disconnect_instagram(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    project = await load_project(db, project_id)
    project.ig_token = project.ig_user_id = project.ig_page_id = project.ig_handle = None
    project.comments_watermark = 0
    await db.commit()
    return _detail(project)


@router.post("/{project_id}/widget-key")
async def regenerate_widget_key(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    project = await load_project(db, project_id)
    project.widget_key = new_widget_key()
    await db.commit()
    return _detail(project)


@router.post("/{project_id}/widget-secret")
async def regenerate_widget_secret(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> dict[str, Any]:
    project = await load_project(db, project_id)
    project.widget_secret = new_widget_secret()
    await db.commit()
    return _detail(project)
