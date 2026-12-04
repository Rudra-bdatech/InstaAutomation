"""Public website chat widget: embed script, visitor sessions, messages, and live replies.

These endpoints are called from other websites, so every request is checked against the
project's allowed websites (plus InstaFlow's own origin, for testing) and rate-limited.
Visitors are identified only by a signed token their browser keeps; it grants access to
their own conversation and nothing else.

Who the visitor is can come from two places:
- the website, for logged-in users: name + email + an HMAC of the email made with the
  project's widget secret on the website's server. Valid hash = "verified".
- the visitor, through the optional pre-chat form. Shown as unverified.
"""

import hashlib
import hmac
import html
import re
import time
import uuid
from pathlib import Path
from typing import Any, Literal
from urllib.parse import parse_qs, urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket, status
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal, get_db
from app.core.realtime import relay_channel
from app.core.redis import get_redis, inbox_lead_channel, publish_inbox_event
from app.core.security import (
    WidgetVisitor,
    create_widget_token,
    verify_widget_token,
    widget_identity_hash,
)
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket
from app.services import tickets as ticket_svc
from app.services.bot import ticket_flow
from app.services.conversations import (
    delete_conversation,
    publish_status,
    reopen_on_message,
    schedule_media_cleanup,
)

router = APIRouter(tags=["widget"])

WIDGET_JS = Path(__file__).resolve().parents[2] / "widget" / "widget.js"
MAX_MESSAGE_CHARS = 1000
HISTORY_LIMIT = 50
VISITOR_MESSAGES_PER_MINUTE = 15
IP_MESSAGES_PER_MINUTE = 60
IP_SESSIONS_PER_MINUTE = 30


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class UserIn(BaseModel):
    """A logged-in user, as passed by the website (data-user-* attributes or identify())."""

    name: str | None = Field(default=None, max_length=128)
    email: str | None = Field(default=None, max_length=256)
    hash: str | None = Field(default=None, max_length=128)


class ContactIn(BaseModel):
    """Name and email typed by the visitor into the pre-chat form."""

    name: str = Field(min_length=1, max_length=128)
    email: str = Field(min_length=3, max_length=256)


class SessionIn(BaseModel):
    token: str | None = None
    user: UserIn | None = None
    contact: ContactIn | None = None
    new_conversation: bool = False


class MessageIn(BaseModel):
    token: str
    text: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)
    page: str | None = Field(default=None, max_length=1000)
    referrer: str | None = Field(default=None, max_length=1000)


class DeleteSessionIn(BaseModel):
    token: str


class ActionIn(BaseModel):
    """A chatbot button: "Did this solve your issue?" Yes/No, or "No ticket, thanks"."""

    token: str
    action: Literal["solved", "not_solved", "no_ticket"]


class TicketIn(BaseModel):
    """The raise-a-ticket form. Email and phone are required unless we already have them."""

    token: str
    email: str | None = Field(default=None, max_length=256)
    phone: str | None = Field(default=None, max_length=32)
    video_url: str | None = Field(default=None, max_length=1000)


class RateIn(BaseModel):
    token: str
    ticket: str = Field(max_length=32)
    rating: int = Field(ge=1, le=5)
    comment: str | None = Field(default=None, max_length=1000)


class ReopenIn(BaseModel):
    token: str
    ticket: str = Field(max_length=32)


class TicketsIn(BaseModel):
    """All the visitor's chat tokens on this website (the widget keeps up to 25)."""

    tokens: list[str] = Field(max_length=25)


# Message attachments the visitor's widget understands (citations, buttons, ticket markers,
# and images a teammate sends from the Inbox).
VISITOR_ATTACHMENTS = ("source", "actions", "ticket", "image", "video", "file")


def _clean_email(email: str | None) -> str | None:
    email = (email or "").strip().lower()
    return email if EMAIL_RE.match(email) else None


def _clean_name(name: str | None) -> str | None:
    name = " ".join((name or "").split())[:128]
    return name or None


