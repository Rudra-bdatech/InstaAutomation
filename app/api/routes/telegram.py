"""Telegram (linked like Telegram Desktop): log in by code or QR, settings, and service events."""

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
from app.services import telegram as tg
from app.services.audit import audited

router = APIRouter(tags=["telegram"])


def _view(project: Project, live: dict[str, Any] | None) -> dict[str, Any]:
    s = tg.tg_settings(project)
    live = live or {}
    return {
        "configured": tg.service_configured() and live.get("ready", True) is not False,
        "status": live.get("status") or s.get("status") or "off",
        "qr": live.get("qr"),
        "self_number": live.get("self_number") or s.get("self_number") or "",
        "self_name": live.get("self_name") or s.get("self_name") or "",
        "error": live.get("error") or s.get("error") or "",
        "bot_enabled": bool(s.get("bot_enabled", True)),
        "paused": bool(s.get("paused")),
        "linked_at_ms": s.get("linked_at_ms"),
        "known_chats": len(s.get("known_ids") or []),
    }


def _bad_gateway(exc: tg.TelegramError) -> HTTPException:
    return HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc))


@router.get("/api/telegram")
async def get_telegram(project: Project = Depends(get_project)) -> dict[str, Any]:
    live: dict[str, Any] | None = None
    if tg.service_configured():
        try:
            live = await tg.service_status(project.id)
        except tg.TelegramError:
            live = None  # show the last known state
    return _view(project, live)


class ConnectIn(BaseModel):
    mode: str = Field(default="code", pattern="^(qr|code)$")
    phone: str = Field(default="", max_length=24)
    import_contacts: bool = False
    restart: bool = False


@router.post(
    "/api/telegram/connect",
    dependencies=[Depends(audited("Started linking Telegram", merge=True))],
)
async def connect_telegram(
    body: ConnectIn, project: Project = Depends(get_project)
) -> dict[str, Any]:
    """Start logging in: Telegram sends a login code to the account, or we show a QR code."""
    phone = "".join(ch for ch in body.phone if ch.isdigit())
    if body.mode == "code" and len(phone) < 8:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Enter the phone number with its country code.",
        )
    try:
        live = await tg.service_start(
            project.id, body.mode, phone, body.import_contacts, body.restart
        )
    except tg.TelegramError as exc:
        raise _bad_gateway(exc) from exc
    return _view(project, live)


class CodeIn(BaseModel):
    code: str = Field(min_length=3, max_length=12)


@router.post("/api/telegram/code")
async def telegram_code(body: CodeIn, project: Project = Depends(get_project)) -> dict[str, Any]:
    try:
        live = await tg.service_code(project.id, body.code)
    except tg.TelegramError as exc:
        raise _bad_gateway(exc) from exc
    return _view(project, live)


class PasswordIn(BaseModel):
    password: str = Field(min_length=1, max_length=256)


@router.post("/api/telegram/password")
async def telegram_password(
    body: PasswordIn, project: Project = Depends(get_project)
) -> dict[str, Any]:
    """The account's two-step verification password: passed to Telegram, never stored here."""
    try:
        live = await tg.service_password(project.id, body.password)
    except tg.TelegramError as exc:
        raise _bad_gateway(exc) from exc
    return _view(project, live)


@router.post(
    "/api/telegram/disconnect",
    dependencies=[Depends(audited("Disconnected Telegram"))],
)
async def disconnect_telegram(
    project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    try:
        live = await tg.service_logout(project.id)
    except tg.TelegramError as exc:
        raise _bad_gateway(exc) from exc
    await tg.apply_status(db, project, {"status": "off", "error": ""})
    return _view(project, live)


class TelegramSettingsIn(BaseModel):
    bot_enabled: bool | None = None
    paused: bool | None = None


@router.patch("/api/telegram/settings")
async def update_telegram_settings(
    body: TelegramSettingsIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    s = tg.tg_settings(project)
    if body.bot_enabled is not None:
        s["bot_enabled"] = body.bot_enabled
    if body.paused is not None:
        s["paused"] = body.paused
    project.telegram_settings = s
    await db.commit()
    return _view(project, None)


# --- Called by the Telegram service only ----------------------------------------------------------


class EventIn(BaseModel):
    type: str = Field(max_length=16)
    project_id: int
    status: str | None = Field(default=None, max_length=16)
    self_number: str | None = Field(default=None, max_length=24)
    self_name: str | None = Field(default=None, max_length=200)
    error: str | None = Field(default=None, max_length=500)
    id: str | None = Field(default=None, max_length=256)
    chat: str | None = Field(default=None, max_length=32)
    number: str | None = Field(default=None, max_length=24)
    name: str | None = Field(default=None, max_length=256)
    username: str | None = Field(default=None, max_length=64)
    text: str | None = Field(default=None, max_length=8000)
    ids: list[str] | None = Field(default=None, max_length=tg.MAX_KNOWN)
    from_me: bool = False


@router.post("/api/internal/telegram/event")
async def telegram_event(
    body: EventIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
    x_telegram_secret: str = Header(default=""),
) -> dict[str, str]:
    secret = get_settings().TELEGRAM_SERVICE_SECRET
    if not secret or not hmac.compare_digest(x_telegram_secret.encode(), secret.encode()):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED)
    project = await db.scalar(select(Project).where(Project.id == body.project_id))
    if project is None:
        return {"status": "ignored"}
    event = body.model_dump()
    if body.type == "status":
        await tg.apply_status(db, project, event)
        return {"status": "ok"}
    if body.type == "contacts":
        await tg.save_known_chats(db, project, body.ids or [])
        return {"status": "ok"}
    if body.type != "message":
        return {"status": "ignored"}
    result = await tg.import_message(db, project, event)
    if result is not None and tg.bot_enabled(project):
        lead, text = result
        pool = getattr(request.app.state, "arq", None)
        if pool is not None:  # the worker holds the knowledge model
            await pool.enqueue_job(
                "widget_bot_reply", project.id, lead.subscriber_id, text, int(time.time() * 1000)
            )
    return {"status": "ok"}
