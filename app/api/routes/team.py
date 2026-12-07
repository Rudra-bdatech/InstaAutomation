"""Admin-only management of teammate (agent) accounts and project assignments."""

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin
from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import hash_password
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser

router = APIRouter(prefix="/api/team", tags=["team"])


class TeamCreate(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    display_name: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=6, max_length=128)
    avatar_url: str | None = Field(default=None, max_length=1024)
    project_ids: list[int] = Field(default_factory=list)
    is_admin: bool = False


class TeamUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=128)
    password: str | None = Field(default=None, min_length=6, max_length=128)
    avatar_url: str | None = Field(default=None, max_length=1024)
    is_active: bool | None = None
    project_ids: list[int] | None = None
    is_admin: bool | None = None


async def _valid_project_ids(db: AsyncSession, ids: list[int]) -> list[int]:
    unique = list(dict.fromkeys(ids))
    if not unique:
        return []
    found = set((await db.scalars(select(Project.id).where(Project.id.in_(unique)))).all())
    return [pid for pid in unique if pid in found]


async def _member_out(db: AsyncSession, user: TeamUser) -> dict[str, Any]:
    pids = list(
        (
            await db.scalars(
                select(ProjectMember.project_id)
                .where(ProjectMember.user_id == user.id)
                .order_by(ProjectMember.project_id)
            )
        ).all()
    )
    return {
        "id": user.id,
        "username": user.username,
        "display_name": user.display_name,
        "avatar_url": user.avatar_url,
        "is_active": user.is_active,
        "is_admin": user.is_admin,
        "project_ids": pids,
    }


@router.get("")
async def list_team(
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_current_admin),
) -> list[dict[str, Any]]:
    users = (await db.scalars(select(TeamUser).order_by(TeamUser.id))).all()
    members = (await db.scalars(select(ProjectMember).order_by(ProjectMember.project_id))).all()
    by_user: dict[int, list[int]] = {}
    for m in members:
        by_user.setdefault(m.user_id, []).append(m.project_id)
    return [
        {
            "id": u.id,
            "username": u.username,
            "display_name": u.display_name,
            "avatar_url": u.avatar_url,
            "is_active": u.is_active,
            "is_admin": u.is_admin,
            "project_ids": by_user.get(u.id, []),
        }
        for u in users
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_teammate(
    body: TeamCreate,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    uname = body.username.strip()
    if uname == get_settings().ADMIN_USERNAME:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="That username is reserved for the admin account.",
        )
    existing = await db.scalar(select(TeamUser).where(TeamUser.username == uname))
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Teammate '{uname}' already exists.",
        )
    user = TeamUser(
        username=uname,
        display_name=body.display_name.strip(),
        avatar_url=(body.avatar_url.strip() or None) if body.avatar_url else None,
        password_hash=hash_password(body.password),
        is_active=True,
        is_admin=body.is_admin,
    )
    db.add(user)
    await db.flush()
    for pid in await _valid_project_ids(db, body.project_ids):
        db.add(ProjectMember(user_id=user.id, project_id=pid))
    await db.commit()
    await db.refresh(user)
    return await _member_out(db, user)


@router.patch("/{user_id}")
async def update_teammate(
    user_id: int,
    body: TeamUpdate,
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    user = await db.scalar(select(TeamUser).where(TeamUser.id == user_id))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teammate not found")
    if admin.get("uid") == user.id and (body.is_admin is False or body.is_active is False):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You can't remove your own admin access. Ask another admin.",
        )
    if body.is_admin is not None:
        user.is_admin = body.is_admin
    if body.display_name is not None:
        user.display_name = body.display_name.strip()
    if body.avatar_url is not None:
        user.avatar_url = body.avatar_url.strip() or None
    if body.password is not None:
        user.password_hash = hash_password(body.password)
    if body.is_active is not None:
        user.is_active = body.is_active
    if body.project_ids is not None:
        await db.execute(delete(ProjectMember).where(ProjectMember.user_id == user.id))
        for pid in await _valid_project_ids(db, body.project_ids):
            db.add(ProjectMember(user_id=user.id, project_id=pid))
    await db.commit()
    await db.refresh(user)
    return await _member_out(db, user)


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_teammate(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> Response:
    user = await db.scalar(select(TeamUser).where(TeamUser.id == user_id))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teammate not found")
    if admin.get("uid") == user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You can't delete your own account. Ask another admin.",
        )
    await db.delete(user)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