def _resolve_visitor(
    project: Project, body: SessionIn, current: WidgetVisitor | None
) -> WidgetVisitor:
    """Work out who is chatting from what the website and the visitor sent."""
    anonymous_id = uuid.uuid4().hex if body.new_conversation else (current.visitor_id if current else uuid.uuid4().hex)
    user = body.user
    email = _clean_email(user.email) if user else None
    if user and email:
        expected = widget_identity_hash(project.widget_secret, email)
        if user.hash and hmac.compare_digest(expected, user.hash.strip().lower()):
            # A verified user gets a stable thread unless they explicitly start a new conversation.
            vid = anonymous_id if body.new_conversation else f"u{hashlib.sha256(f'{project.id}:{email}'.encode()).hexdigest()[:24]}"
            return WidgetVisitor(project.id, vid, _clean_name(user.name), email, True)
        return WidgetVisitor(project.id, anonymous_id, _clean_name(user.name), email, False)
    if body.contact:
        email = _clean_email(body.contact.email)
        if email is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Please enter a valid email."
            )
        return WidgetVisitor(project.id, anonymous_id, _clean_name(body.contact.name), email)
    if body.new_conversation and current is not None:
        return WidgetVisitor(project.id, anonymous_id, current.name, current.email, current.verified)
    return current or WidgetVisitor(project.id, anonymous_id)


def _apply_identity(lead: Lead, visitor: WidgetVisitor) -> None:
    if visitor.name:
        lead.first_name = visitor.name
    if visitor.email:
        lead.email = visitor.email
        lead.identity_verified = visitor.verified


WIDGET_THEMES = ("light", "dark", "auto")


def _theme(project: Project) -> str:
    theme = project.widget_settings.get("theme")
    return theme if theme in WIDGET_THEMES else "light"


def _clean_avatar_url(value: Any) -> str:
    url = str(value or "").strip()
    if len(url) <= 1000 and (url.startswith("https://") or url.startswith("http://")):
        return url
    return ""


def _asks_for_contact(project: Project) -> bool:
    return bool(project.widget_settings.get("ask_contact"))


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


def _extract_web_entry_source(page: str | None, referrer: str | None) -> dict[str, Any]:
    """Build structured entry_source metadata from a website visitor's page URL and referrer."""
    utm: dict[str, str] = {}
    clean_page = page.strip() if page and page.strip().startswith(("http://", "https://")) else None
    if clean_page:
        qs = parse_qs(urlsplit(clean_page).query)
        for key in ("utm_source", "utm_medium", "utm_campaign"):
            val = (qs.get(key) or [""])[0].strip()
            if val:
                utm[key] = val[:128]
    clean_ref = (
        referrer.strip()[:1000]
        if referrer and referrer.strip().startswith(("http://", "https://"))
        else None
    )
    source: dict[str, Any] = {
        "type": "web_widget",
        "label": f"Web · {utm['utm_source']}" if "utm_source" in utm else "Website Chat",
        **utm,
    }
    if clean_ref:
        source["referrer"] = clean_ref
    if clean_page:
        source["page"] = clean_page
    return source


def _subscriber_id(visitor_id: str) -> str:
    return f"web:{visitor_id}"


