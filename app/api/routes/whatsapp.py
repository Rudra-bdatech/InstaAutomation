"""WhatsApp (linked like WhatsApp Web): connect with a QR code, settings, and service events."""

from __future__ import annotations

import hmac
import time
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_project
from app.core.config import get_settings
from app.core.database import get_db
from app.models.project import Project
from app.services import whatsapp as wa

router = APIRouter(tags=["whatsapp"])


async def _view(project: Project, live: dict[str, Any] | None) -> dict[str, Any]:
    s = wa.wa_settings(project)
    now_ms = int(time.time() * 1000)
    state = (live or {}).get("status") or s.get("status") or "off"
    return {
        "configured": wa.service_configured(),
        "status": state,
        "qr": (live or {}).get("qr"),
        "pairing_code": (live or {}).get("pairing_code"),
        "self_number": (live or {}).get("self_number") or s.get("self_number") or "",
        "self_name": (live or {}).get("self_name") or s.get("self_name") or "",
        "error": (live or {}).get("error") or s.get("error") or "",
        "bot_enabled": bool(s.get("bot_enabled", True)),
        "paused": bool(s.get("paused")),
        "sent_today": await wa.sent_today(project.id, now_ms),
        "daily_limit": wa.daily_limit(project, now_ms),
        "linked_at_ms": s.get("linked_at_ms"),
        "known_contacts": len(s.get("known_numbers") or []),
    }


@router.get("/api/whatsapp")
async def get_whatsapp(project: Project = Depends(get_project)) -> dict[str, Any]:
    live: dict[str, Any] | None = None
    if wa.service_configured():
        try:
            live = await wa.service_status(project.id)
        except wa.WhatsAppError:
            live = None  # show the last known state
    return await _view(project, live)


class ConnectIn(BaseModel):
    phone: str = Field(default="", max_length=24)
    restart: bool = False
    mode: str = Field(default="qr", pattern="^(qr|code)$")
    import_contacts: bool = False


@router.post("/api/whatsapp/connect")
async def connect_whatsapp(
    body: ConnectIn, project: Project = Depends(get_project)
) -> dict[str, Any]:
    """Start linking: the service opens WhatsApp Web and makes a QR code (or a phone code)."""
    phone = "".join(ch for ch in body.phone if ch.isdigit())
    if body.mode == "code" and len(phone) < 8:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Enter the phone number with its country code.",
        )
    try:
        live = await wa.service_start(
            project.id,
            phone=phone,
            restart=body.restart,
            mode=body.mode,
            import_contacts=body.import_contacts,
        )
    except wa.WhatsAppError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    return await _view(project, live)


@router.post("/api/whatsapp/disconnect")
async def disconnect_whatsapp(
    project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    try:
        live = await wa.service_logout(project.id)
    except wa.WhatsAppError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    await wa.apply_status(db, project, {"status": "off", "error": ""})
    return await _view(project, live)


class WhatsAppSettingsIn(BaseModel):
    bot_enabled: bool | None = None
    paused: bool | None = None


@router.patch("/api/whatsapp/settings")
async def update_whatsapp_settings(
    body: WhatsAppSettingsIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    s = wa.wa_settings(project)
    if body.bot_enabled is not None:
        s["bot_enabled"] = body.bot_enabled
    if body.paused is not None:
        s["paused"] = body.paused
    project.whatsapp_settings = s
    await db.commit()
    return await _view(project, None)


# --- Called by the WhatsApp service only ----------------------------------------------------------


class EventIn(BaseModel):
    type: str = Field(max_length=16)
    project_id: int
    status: str | None = Field(default=None, max_length=16)
    self_number: str | None = Field(default=None, max_length=24)
    self_name: str | None = Field(default=None, max_length=200)
    error: str | None = Field(default=None, max_length=500)
    id: str | None = Field(default=None, max_length=256)
    chat: str | None = Field(default=None, max_length=128)
    number: str | None = Field(default=None, max_length=24)
    name: str | None = Field(default=None, max_length=256)
    text: str | None = Field(default=None, max_length=8000)
    numbers: list[str] | None = Field(default=None, max_length=wa.MAX_KNOWN)
    from_me: bool = False
    at_ms: int | None = None
    # Tick on one of our messages: 2 = delivered to their phone, 3 = read, 4 = played.
    ack: int | None = Field(default=None, ge=-1, le=4)
    url: str | None = Field(default=None, max_length=2048)  # a contact's profile photo


@router.post("/api/internal/whatsapp/event")
async def whatsapp_event(
    body: EventIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
    x_whatsapp_secret: str = Header(default=""),
) -> dict[str, str]:
    secret = get_settings().WHATSAPP_SERVICE_SECRET
    if not secret or not hmac.compare_digest(x_whatsapp_secret.encode(), secret.encode()):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED)
    project = await db.scalar(select(Project).where(Project.id == body.project_id))
    if project is None:
        return {"status": "ignored"}
    event = body.model_dump()
    if body.type == "status":
        await wa.apply_status(db, project, event)
        if body.status == "linked":
            await wa.request_missing_photos(db, project)
        return {"status": "ok"}
    if body.type == "contacts":
        await wa.save_known_contacts(db, project, body.numbers or [])
        return {"status": "ok"}
    if body.type == "ack":
        await wa.apply_ack(db, project, body.id or "", body.ack or 0)
        return {"status": "ok"}
    if body.type == "photo":
        await wa.save_photo(db, project, event)
        return {"status": "ok"}
    if body.type != "message":
        return {"status": "ignored"}
    result = await wa.import_message(db, project, event)
    if result is not None and wa.bot_enabled(project):
        lead, text = result
        pool = getattr(request.app.state, "arq", None)
        if pool is not None:  # the worker holds the knowledge model
            await pool.enqueue_job(
                "widget_bot_reply", project.id, lead.subscriber_id, text, int(time.time() * 1000)
            )
    return {"status": "ok"}
