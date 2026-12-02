"""Public website chat widget: embed script, visitor sessions, messages, and live replies.

These endpoints are called from other websites, so every request is checked against the
project's allowed websites (plus InstaFlow's own origin, for testing) and rate-limited.
Visitors are identified only by a signed token their browser keeps; it grants access to
their own conversation and nothing else.
"""

import re
import time
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket, status
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal, get_db
from app.core.realtime import relay_channel
from app.core.redis import get_redis, inbox_lead_channel, publish_inbox_event
from app.core.security import create_widget_token, verify_widget_token
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project

router = APIRouter(tags=["widget"])

WIDGET_JS = Path(__file__).resolve().parents[2] / "widget" / "widget.js"
MAX_MESSAGE_CHARS = 1000
HISTORY_LIMIT = 50
VISITOR_MESSAGES_PER_MINUTE = 15
IP_MESSAGES_PER_MINUTE = 60
IP_SESSIONS_PER_MINUTE = 30


class SessionIn(BaseModel):
    token: str | None = None


class MessageIn(BaseModel):
    token: str
    text: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)


def _own_origin() -> str:
    parts = urlsplit(get_settings().BASE_URL)
    return f"{parts.scheme}://{parts.netloc}".lower()


def origin_allowed(project: Project, origin: str | None) -> bool:
    if not origin:
        return False
    origin = origin.rstrip("/").lower()
    return origin == _own_origin() or origin in project.widget_origins


def _check_origin(project: Project, origin: str | None) -> None:
    if not origin_allowed(project, origin):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This website isn't allowed to use this chat widget. Add it under the "
            "project's Widget settings in InstaFlow.",
        )


def _request_origin(request: Request) -> str | None:
    """The calling page's origin. Browsers omit Origin on same-origin GETs; Referer has it."""
    origin = request.headers.get("origin")
    if origin:
        return origin
    referer = urlsplit(request.headers.get("referer", ""))
    return f"{referer.scheme}://{referer.netloc}" if referer.scheme and referer.netloc else None


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    return forwarded.split(",")[0].strip() or (request.client.host if request.client else "?")


async def _rate_limit(scope: str, ident: str, per_minute: int) -> None:
    key = f"instaflow:widget:rl:{scope}:{ident}:{int(time.time() // 60)}"
    r = get_redis()
    count = int(await r.incr(key))
    if count == 1:
        await r.expire(key, 90)
    if count > per_minute:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many messages. Please wait a moment.",
        )


async def _project_by_key(db: AsyncSession, key: str) -> Project:
    project = await db.scalar(select(Project).where(Project.widget_key == key))
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown widget")
    return project


def _subscriber_id(visitor_id: str) -> str:
    return f"web:{visitor_id}"


@router.get("/widget.js", include_in_schema=False)
async def widget_script() -> FileResponse:
    return FileResponse(
        WIDGET_JS,
        media_type="application/javascript",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@router.get("/widget/test", include_in_schema=False)
async def widget_test_page(key: str = "") -> HTMLResponse:
    """A blank page with the widget on it, for trying a project's widget before embedding it."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid widget key")
    return HTMLResponse(
        "<!doctype html><html><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width, initial-scale=1'>"
        "<title>Widget preview</title></head>"
        "<body style='font-family:system-ui;margin:40px;color:#374151'>"
        "<h1 style='font-size:20px'>Widget preview</h1>"
        "<p>This is how the chat looks on a website. Click the bubble in the corner.</p>"
        f"<script src='/widget.js' data-key='{key}' async></script></body></html>"
    )


@router.get("/api/widget/{key}/config")
async def widget_config(
    key: str, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    ws = project.widget_settings
    return {
        "title": str(ws.get("title") or project.name),
        "color": str(ws.get("color") or "#111827"),
        "greeting": str(ws.get("greeting") or "Hi! How can we help you today?"),
    }


@router.post("/api/widget/{key}/session")
async def widget_session(
    key: str, body: SessionIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Start or resume a visitor's conversation. No contact is created until they write."""
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    await _rate_limit("session-ip", _client_ip(request), IP_SESSIONS_PER_MINUTE)

    parsed = verify_widget_token(body.token) if body.token else None
    if parsed is not None and parsed[0] == project.id:
        visitor_id, token = parsed[1], body.token
    else:
        visitor_id = uuid.uuid4().hex
        token = create_widget_token(project.id, visitor_id)

    messages = (
        await db.scalars(
            select(Message)
            .where(
                Message.project_id == project.id,
                Message.subscriber_id == _subscriber_id(visitor_id),
            )
            .order_by(Message.id.desc())
            .limit(HISTORY_LIMIT)
        )
    ).all()
    return {
        "token": token,
        "messages": [
            {"role": m.role, "text": m.text, "created_at_ms": m.created_at_ms}
            for m in reversed(messages)
        ],
    }


async def _visitor(db: AsyncSession, token: str) -> tuple[Project, str]:
    parsed = verify_widget_token(token)
    project = (
        await db.scalar(select(Project).where(Project.id == parsed[0])) if parsed else None
    )
    if parsed is None or project is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid session")
    return project, parsed[1]


@router.post("/api/widget/messages")
async def widget_message(
    body: MessageIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    project, visitor_id = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    await _rate_limit("visitor", visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    await _rate_limit("ip", _client_ip(request), IP_MESSAGES_PER_MINUTE)

    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Empty message")
    now_ms = int(time.time() * 1000)
    subscriber_id = _subscriber_id(visitor_id)
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is None:
        lead = Lead(
            project_id=project.id,
            subscriber_id=subscriber_id,
            channel="web",
            first_name=f"Website visitor {visitor_id[:4]}",
        )
        db.add(lead)
    lead.last_inbound_at = now_ms
    db.add(
        Message(
            project_id=project.id,
            subscriber_id=subscriber_id,
            role="lead",
            text=text,
            attachments=[],
            created_at_ms=now_ms,
        )
    )
    await db.commit()
    await publish_inbox_event(
        project.id,
        subscriber_id,
        "message.created",
        {"role": "lead", "text": text, "created_at_ms": now_ms},
    )

    pool = getattr(request.app.state, "arq", None)
    if pool is not None and lead.status == "active":
        await pool.enqueue_job("widget_bot_reply", project.id, subscriber_id, text, now_ms)
    return {"status": "sent"}


@router.websocket("/ws/widget")
async def widget_socket(websocket: WebSocket) -> None:
    """Live replies (bot and human) for one visitor's conversation."""
    parsed = verify_widget_token(websocket.query_params.get("token", ""))
    if parsed is None:
        await websocket.close(code=4401)
        return
    async with AsyncSessionLocal() as db:
        project = await db.scalar(select(Project).where(Project.id == parsed[0]))
    if project is None or not origin_allowed(project, websocket.headers.get("origin")):
        await websocket.close(code=4403)
        return

    await websocket.accept()

    async def forward(event: dict[str, Any]) -> None:
        # Only replies reach the visitor; never internal fields or other conversations.
        data = event.get("data") or {}
        if event.get("type") == "message.created" and data.get("role") in ("bot", "agent"):
            await websocket.send_json(
                {
                    "role": data["role"],
                    "text": data.get("text", ""),
                    "created_at_ms": data.get("created_at_ms"),
                }
            )

    await relay_channel(
        websocket, inbox_lead_channel(project.id, _subscriber_id(parsed[1])), forward
    )
