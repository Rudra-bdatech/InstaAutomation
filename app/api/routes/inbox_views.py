"""Inbox views: saved sets of Inbox filters shown in the Inbox sidebar.

A view is personal (only its creator sees it) or shared with everyone on the project. The
filtering itself happens in the Inbox screen, over the same chats it already loads; the
server only stores and checks the conditions.
"""

import time
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_inbox_project, viewer_manages
from app.core.database import get_db
from app.models.inbox_view import InboxView
from app.models.project import Project

router = APIRouter(prefix="/api/inbox/views", tags=["inbox-views"])

MAX_VIEWS_PER_PERSON = 30

Channel = Literal["web", "instagram", "email", "whatsapp", "telegram"]


class ViewFilters(BaseModel):
    status: Literal["open", "snoozed", "closed", "any"] = "open"
    channels: list[Channel] = Field(default_factory=list, max_length=4)  # empty: all
    tags: list[str] = Field(default_factory=list, max_length=20)  # any of these
    # "" anyone, "__me__" whoever opens the view, "__none__" unassigned, else a username
    assignee: str = Field(default="", max_length=64)
    waiting: Literal["any", "waiting", "overdue"] = "any"
    needs_human: bool = False  # only chats the bot handed to the team
    # Custom chat fields, by field id: "__set__" filled in, "__empty__" not filled in, or the
    # exact answer ("yes"/"no" for yes-no fields, a choice for dropdowns).
    fields: dict[str, str] = Field(default_factory=dict, max_length=20)
    # "" any team, "__mine__" teams the viewer is in, "__none__" no team, else a team id
    team: str = Field(default="", pattern=r"^(|__mine__|__none__|\d{1,9})$")

    @field_validator("fields")
    @classmethod
    def _clean_fields(cls, fields: dict[str, str]) -> dict[str, str]:
        return {k[:24]: v.strip()[:60] for k, v in fields.items() if k and v.strip()}

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, tags: list[str]) -> list[str]:
        out: list[str] = []
        for t in tags:
            t = t.strip()[:128]
            if t and t not in out:
                out.append(t)
        return out

    @field_validator("channels")
    @classmethod
    def _unique_channels(cls, channels: list[Channel]) -> list[Channel]:
        return list(dict.fromkeys(channels))


class ViewIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    shared: bool = False
    filters: ViewFilters = Field(default_factory=ViewFilters)


class ViewPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    shared: bool | None = None
    filters: ViewFilters | None = None


def _out(view: InboxView, project: Project, user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": view.id,
        "name": view.name,
        "shared": view.shared,
        "owner": view.owner,
        "mine": view.owner == user["sub"],
        "can_edit": _can_edit(view, project, user),
        "filters": ViewFilters.model_validate(view.filters or {}).model_dump(),
    }


def _can_edit(view: InboxView, project: Project, user: dict[str, Any]) -> bool:
    """The creator can always change a view; admins and managers can also change shared ones."""
    return view.owner == user["sub"] or (view.shared and viewer_manages(project))


async def _visible(
    db: AsyncSession, project: Project, user: dict[str, Any], view_id: int
) -> InboxView:
    view = await db.scalar(
        select(InboxView).where(
            InboxView.id == view_id,
            InboxView.project_id == project.id,
            or_(InboxView.owner == user["sub"], InboxView.shared.is_(True)),
        )
    )
    if view is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="View not found")
    return view


@router.get("")
async def list_views(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    """Your own views, then the team's shared ones, oldest first."""
    views = (
        await db.scalars(
            select(InboxView)
            .where(
                InboxView.project_id == project.id,
                or_(InboxView.owner == user["sub"], InboxView.shared.is_(True)),
            )
            .order_by(InboxView.id)
        )
    ).all()
    out = [_out(v, project, user) for v in views]
    return [v for v in out if v["mine"]] + [v for v in out if not v["mine"]]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_view(
    body: ViewIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    mine = (
        await db.scalars(
            select(InboxView.id).where(
                InboxView.project_id == project.id, InboxView.owner == user["sub"]
            )
        )
    ).all()
    if len(mine) >= MAX_VIEWS_PER_PERSON:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"You can have up to {MAX_VIEWS_PER_PERSON} views. Delete one first.",
        )
    view = InboxView(
        project_id=project.id,
        owner=user["sub"],
        name=body.name.strip(),
        shared=body.shared,
        filters=body.filters.model_dump(),
        created_at_ms=int(time.time() * 1000),
    )
    db.add(view)
    await db.commit()
    return _out(view, project, user)


@router.patch("/{view_id}")
async def update_view(
    view_id: int,
    body: ViewPatch,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    view = await _visible(db, project, user, view_id)
    if not _can_edit(view, project, user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the person who made this view (or an admin) can change it.",
        )
    if body.name is not None:
        view.name = body.name.strip()
    if body.shared is not None:
        view.shared = body.shared
    if body.filters is not None:
        view.filters = body.filters.model_dump()
    await db.commit()
    return _out(view, project, user)


@router.delete("/{view_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_view(
    view_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> Response:
    view = await _visible(db, project, user, view_id)
    if not _can_edit(view, project, user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the person who made this view (or an admin) can delete it.",
        )
    await db.delete(view)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
