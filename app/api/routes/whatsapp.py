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
from app.services.audit import audited

router = APIRouter(tags=["whatsapp"])


async def _view(
    db: AsyncSession, project: Project, live: dict[str, Any] | None
) -> dict[str, Any]:
    s = wa.wa_settings(project)
    now_ms = int(time.time() * 1000)
    state = (live or {}).get("status") or s.get("status") or "off"
    error = (live or {}).get("error") or ""
    if not error and (live is None or state in ("off", "error")):
        error = s.get("error") or ""  # a start that works again leaves the old reason behind
    earned = await wa.earned_day(db, project, now_ms)
    return {
        "configured": wa.service_configured(),
        "status": state,
        "qr": (live or {}).get("qr"),
        "pairing_code": (live or {}).get("pairing_code"),
        "self_number": (live or {}).get("self_number") or s.get("self_number") or "",
        "self_name": (live or {}).get("self_name") or s.get("self_name") or "",
        "error": error,
        "bot_enabled": bool(s.get("bot_enabled", True)),
        "paused": bool(s.get("paused")),
        "sent_today": await wa.sent_today(project.id, now_ms),
        "daily_limit": await wa.daily_limit(db, project, now_ms),
        "warmup": {
            "day": wa.warm_day(project, earned),
            "earned_day": earned,
            "limits": [wa.limit_on_day(d) for d in range(1, wa.WARMUP_DAYS + 1)],
            "max_per_day": int(s.get("max_per_day") or wa.DAILY_MAX),
            "own_risk_max": wa.OWN_RISK_MAX,
        },
        "followups": bool(s.get("followups", True)),
        "keyword_only": bool(s.get("keyword_only")),
        "keywords": str(s.get("keywords") or ""),
        "warnings": await wa.warnings(db, project, str(state), now_ms),
        "linked_at_ms": s.get("linked_at_ms"),
        "known_contacts": len(s.get("known_numbers") or []),
    }


@router.get("/api/whatsapp")
async def get_whatsapp(
    project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    live: dict[str, Any] | None = None
    if wa.service_configured():
        try:
            live = await wa.service_status(project.id)
        except wa.WhatsAppError:
            live = None  # show the last known state
    return await _view(db, project, live)


class ConnectIn(BaseModel):
    phone: str = Field(default="", max_length=24)
    restart: bool = False
    mode: str = Field(default="qr", pattern="^(qr|code)$")
    import_contacts: bool = False


@router.post(
    "/api/whatsapp/connect",
    dependencies=[Depends(audited("Started linking WhatsApp", merge=True))],
)
async def connect_whatsapp(
    body: ConnectIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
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
    return await _view(db, project, live)


@router.post(
    "/api/whatsapp/disconnect",
    dependencies=[Depends(audited("Disconnected WhatsApp"))],
)
async def disconnect_whatsapp(
    project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    try:
        live = await wa.service_logout(project.id)
    except wa.WhatsAppError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    await wa.apply_status(db, project, {"status": "off", "error": ""})
    return await _view(db, project, live)


class WhatsAppSettingsIn(BaseModel):
    bot_enabled: bool | None = None
    paused: bool | None = None
    followups: bool | None = None
    keyword_only: bool | None = None
    keywords: str | None = Field(default=None, max_length=300)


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
    if body.followups is not None:
        s["followups"] = body.followups
    if body.keywords is not None:
        s["keywords"] = ", ".join(w.strip() for w in body.keywords.split(",") if w.strip())
    if body.keyword_only is not None:
        s["keyword_only"] = body.keyword_only
    if s.get("keyword_only") and not s.get("keywords"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Add at least one keyword first, or nobody new would reach your inbox.",
        )
    project.whatsapp_settings = s
    await db.commit()
    return await _view(db, project, None)


class LimitIn(BaseModel):
    day: int | None = Field(default=None, ge=1, le=wa.WARMUP_DAYS)
    max_per_day: int | None = Field(default=None, ge=wa.DAILY_MAX, le=wa.OWN_RISK_MAX)
    accept_risk: bool = False


@router.post("/api/whatsapp/limit")
async def change_daily_limit(
    body: LimitIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Move the warm-up forward or back, or go above the usual maximum once it is finished.

    Sending more than now needs `accept_risk`; lowering never does."""
    now_ms = int(time.time() * 1000)
    before = await wa.daily_limit(db, project, now_ms)
    old = wa.wa_settings(project)
    s = dict(old)
    earned = await wa.earned_day(db, project, now_ms)
    if body.day is not None:
        s["warm_shift"] = body.day - earned
    if body.max_per_day is not None:
        if earned < wa.WARMUP_DAYS:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"More than {wa.DAILY_MAX} a day is possible once the warm-up is finished.",
            )
        s["max_per_day"] = body.max_per_day
    project.whatsapp_settings = s
    if await wa.daily_limit(db, project, now_ms) > before:
        if not body.accept_risk:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Tick the box first: sending more can get the number blocked.",
            )
        project.whatsapp_settings = {**s, "risk_accepted_at_ms": now_ms}
    await db.commit()
    return await _view(db, project, None)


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