@router.get("/widget.js", include_in_schema=False)
async def widget_script() -> FileResponse:
    return FileResponse(
        WIDGET_JS,
        media_type="application/javascript",
        # Revalidate every load (cheap 304 via ETag) so widget updates reach sites immediately.
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/widget/test", include_in_schema=False)
async def widget_test_page(
    key: str = "",
    title: str = "",
    color: str = "",
    greeting: str = "",
    theme: str = "",
    avatar: str = "",
    embedded: bool = False,
) -> HTMLResponse:
    """A blank page with the widget on it, for trying a project's widget before embedding it.

    The dashboard shows it beside the widget settings (`embedded`), passing unsaved title,
    colour and greeting so the preview updates while you type.
    """
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid widget key")
    attrs = [f"data-key='{key}'"]
    if title.strip():
        attrs.append(f"data-title='{html.escape(title.strip()[:60], quote=True)}'")
    if re.fullmatch(r"#[0-9a-fA-F]{3,8}", color):
        attrs.append(f"data-color='{color}'")
    if greeting.strip():
        attrs.append(f"data-greeting='{html.escape(greeting.strip()[:200], quote=True)}'")
    if theme in WIDGET_THEMES:
        attrs.append(f"data-theme='{theme}'")
    clean_avatar = _clean_avatar_url(avatar)
    if clean_avatar:
        attrs.append(f"data-avatar='{html.escape(clean_avatar, quote=True)}'")
    if embedded:
        attrs.append("data-open='1'")
        body = (
            "<p style='font-size:13px;color:#6b7280'>Live preview. Chats you send here are "
            "real and appear in your Inbox.</p>"
        )
    else:
        body = (
            "<h1 style='font-size:20px'>Widget preview</h1>"
            "<p>This is how the chat looks on a website. Click the bubble in the corner.</p>"
        )
    return HTMLResponse(
        "<!doctype html><html><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width, initial-scale=1'>"
        "<title>Widget preview</title>"
        # The preview page stands in for a website; its colours follow the chat theme.
        "<style>body{font-family:system-ui;margin:24px;color:#4b5563;background:#f4f4f5}"
        "body.dark{color:#a1a1aa;background:#0a0a0a}"
        "@media (prefers-color-scheme:dark){body.auto{color:#a1a1aa;background:#0a0a0a}}"
        "</style></head>"
        f"<body class='{theme if theme in WIDGET_THEMES else 'light'}'>"
        f"{body}<script src='/widget.js' {' '.join(attrs)} async></script></body></html>"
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
        "avatar_url": _clean_avatar_url(ws.get("avatar_url")),
        "ask_contact": _asks_for_contact(project),
        "theme": _theme(project),
    }


@router.post("/api/widget/{key}/session")
async def widget_session(
    key: str, body: SessionIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Start or resume a visitor's conversation. No contact is created until they write."""
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    await _rate_limit("session-ip", _client_ip(request), IP_SESSIONS_PER_MINUTE)

    current = verify_widget_token(body.token) if body.token else None
    if current is not None and current.project_id != project.id:
        current = None
    visitor = _resolve_visitor(project, body, current)
    if body.new_conversation and current is not None and not visitor.email:
        prev_lead = await db.scalar(
            select(Lead).where(
                Lead.project_id == project.id,
                Lead.subscriber_id == _subscriber_id(current.visitor_id),
            )
        )
        if prev_lead is not None:
            visitor = WidgetVisitor(
                project.id,
                visitor.visitor_id,
                visitor.name or prev_lead.first_name,
                visitor.email or prev_lead.email,
                visitor.verified or prev_lead.identity_verified,
            )
    subscriber_id = _subscriber_id(visitor.visitor_id)

    # Identity can arrive after the visitor has already chatted (e.g. they logged in).
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is not None and visitor.email:
        _apply_identity(lead, visitor)
        await db.commit()

    messages = (
        await db.scalars(
            select(Message)
            .where(Message.project_id == project.id, Message.subscriber_id == subscriber_id)
            .order_by(Message.id.desc())
            .limit(HISTORY_LIMIT)
        )
    ).all()
    token_out = (
        body.token
        if (body.token and current is not None and current == visitor)
        else create_widget_token(visitor)
    )
    ticket = (
        await ticket_svc.active_ticket(db, project.id, subscriber_id) if lead is not None else None
    )
    return {
        "token": token_out,
        "visitor_id": visitor.visitor_id,
        "name": visitor.name,
        "needs_contact": _asks_for_contact(project) and not visitor.email,
        "conversation_status": lead.conversation_status if lead is not None else "open",
        "team_live": await ticket_svc.team_live(project, int(time.time() * 1000)),
        "known_email": bool(visitor.email or (lead is not None and lead.email)),
        "known_phone": bool(lead is not None and ticket_svc.lead_phone(lead)),
        "ticket": ticket_svc.public_view(ticket) if ticket is not None else None,
        "last_ticket": (
            await _last_ticket_view(db, project.id, subscriber_id) if lead is not None else None
        ),
        "messages": [
            {
                "role": m.role,
                "text": m.text,
                "created_at_ms": m.created_at_ms,
                "sources": [
                    a
                    for a in (m.attachments or [])
                    if isinstance(a, dict) and a.get("type") in VISITOR_ATTACHMENTS
                ],
            }
            for m in reversed(messages)
        ],
    }


async def _last_ticket_view(
    db: AsyncSession, project_id: int, subscriber_id: str
) -> dict[str, Any] | None:
    """The chat's latest ticket, so the widget can offer "Reopen ticket" or the rating."""
    ticket = await db.scalar(
        select(Ticket)
        .where(Ticket.project_id == project_id, Ticket.subscriber_id == subscriber_id)
        .order_by(Ticket.id.desc())
        .limit(1)
    )
    if ticket is None:
        return None
    return {
        **ticket_svc.public_view(ticket),
        "can_reopen": ticket_svc.can_reopen(ticket, int(time.time() * 1000)),
    }


@router.get("/api/widget/{key}/presence")
async def widget_presence(
    key: str, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, bool]:
    """Is the team online right now? The open widget asks every 30 seconds."""
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    await _rate_limit("presence-ip", _client_ip(request), IP_MESSAGES_PER_MINUTE)
    return {"team_live": await ticket_svc.team_live(project, int(time.time() * 1000))}


async def _visitor_lead(db: AsyncSession, project: Project, visitor: WidgetVisitor) -> Lead:
    lead = await db.scalar(
        select(Lead).where(
            Lead.project_id == project.id,
            Lead.subscriber_id == _subscriber_id(visitor.visitor_id),
        )
    )
    if lead is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Send a message first.")
    return lead


@router.post("/api/widget/action")
async def widget_action(
    body: ActionIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """A chatbot button was pressed (solved / not solved / no ticket)."""
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    await _rate_limit("visitor", visitor.visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    lead = await _visitor_lead(db, project, visitor)
    await ticket_flow.handle_action(db, project, lead, body.action, int(time.time() * 1000))
    return {"status": "ok"}


@router.post("/api/widget/ticket")
async def widget_ticket(
    body: TicketIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Raise a ticket from the chatbot's form."""
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    await _rate_limit("visitor", visitor.visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    lead = await _visitor_lead(db, project, visitor)
    try:
        ticket = await ticket_flow.raise_ticket(
            db,
            project,
            lead,
            int(time.time() * 1000),
            email=body.email,
            phone=body.phone,
            video_url=body.video_url,
        )
    except ticket_flow.TicketFormError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ticket_svc.TicketExists as exc:
        return {"ticket": ticket_svc.public_view(exc.ticket), "existing": True}
    return {"ticket": ticket_svc.public_view(ticket), "existing": False}


@router.post("/api/widget/rate")
async def widget_rate(
    body: RateIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """The visitor rates a resolved ticket."""
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    await _rate_limit("visitor", visitor.visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    lead = await _visitor_lead(db, project, visitor)
    try:
        ticket = await ticket_flow.rate_ticket(
            db, project, lead, body.ticket, body.rating, body.comment, int(time.time() * 1000)
        )
    except ticket_flow.TicketFormError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return {"ticket": ticket_svc.public_view(ticket)}


@router.post("/api/widget/reopen")
async def widget_reopen(
    body: ReopenIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """'Reopen ticket': within 3 days of it being resolved."""
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    await _rate_limit("visitor", visitor.visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    lead = await _visitor_lead(db, project, visitor)
    try:
        ticket = await ticket_flow.reopen_by_customer(
            db, project, lead, body.ticket, int(time.time() * 1000)
        )
    except ticket_flow.TicketFormError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return {"ticket": ticket_svc.public_view(ticket)}


@router.post("/api/widget/tickets")
async def widget_tickets(
    body: TicketsIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """'Your tickets': every ticket from the visitor's chats on this website."""
    if not body.tokens:
        return {"tickets": []}
    project, _ = await _visitor(db, body.tokens[0])
    _check_origin(project, _request_origin(request))
    await _rate_limit("presence-ip", _client_ip(request), IP_MESSAGES_PER_MINUTE)
    token_by_sub: dict[str, str] = {}
    for token in body.tokens:
        visitor = verify_widget_token(token)
        if visitor is not None and visitor.project_id == project.id:
            token_by_sub.setdefault(_subscriber_id(visitor.visitor_id), token)
    tickets = await ticket_flow.visitor_tickets(db, project.id, list(token_by_sub))
    return {
        "tickets": [
            {**ticket_svc.public_view(t), "token": token_by_sub[t.subscriber_id]}
            for t in tickets
        ]
    }


async def _visitor(db: AsyncSession, token: str) -> tuple[Project, WidgetVisitor]:
    visitor = verify_widget_token(token)
    project = (
        await db.scalar(select(Project).where(Project.id == visitor.project_id))
        if visitor
        else None
    )
    if visitor is None or project is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid session")
    return project, visitor


@router.post("/api/widget/session/delete")
async def delete_widget_session(
    body: DeleteSessionIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """Permanently delete a visitor's conversation (Lead + Messages) from the database."""
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    media = await delete_conversation(db, project.id, _subscriber_id(visitor.visitor_id))
    await schedule_media_cleanup(getattr(request.app.state, "arq", None), media)
    return {"status": "deleted"}


@router.post("/api/widget/messages")
async def widget_message(
    body: MessageIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    if _asks_for_contact(project) and not visitor.email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please share your name and email first.",
        )
    await _rate_limit("visitor", visitor.visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    await _rate_limit("ip", _client_ip(request), IP_MESSAGES_PER_MINUTE)

    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Empty message")
    now_ms = int(time.time() * 1000)
    subscriber_id = _subscriber_id(visitor.visitor_id)
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is None:
        lead = Lead(
            project_id=project.id,
            subscriber_id=subscriber_id,
            channel="web",
            first_name=f"Website visitor {visitor.visitor_id[-4:]}",
        )
        db.add(lead)
    _apply_identity(lead, visitor)
    lead.last_inbound_at = now_ms
    reopened = reopen_on_message(lead, now_ms)
    ticket_changed = await ticket_svc.on_customer_message(db, project.id, subscriber_id, now_ms)
    meta = dict(lead.metadata_json or {})
    ip = _client_ip(request)
    ua = request.headers.get("user-agent")
    if ip:
        meta["ip"] = ip
    if ua:
        meta["user_agent"] = ua[:256]
    if body.page and body.page.startswith(("http://", "https://")):
        meta["page_url"] = body.page
        pages = [p for p in (meta.get("visited_pages") or []) if p != body.page]
        pages.insert(0, body.page)
        meta["visited_pages"] = pages[:15]
    if not meta.get("entry_source"):
        meta["entry_source"] = _extract_web_entry_source(
            body.page, body.referrer or request.headers.get("referer")
        )
    lead.metadata_json = meta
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
    if reopened:
        await publish_status(lead)
    if ticket_changed is not None:
        await ticket_svc.publish(ticket_changed)

    pool = getattr(request.app.state, "arq", None)
    if pool is not None and lead.status == "active":
        await pool.enqueue_job("widget_bot_reply", project.id, subscriber_id, text, now_ms)
    return {"status": "sent"}


@router.websocket("/ws/widget")
async def widget_socket(websocket: WebSocket) -> None:
    """Live replies (bot and human) for one visitor's conversation."""
    visitor = verify_widget_token(websocket.query_params.get("token", ""))
    if visitor is None:
        await websocket.close(code=4401)
        return
    async with AsyncSessionLocal() as db:
        project = await db.scalar(select(Project).where(Project.id == visitor.project_id))
    if project is None or not origin_allowed(project, websocket.headers.get("origin")):
        await websocket.close(code=4403)
        return

    await websocket.accept()

    async def forward(event: dict[str, Any]) -> None:
        # Only replies reach the visitor; never internal fields or other conversations.
        data = event.get("data") or {}
        if event.get("type") == "conversation.status":
            await websocket.send_json({"type": "status", "status": data.get("status")})
            return
        if event.get("type") == "conversation.deleted":
            await websocket.send_json({"type": "deleted"})
            return
        if event.get("type") == "ticket.updated":
            await websocket.send_json(
                {
                    "type": "ticket",
                    "ticket": {
                        "number": data.get("number"),
                        "subject": data.get("subject"),
                        "status": data.get("status"),
                        "due_at_ms": data.get("due_at_ms"),
                        "created_at_ms": data.get("created_at_ms"),
                        "resolved_at_ms": data.get("resolved_at_ms"),
                        "rating": data.get("rating"),
                    },
                }
            )
            return
        if event.get("type") == "message.created" and data.get("role") in ("bot", "agent"):
            await websocket.send_json(
                {
                    "role": data["role"],
                    "text": data.get("text", ""),
                    "created_at_ms": data.get("created_at_ms"),
                    "sources": [
                        s
                        for s in (data.get("sources") or [])
                        if isinstance(s, dict) and s.get("type") in VISITOR_ATTACHMENTS
                    ],
                }
            )

    await relay_channel(
        websocket, inbox_lead_channel(project.id, _subscriber_id(visitor.visitor_id)), forward
    )
