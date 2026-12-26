"""Saved replies (canned responses) — admin manages, all agents can read."""

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_inbox_project, get_project_manager, load_project
from app.core.database import get_db
from app.models.saved_reply import SavedReply

router = APIRouter(prefix="/api/saved-replies", tags=["saved-replies"])


MacroStatus = Literal["open", "closed", "snoozed_1h", "snoozed_24h"]


def _clean_tags(tags: list[str] | None) -> list[str] | None:
    if not tags:
        return None
    seen: list[str] = []
    for raw in tags:
        t = str(raw).strip()[:48]
        if t and t not in seen:
            seen.append(t)
        if len(seen) >= 10:
            break
    return seen or None


class ReplyCreate(BaseModel):
    title: str = Field(min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=4000)
    add_tags: list[str] | None = None
    assign_to: str | None = Field(default=None, max_length=64)
    set_status: MacroStatus | None = None
    auto_send: bool = False


class ReplyUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=128)
    text: str | None = Field(default=None, min_length=1, max_length=4000)
    add_tags: list[str] | None = None
    assign_to: str | None = Field(default=None, max_length=64)
    set_status: MacroStatus | None = None
    auto_send: bool | None = None


def _out(r: SavedReply) -> dict[str, Any]:
    return {
        "id": r.id,
        "title": r.title,
        "text": r.text,
        "add_tags": list(r.add_tags or []),
        "assign_to": r.assign_to,
        "set_status": r.set_status,
        "auto_send": bool(r.auto_send),
    }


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
    _admin: dict[str, Any] = Depends(get_project_manager),
) -> dict[str, Any]:
    await load_project(db, project_id)
    reply = SavedReply(
        project_id=project_id,
        title=body.title.strip(),
        text=body.text.strip(),
        add_tags=_clean_tags(body.add_tags),
        assign_to=body.assign_to.strip() if isinstance(body.assign_to, str) and body.assign_to.strip() != "" else ("" if body.assign_to == "" else None),
        set_status=body.set_status,
        auto_send=bool(body.auto_send),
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
    _admin: dict[str, Any] = Depends(get_project_manager),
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
    if "add_tags" in body.model_fields_set:
        reply.add_tags = _clean_tags(body.add_tags)
    if "assign_to" in body.model_fields_set:
        reply.assign_to = (
            ""
            if body.assign_to == ""
            else (body.assign_to.strip() if body.assign_to and body.assign_to.strip() else None)
        )
    if "set_status" in body.model_fields_set:
        reply.set_status = body.set_status
    if body.auto_send is not None:
        reply.auto_send = body.auto_send
    await db.commit()
    await db.refresh(reply)
    return _out(reply)


@router.delete("/{reply_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_reply(
    reply_id: int,
    project_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_project_manager),
) -> None:
    reply = await db.scalar(
        select(SavedReply).where(SavedReply.id == reply_id, SavedReply.project_id == project_id)
    )
    if reply is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    await db.delete(reply)
    await db.commit()
