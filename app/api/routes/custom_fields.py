"""Custom fields: admins define them; the team fills them in on chats (here) and tickets."""

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_inbox_project, get_project
from app.core.database import get_db
from app.core.redis import publish_inbox_event
from app.models.lead import Lead
from app.models.project import Project
from app.services import custom_fields as cf
from app.services.chat_access import lead_visible
from app.services.conversations import lock_lead

router = APIRouter(tags=["custom-fields"])


class FieldIn(BaseModel):
    id: str = Field(default="", max_length=24)
    label: str = Field(max_length=cf.MAX_LABEL)
    type: str = "text"
    options: list[str] = Field(default_factory=list, max_length=cf.MAX_OPTIONS)
    applies_to: str = "chat"


class FieldsIn(BaseModel):
    fields: list[FieldIn] = Field(max_length=cf.MAX_FIELDS)


class ValuesIn(BaseModel):
    values: dict[str, str | int | float | bool | None] = Field(max_length=cf.MAX_FIELDS)


@router.get("/api/custom-fields")
async def list_fields(project: Project = Depends(get_inbox_project)) -> dict[str, Any]:
    """The project's fields (everyone on the project fills them in)."""
    return {"fields": cf.definitions(project.custom_fields)}


@router.put("/api/custom-fields")
async def save_fields(
    body: FieldsIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Replace the project's field list (admins only)."""
    try:
        fields = cf.clean_definitions([f.model_dump() for f in body.fields])
    except cf.FieldError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    # A field keeps its id (and so its saved values) while its type stays the same. Changing
    # the type starts it afresh: old values wouldn't fit the new type.
    before = {f["id"]: f for f in cf.definitions(project.custom_fields)}
    for f in fields:
        old = before.get(f["id"])
        if old is not None and old.get("type") != f["type"]:
            f["id"] = cf.clean_definitions([{**f, "id": ""}])[0]["id"]
    project.custom_fields = fields
    await db.commit()
    return {"fields": fields}


@router.post("/api/inbox/threads/{subscriber_id}/fields")
async def set_chat_fields(
    subscriber_id: str,
    body: ValuesIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_inbox_project),
) -> dict[str, Any]:
    """Fill in (or clear) custom fields on a chat."""
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is None or not lead_visible(project, lead):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found")
    fields = cf.definitions(project.custom_fields, "chat")
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    try:
        values = cf.set_values(meta.get("fields"), fields, body.values)
    except cf.FieldError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    meta["fields"] = values
    lead.metadata_json = meta
    await db.commit()
    shown = cf.shown_values(values, fields)
    await publish_inbox_event(project.id, subscriber_id, "conversation.fields", {"fields": shown})
    return {"fields": shown}
