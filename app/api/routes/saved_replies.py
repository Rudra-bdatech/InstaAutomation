"""Saved replies (canned responses) — admin manages, all agents can read."""

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin, get_current_user, get_inbox_project, load_project
from app.core.database import get_db
from app.models.saved_reply import SavedReply

router = APIRouter(prefix="/api/saved-replies", tags=["saved-replies"])


class ReplyCreate(BaseModel):
    title: str = Field(min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=4000)


class ReplyUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=128)
    text: str | None = Field(default=None, min_length=1, max_length=4000)


def _out(r: SavedReply) -> dict[str, Any]:
    return {"id": r.id, "title": r.title, "text": r.text}


@router.get("")
async def list_replies(
    project_id: int,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    # Same rule as the Inbox: agents only see projects they're assigned to.
    await get_inbox_project(str(project_id), db, user)
    rows = (
        await db.scalars(
            select(SavedReply)
            .where(SavedReply.project_id == project_id)
            .order_by(SavedReply.title)
        )
    ).all()
    return [_out(r) for r in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_reply(
    project_id: int,
    body: ReplyCreate,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    await load_project(db, project_id)
    reply = SavedReply(
        project_id=project_id,
        title=body.title.strip(),
        text=body.text.strip(),
    )
    db.add(reply)
    await db.commit()
    await db.refresh(reply)
    return _out(reply)


@router.patch("/{reply_id}")
async def update_reply(
    reply_id: int,
    project_id: int,
    body: ReplyUpdate,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    reply = await db.scalar(
        select(SavedReply).where(SavedReply.id == reply_id, SavedReply.project_id == project_id)
    )
    if reply is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    if body.title is not None:
        reply.title = body.title.strip()
    if body.text is not None:
        reply.text = body.text.strip()
    await db.commit()
    await db.refresh(reply)
    return _out(reply)


@router.delete("/{reply_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_reply(
    reply_id: int,
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_current_admin),
) -> None:
    reply = await db.scalar(
        select(SavedReply).where(SavedReply.id == reply_id, SavedReply.project_id == project_id)
    )
    if reply is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    await db.delete(reply)
    await db.commit()
