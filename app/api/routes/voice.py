"""Inbox voice typing: punctuate the words the browser heard (Gemini free tier, strict)."""

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.api.deps import get_current_user, get_inbox_project
from app.models.project import Project
from app.services.ai.voice import MAX_CHARS, clean_dictation

router = APIRouter(prefix="/api/inbox/voice", tags=["inbox"])


class CleanupIn(BaseModel):
    text: str = Field(max_length=MAX_CHARS)


@router.post("/cleanup")
async def voice_cleanup(
    body: CleanupIn,
    _project: Project = Depends(get_inbox_project),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """{"text": punctuated text or null, "reason": ...}. Null means: keep the heard words."""
    result = await clean_dictation(body.text, user_key=str(user.get("sub", "")))
    return {"text": result.text, "reason": result.reason}
