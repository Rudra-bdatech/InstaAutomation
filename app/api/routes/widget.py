"""Public website chat widget: embed script, visitor sessions, messages, and live replies.

These endpoints are called from other websites, so every request is checked against the
project's allowed websites (plus HelpAssist's own origin, for testing) and rate-limited.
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

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Request,
    UploadFile,
    WebSocket,
    status,
)
from fastapi.responses import FileResponse, HTMLResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.projects import (
    clean_home_links as _clean_home_links_for_widget,
)
from app.api.routes.projects import (
    clean_path_rules,
    clean_privacy_url,
    clean_suggested,
)
from app.api.routes.projects import (
    clean_proactive_rules as _clean_proactive_rules_for_widget,
)
from app.core.client_ip import client_ip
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
from app.models.banner import WebsiteBanner
from app.models.help import HelpArticle
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import AppSetting
from app.models.team import ProjectMember, TeamUser
from app.models.ticket import Ticket
from app.services import banners as banner_svc
from app.services import tickets as ticket_svc
from app.services import updates as updates_svc
from app.services.bot import ticket_flow
from app.services.chatbot_rules import apply_chatbot_rules
from app.services.conversations import (
    CLOSED,
    apply_status,
    delete_conversation,
    lock_lead,
    publish_status,
    reopen_on_message,
    schedule_media_cleanup,
)
from app.services.email import email_configured
from app.services.media.attachments import AttachmentError, store_attachment
from app.services.media.cleanup import asset_of
from app.services.media.small_photo import cover_photo, small_photo

router = APIRouter(tags=["widget"])

WIDGET_JS = Path(__file__).resolve().parents[2] / "widget" / "widget.js"
WIDGET_FONTS_DIR = Path(__file__).resolve().parents[2] / "widget" / "fonts"
# Fonts the brand can pick: self-hosted open-source fonts, built-in stacks, or the website's own.
WIDGET_FONTS = frozenset({
    "system", "site", "serif", "mono",
    "inter", "roboto", "open-sans", "lato", "dm-sans", "manrope",
    "poppins", "nunito", "plus-jakarta-sans", "montserrat",
    "playfair-display", "lora", "merriweather", "jetbrains-mono", "noto-sans-devanagari",
})
TEXT_SIZES = frozenset({"small", "medium", "large"})
# The doodle wallpaper drawing: one file, coloured on the way out for the theme that asks.
WIDGET_DOODLES = Path(__file__).resolve().parents[2] / "widget" / "doodles.svg"
_HEX6 = re.compile(r"^[0-9a-f]{6}$")
DOODLE_WALLPAPERS = frozenset(
    f"doodle-{c}"
    for c in (
        "green", "emerald", "purple", "magenta", "orange", "teal",
        "blue", "ocean", "olive", "red", "slate",
    )
)
# Dots, grid and waves are no longer offered, but websites already using them keep them.
CHAT_WALLPAPERS = DOODLE_WALLPAPERS | {"none", "mesh", "dots", "grid", "waves"}
_FONT_FILE = re.compile(r"^[a-z0-9-]+\.(woff2|css)$")
MAX_MESSAGE_CHARS = 1000
# Visitors can send photos and documents (no video), smaller than the team's limit.
VISITOR_UPLOAD_BYTES = 10 * 1024 * 1024
VISITOR_UPLOAD_FOLDER = "instaflow/visitors"
VISITOR_TYPING_PER_MINUTE = 30
VISITOR_UPLOADS_PER_MINUTE = 5
IP_UPLOADS_PER_MINUTE = 10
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
    pic: str | None = Field(default=None, max_length=1024)


class ContactIn(BaseModel):
    """Name and email typed by the visitor into the pre-chat form."""

    name: str = Field(min_length=1, max_length=128)
    email: str = Field(min_length=3, max_length=256)


class SessionIn(BaseModel):
    token: str | None = None
    user: UserIn | None = None
    contact: ContactIn | None = None
    new_conversation: bool = False


class AttachmentIn(BaseModel):
    """A photo or document the visitor uploaded with /api/widget/upload."""

    url: str = Field(max_length=1000)
    type: str = Field(pattern="^(image|file)$")
    name: str | None = Field(default=None, max_length=200)
    size: int | None = Field(default=None, ge=0, le=VISITOR_UPLOAD_BYTES)


class MessageIn(BaseModel):
    token: str
    text: str = Field(default="", max_length=MAX_MESSAGE_CHARS)
    attachment: AttachmentIn | None = None
    page: str | None = Field(default=None, max_length=1000)
    referrer: str | None = Field(default=None, max_length=1000)
    # Random id the widget gives each message, so a retry after a dropped connection is
    # stored once (the first try may have arrived even though the widget saw an error).
    client_id: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


MESSAGE_DEDUPE_SECONDS = 600


def _sent_key(visitor_id: str, client_id: str) -> str:
    return f"instaflow:widget:sent:{visitor_id}:{client_id}"


class DeleteSessionIn(BaseModel):
    token: str


class TypingIn(BaseModel):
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


class EmailIn(BaseModel):
    """The email box a visitor may fill in while waiting for a person."""

    token: str
    email: str = Field(max_length=256)


class RateIn(BaseModel):
    token: str
    ticket: str | None = Field(default=None, max_length=32)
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
VISITOR_ATTACHMENTS = ("source", "actions", "ticket", "image", "video", "file", "article")


def _can_end_chat(project: Project) -> bool:
    return (project.widget_settings or {}).get("end_chat") is not False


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
            # A verified user's first visit (or a new device) opens their usual thread. A new
            # conversation gets its own thread, and they stay in whichever thread they are in.
            if body.new_conversation:
                vid = anonymous_id
            elif current is not None and current.verified and current.email == email:
                vid = current.visitor_id
            else:
                digest = hashlib.sha256(f"{project.id}:{email}".encode()).hexdigest()[:24]
                vid = f"u{digest}"
            pic = _clean_avatar_url(user.pic) or None
            return WidgetVisitor(project.id, vid, _clean_name(user.name), email, True, pic)
        return WidgetVisitor(project.id, anonymous_id, _clean_name(user.name), email, False)
    if body.contact:
        email = _clean_email(body.contact.email)
        if email is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Please enter a valid email."
            )
        return WidgetVisitor(project.id, anonymous_id, _clean_name(body.contact.name), email)
    if body.new_conversation and current is not None:
        return WidgetVisitor(
            project.id, anonymous_id, current.name, current.email, current.verified,
            current.profile_pic_url,
        )
    return current or WidgetVisitor(project.id, anonymous_id)


def _apply_identity(lead: Lead, visitor: WidgetVisitor) -> None:
    if visitor.name:
        lead.first_name = visitor.name
    if visitor.email:
        lead.email = visitor.email
        lead.identity_verified = visitor.verified
    if visitor.profile_pic_url:
        lead.profile_pic_url = visitor.profile_pic_url


WIDGET_THEMES = ("light", "dark", "auto")


def _theme(project: Project) -> str:
    theme = project.widget_settings.get("theme")
    return theme if theme in WIDGET_THEMES else "light"


def _clean_avatar_url(value: Any) -> str:
    url = str(value or "").strip()
    if len(url) <= 1000 and (url.startswith("https://") or url.startswith("http://")):
        return url
    return ""


HOME_COVERS = {"none", "color", "image"}


def _face_url(value: Any) -> str:
    """A photo or logo as the chatbot shows it: a small copy, light on the visitor's data."""
    return small_photo(_clean_avatar_url(value))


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
            "project's Widget settings in HelpAssist.",
        )


def _request_origin(request: Request) -> str | None:
    """The calling page's origin. Browsers omit Origin on same-origin GETs; Referer has it."""
    origin = request.headers.get("origin")
    if origin:
        return origin
    referer = urlsplit(request.headers.get("referer", ""))
    return f"{referer.scheme}://{referer.netloc}" if referer.scheme and referer.netloc else None


def _powered_by(ws: dict[str, Any]) -> str:
    text = str(ws.get("powered_by_text") or "").strip()
    # Projects saved before the rename still hold the old default.
    if not text or text == "Powered by InstaFlow":
        text = "Powered by HelpAssist"
    return text[:60]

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


@router.get("/widget/fonts/{name}", include_in_schema=False)
async def widget_font(name: str) -> FileResponse:
    """Self-hosted fonts for the widget, so visitors' browsers never call a font service."""
    path = WIDGET_FONTS_DIR / name
    if not _FONT_FILE.match(name) or not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return FileResponse(
        path,
        media_type="text/css" if name.endswith(".css") else "font/woff2",
        headers={
            "Cache-Control": "public, max-age=2592000",
            # Fonts load from the brand's own website, which is another origin.
            "Access-Control-Allow-Origin": "*",
        },
    )


@router.get("/widget/doodles/{colour}.svg", include_in_schema=False)
async def widget_doodles(colour: str) -> Response:
    """The doodle chat wallpaper with its lines in this colour (six hex digits)."""
    if not _HEX6.match(colour):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    svg = WIDGET_DOODLES.read_text(encoding="utf-8")
    svg = svg.replace('stroke="#191919"', f'stroke="#{colour}"', 1)
    return Response(
        svg,
        media_type="image/svg+xml",
        headers={
            "Cache-Control": "public, max-age=2592000",
            "Access-Control-Allow-Origin": "*",
            # Shown inside other websites, some of which refuse pictures that don't say so.
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )


def _clamp_int(raw: Any, default: int, lo: int, hi: int) -> int:
    try:
        val = int(raw)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, val))


def _clamp_offset(raw: Any, default: int = 20) -> int:
    return _clamp_int(raw, default, 0, 120)


def _clean_hex(raw: Any, default: str = "") -> str:
    s = str(raw or "").strip()
    return s if re.fullmatch(r"#[0-9a-fA-F]{3,8}", s) else default


@router.get("/widget/test", include_in_schema=False)
async def widget_test_page(
    key: str = "",
    title: str = "",
    color: str = "",
    greeting: str = "",
    theme: str = "",
    avatar: str = "",
    position: str = "",
    side_offset: str = "",
    bottom_offset: str = "",
    launcher_style: str = "",
    launcher_label: str = "",
    launcher_icon: str = "",
    launcher_logo: str = "",
    header_style: str = "",
    header_color: str = "",
    header_color_2: str = "",
    header_gradient_type: str = "",
    header_gradient_angle: str = "",
    header_gradient_height: str = "",
    header_solid_height: str = "",
    suggested_articles: str = "",
    input_placeholder: str = "",
    show_attachments: str = "",
    show_emoji: str = "",
    show_voice: str = "",
    help_tab: str = "",
    sound_enabled: str = "",
    springy_messages: str = "",
    email_ask: str = "",
    back_time: str = "",
    end_chat: str = "",
    bot_name: str = "",
    privacy_url: str = "",
    privacy_text: str = "",
    proactive_enabled: str = "",
    proactive_message: str = "",
    proactive_delay_seconds: str = "",
    proactive_rules: str = "",
    away_text: str = "",
    csat_prompt: str = "",
    home_headline: str = "",
    home_subtitle: str = "",
    home_headline_color: str = "",
    home_subtitle_color: str = "",
    home_logo_position: str = "",
    header_align: str = "",
    header_underline: str = "",
    header_underline_home: str = "",
    starter_prompts: str = "",
    home_links: str = "",
    home_ask: str = "",
    home_stretch: str = "",
    home_cover: str = "",
    home_cover_url: str = "",
    help_icons: str = "",
    response_time_text: str = "",
    chat_wallpaper: str = "",
    bubble_style: str = "",
    font_family: str = "",
    heading_font: str = "",
    text_size: str = "",
    visitor_bubble_color: str = "",
    bot_bubble_color: str = "",
    show_powered_by: str = "",
    powered_by_text: str = "",
    powered_by_url: str = "",
    embedded: bool = False,
    open: bool = True,
    view: str = "chat",
    host_theme: str = "dark",
) -> HTMLResponse:
    """A blank page with the widget on it, for trying a project's widget before embedding it.

    The dashboard shows it beside the widget settings (`embedded`), passing unsaved title,
    colour and greeting so the preview updates while you type.
    """
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid widget key")
    # data-preview: the dashboard preview always shows, whatever the page and phone rules say.
    attrs = [f"data-key='{key}'", "data-preview='1'"]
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
    if position in {"left", "right"}:
        attrs.append(f"data-position='{position}'")
    if side_offset.strip():
        attrs.append(f"data-side-offset='{_clamp_offset(side_offset)}'")
    if bottom_offset.strip():
        attrs.append(f"data-bottom-offset='{_clamp_offset(bottom_offset)}'")
    if launcher_style in {"circle", "pill"}:
        attrs.append(f"data-launcher-style='{launcher_style}'")
    if launcher_label.strip():
        attrs.append(f"data-launcher-label='{html.escape(launcher_label.strip()[:30], quote=True)}'")
    if launcher_icon in {"robot", "chat", "sparkles", "logo"}:
        attrs.append(f"data-launcher-icon='{launcher_icon}'")
    clean_launcher_logo = _clean_avatar_url(launcher_logo)
    if clean_launcher_logo:
        attrs.append(f"data-launcher-logo='{html.escape(clean_launcher_logo, quote=True)}'")
    if header_style in {"default", "solid", "gradient"}:
        attrs.append(f"data-header-style='{header_style}'")
    clean_hcolor = _clean_hex(header_color)
    if clean_hcolor:
        attrs.append(f"data-header-color='{clean_hcolor}'")
    clean_hcolor2 = _clean_hex(header_color_2)
    if clean_hcolor2:
        attrs.append(f"data-header-color-2='{clean_hcolor2}'")
    if header_gradient_type in {"diagonal", "vertical", "horizontal", "glow", "custom"}:
        attrs.append(f"data-header-gradient-type='{header_gradient_type}'")
    if header_gradient_angle.strip():
        attrs.append(f"data-header-gradient-angle='{_clamp_int(header_gradient_angle, 135, 0, 360)}'")
    if header_gradient_height.strip():
        attrs.append(f"data-header-gradient-height='{_clamp_int(header_gradient_height, 80, 10, 100)}'")
    if suggested_articles.strip():
        attrs.append(
            f"data-suggested-articles='{html.escape(suggested_articles.strip()[:4000], quote=True)}'"
        )
    if header_solid_height.strip():
        attrs.append(f"data-header-solid-height='{_clamp_int(header_solid_height, 50, 10, 100)}'")
    if input_placeholder.strip():
        attrs.append(f"data-input-placeholder='{html.escape(input_placeholder.strip()[:80], quote=True)}'")
    for attr_name, raw_val in (
        ("show-attachments", show_attachments),
        ("show-emoji", show_emoji),
        ("show-voice", show_voice),
        ("help-tab", help_tab),
        ("sound-enabled", sound_enabled),
        ("springy-messages", springy_messages),
        ("email-ask", email_ask),
        ("back-time", back_time),
        ("end-chat", end_chat),
        ("proactive-enabled", proactive_enabled),
    ):
        if raw_val in {"true", "false"}:
            attrs.append(f"data-{attr_name}='{raw_val}'")
    if proactive_message.strip():
        attrs.append(f"data-proactive-message='{html.escape(proactive_message.strip()[:160], quote=True)}'")
    if proactive_delay_seconds.strip():
        attrs.append(f"data-proactive-delay-seconds='{_clamp_offset(proactive_delay_seconds, 5)}'")
    if proactive_rules.strip():
        attrs.append(f"data-proactive-rules='{html.escape(proactive_rules.strip()[:6000], quote=True)}'")
    if bot_name.strip():
        attrs.append(f"data-bot-name='{html.escape(bot_name.strip()[:40], quote=True)}'")
    clean_privacy = clean_privacy_url(privacy_url)
    if clean_privacy:
        attrs.append(f"data-privacy-url='{html.escape(clean_privacy, quote=True)}'")
    if privacy_text.strip():
        attrs.append(f"data-privacy-text='{html.escape(privacy_text.strip()[:120], quote=True)}'")
    if away_text.strip():
        attrs.append(f"data-away-text='{html.escape(away_text.strip()[:120], quote=True)}'")
    if csat_prompt.strip():
        attrs.append(f"data-csat-prompt='{html.escape(csat_prompt.strip()[:120], quote=True)}'")
    if home_headline.strip():
        attrs.append(f"data-home-headline='{html.escape(home_headline.strip()[:60], quote=True)}'")
    if home_subtitle.strip():
        attrs.append(f"data-home-subtitle='{html.escape(home_subtitle.strip()[:100], quote=True)}'")
    clean_hl_color = _clean_hex(home_headline_color)
    if clean_hl_color:
        attrs.append(f"data-home-headline-color='{clean_hl_color}'")
    clean_sub_color = _clean_hex(home_subtitle_color)
    if clean_sub_color:
        attrs.append(f"data-home-subtitle-color='{clean_sub_color}'")
    if home_logo_position in {"left", "center"}:
        attrs.append(f"data-home-logo-position='{home_logo_position}'")
    if header_align in {"left", "center", "right"}:
        attrs.append(f"data-header-align='{header_align}'")
    if header_underline in {"true", "false"}:
        attrs.append(f"data-header-underline='{header_underline}'")
    if header_underline_home in {"true", "false"}:
        attrs.append(f"data-header-underline-home='{header_underline_home}'")
    if starter_prompts.strip():
        attrs.append(f"data-starter-prompts='{html.escape(starter_prompts.strip()[:500], quote=True)}'")
    if home_links.strip():
        attrs.append(f"data-home-links='{html.escape(home_links.strip()[:12000], quote=True)}'")
    if home_stretch in {"true", "false"}:
        attrs.append(f"data-home-stretch='{home_stretch}'")
    if home_ask in {"true", "false"}:
        attrs.append(f"data-home-ask='{home_ask}'")
    if home_cover in HOME_COVERS:
        attrs.append(f"data-home-cover='{home_cover}'")
        cover_url = cover_photo(_clean_avatar_url(home_cover_url))
        attrs.append(f"data-home-cover-url='{html.escape(cover_url, quote=True)}'")
    if help_icons in {"true", "false"}:
        attrs.append(f"data-help-icons='{help_icons}'")
    if response_time_text.strip():
        attrs.append(f"data-response-time-text='{html.escape(response_time_text.strip()[:80], quote=True)}'")
    if chat_wallpaper in CHAT_WALLPAPERS:
        attrs.append(f"data-chat-wallpaper='{chat_wallpaper}'")
    if bubble_style in {"rounded", "compact", "pill"}:
        attrs.append(f"data-bubble-style='{bubble_style}'")
    if font_family in WIDGET_FONTS:
        attrs.append(f"data-font-family='{font_family}'")
    if heading_font in WIDGET_FONTS:
        attrs.append(f"data-heading-font='{heading_font}'")
    if text_size in TEXT_SIZES:
        attrs.append(f"data-text-size='{text_size}'")
    clean_v_bubble = _clean_hex(visitor_bubble_color)
    if clean_v_bubble:
        attrs.append(f"data-visitor-bubble-color='{clean_v_bubble}'")
    clean_b_bubble = _clean_hex(bot_bubble_color)
    if clean_b_bubble:
        attrs.append(f"data-bot-bubble-color='{clean_b_bubble}'")
    if show_powered_by in {"true", "false"}:
        attrs.append(f"data-show-powered-by='{show_powered_by}'")
    if powered_by_text.strip():
        attrs.append(f"data-powered-by-text='{html.escape(powered_by_text.strip()[:60], quote=True)}'")
    clean_pb_url = powered_by_url.strip()[:300]
    if clean_pb_url and (clean_pb_url.startswith("https://") or clean_pb_url.startswith("http://") or clean_pb_url.startswith("/")):
        attrs.append(f"data-powered-by-url='{html.escape(clean_pb_url, quote=True)}'")
    if embedded:
        if open:
            attrs.append("data-open='1'")
            if view in {"home", "messages", "chat", "updates"}:
                attrs.append(f"data-view='{view}'")
        body = ""  # the dashboard says beside it that these chats are real
    else:
        body = (
            "<h1 style='font-size:20px'>Widget preview</h1>"
            "<p>This is how the chat looks on a website. Click the bubble in the corner.</p>"
        )
    if embedded:
        bg_color = "#f4f4f5" if host_theme == "light" else "#1e1e20"
        fg_color = "#52525b" if host_theme == "light" else "#a1a1aa"
    else:
        bg_color = "#1e1e1e"
        fg_color = "#a1a1aa"
    return HTMLResponse(
        "<!doctype html><html><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width, initial-scale=1'>"
        "<title>Widget preview</title>"
        # Match the host dashboard card when embedded; comfortable charcoal when opened standalone.
        f"<style>html,body{{font-family:system-ui;margin:0;padding:24px;color:{fg_color};background:{bg_color}}}"
        "p{margin:0}h1{color:#f4f4f5}"
        "</style></head>"
        f"<body class='{theme if theme in WIDGET_THEMES else 'light'}'>"
        f"{body}<script src='/widget.js' {' '.join(attrs)} async></script></body></html>"
    )


async def _author_cards(db: AsyncSession, usernames: set[str]) -> dict[str, dict[str, Any]]:
    """Name, initials and face of the teammates who replied (for the chat history)."""
    cards: dict[str, dict[str, Any]] = {}
    admin = get_settings().ADMIN_USERNAME
    if admin in usernames:
        setting = await db.scalar(select(AppSetting).where(AppSetting.key == f"user_avatar:{admin}"))
        label = "Team" if admin.lower() == "admin" else admin
        cards[admin] = {
            "name": label,
            "initials": _initials(label),
            "avatar_url": _face_url(setting.value) if setting and setting.value else None,
        }
    others = usernames - {admin}
    if others:
        for tm in await db.scalars(select(TeamUser).where(TeamUser.username.in_(others))):
            cards[tm.username] = {
                "name": tm.display_name,
                "initials": _initials(tm.display_name),
                "avatar_url": _face_url(tm.avatar_url) or None,
            }
    return cards


def _initials(name: str) -> str:
    parts = [p for p in name.strip().split() if p]
    if not parts:
        return "T"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[-1][0]).upper()


@router.get("/api/widget/{key}/config")
async def widget_config(
    key: str, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    ws = project.widget_settings
    members = (
        await db.scalars(
            select(TeamUser)
            .join(ProjectMember, ProjectMember.user_id == TeamUser.id)
            .where(ProjectMember.project_id == project.id, TeamUser.is_active.is_(True))
            .order_by(TeamUser.id)
            .limit(20)
        )
    ).all()
    now_ms = int(time.time() * 1000)
    online = (
        await ticket_svc.online_usernames(project.id)
        if ticket_svc.within_working_hours(project, now_ms)
        else set()
    )
    team_avatars: list[dict[str, Any]] = [
        {
            "name": m.display_name,
            "initials": _initials(m.display_name),
            "avatar_url": _face_url(m.avatar_url),
            "online": m.username in online,
        }
        for m in members
    ]
    admin_username = get_settings().ADMIN_USERNAME
    if len(team_avatars) < 3 or admin_username in online:
        admin_setting = await db.scalar(
            select(AppSetting).where(AppSetting.key == f"user_avatar:{admin_username}")
        )
        admin_avatar = _face_url(admin_setting.value) if admin_setting and admin_setting.value else None
        if admin_avatar:
            admin_label = "Team" if admin_username.lower() == "admin" else admin_username
            team_avatars.append(
                {
                    "name": admin_label,
                    "initials": _initials(admin_label),
                    "avatar_url": admin_avatar,
                    "online": admin_username in online,
                }
            )
    # Whoever has the Inbox open right now comes first (otherwise keep the team order).
    team_avatars.sort(key=lambda t: not t["online"])
    # The Help tab only shows when it's switched on and there is something to read
    # (the Chat Editor's preview can switch it on before saving, never without articles).
    help_articles = bool(
        await db.scalar(
            select(HelpArticle.id)
            .where(
                HelpArticle.project_id == project.id,
                HelpArticle.internal.is_(False),
                HelpArticle.published_body_html.is_not(None),
            )
            .limit(1)
        )
    )
    suggested = await _suggested_articles(db, project) if help_articles else None
    live_banners = [] if not banner_svc.enabled_for(project) else [
        banner_svc.for_widget(b)
        for b in (
            await db.scalars(
                select(WebsiteBanner)
                .where(WebsiteBanner.project_id == project.id, WebsiteBanner.enabled.is_(True))
                .order_by(WebsiteBanner.sort_order, WebsiteBanner.id)
            )
        ).all()
        if banner_svc.is_live(b, now_ms)
    ]
    return {
        "banners": live_banners,
        "updates": await updates_svc.for_config(db, project, now_ms),
        "suggested_articles": suggested,
        "help_tab": bool(ws.get("help_tab")) and help_articles,
        "help_articles": help_articles,
        "title": str(ws.get("title") or project.name),
        "color": str(ws.get("color") or "#111827"),
        "greeting": str(ws.get("greeting") or "Hi! How can we help you today?"),
        "avatar_url": _face_url(ws.get("avatar_url")),
        "team_avatars": team_avatars[:3],
        "reply_time": await ticket_svc.reply_time(db, project.id, now_ms),
        "ask_contact": _asks_for_contact(project),
        "always_ask_ticket_contact": bool(ws.get("always_ask_ticket_contact")),
        "theme": _theme(project),
        "position": "left" if ws.get("position") == "left" else "right",
        "side_offset": _clamp_offset(ws.get("side_offset"), 20),
        "bottom_offset": _clamp_offset(ws.get("bottom_offset"), 20),
        "launcher_style": "pill" if ws.get("launcher_style") == "pill" else "circle",
        "launcher_label": str(ws.get("launcher_label") or "Chat with us")[:30],
        "launcher_icon": ws.get("launcher_icon") if ws.get("launcher_icon") in {"robot", "chat", "sparkles", "logo"} else "robot",
        "launcher_logo_url": _face_url(ws.get("launcher_logo_url")),
        "header_style": ws.get("header_style") if ws.get("header_style") in {"default", "solid", "gradient"} else "default",
        "header_color": _clean_hex(ws.get("header_color")),
        "header_color_2": _clean_hex(ws.get("header_color_2")),
        "header_gradient_type": ws.get("header_gradient_type")
        if ws.get("header_gradient_type") in {"diagonal", "vertical", "horizontal", "glow", "custom"}
        else "glow",
        "header_gradient_angle": _clamp_int(ws.get("header_gradient_angle"), 135, 0, 360),
        "header_gradient_height": _clamp_int(ws.get("header_gradient_height"), 80, 10, 100),
        "header_solid_height": _clamp_int(ws.get("header_solid_height"), 50, 10, 100),
        "input_placeholder": str(ws.get("input_placeholder") or "Ask a question…")[:80],
        "show_attachments": True if ws.get("show_attachments") is None else bool(ws.get("show_attachments")),
        "show_emoji": True if ws.get("show_emoji") is None else bool(ws.get("show_emoji")),
        "show_voice": True if ws.get("show_voice") is None else bool(ws.get("show_voice")),
        "springy_messages": ws.get("springy_messages") is not False,
        # Only offered when a missed reply really can be emailed.
        "email_ask": ws.get("email_ask") is not False and email_configured(),
        "sound_enabled": True if ws.get("sound_enabled") is None else bool(ws.get("sound_enabled")),
        "proactive_enabled": bool(ws.get("proactive_enabled")),
        "proactive_message": str(ws.get("proactive_message") or "Need help? Ask us anything!")[:160],
        "proactive_delay_seconds": _clamp_offset(ws.get("proactive_delay_seconds"), 5),
        "proactive_rules": _clean_proactive_rules_for_widget(ws.get("proactive_rules")),
        # Where the launcher shows: page rules and phones (the preview ignores these).
        "hide_on_paths": clean_path_rules(ws.get("hide_on_paths")),
        "show_only_on_paths": clean_path_rules(ws.get("show_only_on_paths")),
        "show_on_mobile": ws.get("show_on_mobile") is not False,
        "away_text": str(ws.get("away_text") or "").strip()[:120],
        # "We're back tomorrow at 10 am" while closed. A team that wrote its own away text before
        # this existed keeps it until they switch this on.
        "back_time": bool(ws.get("back_time", not str(ws.get("away_text") or "").strip())),
        "back_at_ms": ticket_svc.next_open_ms(project, now_ms),
        # Visitors can end a chat themselves from the menu, and then rate it.
        "end_chat": _can_end_chat(project),
        # Above the bot's messages, so visitors can tell it from the team.
        "bot_name": str(ws.get("bot_name") or "").strip()[:40],
        # Under the typing box until the first message. No link: no line.
        "privacy_url": clean_privacy_url(ws.get("privacy_url")),
        "privacy_text": str(ws.get("privacy_text") or "").strip()[:120],
        "csat_prompt": str(ws.get("csat_prompt") or "").strip()[:120],
        "home_headline": str(ws.get("home_headline") or "Hi there 👋")[:60],
        "home_subtitle": str(ws.get("home_subtitle") or "How can we help?")[:100],
        "home_headline_color": _clean_hex(ws.get("home_headline_color")),
        "home_subtitle_color": _clean_hex(ws.get("home_subtitle_color")),
        "home_logo_position": "center" if ws.get("home_logo_position") == "center" else "left",
        "header_align": ws.get("header_align") if ws.get("header_align") in {"left", "center", "right"} else "left",
        "header_underline": bool(ws.get("header_underline")),
        "header_underline_home": bool(ws.get("header_underline_home")),
        "starter_prompts": [
            str(p).strip()[:60] for p in (ws.get("starter_prompts") or []) if str(p).strip()
        ][:4],
        "home_links": _clean_home_links_for_widget(ws.get("home_links")),
        # Extras the team can switch on: a question box and a cover on Home, icons in Help.
        "home_ask": bool(ws.get("home_ask")),
        "home_stretch": bool(ws.get("home_stretch")),
        "home_cover": ws.get("home_cover") if ws.get("home_cover") in HOME_COVERS else "none",
        "home_cover_url": cover_photo(_clean_avatar_url(ws.get("home_cover_url"))),
        "help_icons": bool(ws.get("help_icons")),
        "response_time_text": str(ws.get("response_time_text") or "").strip()[:80],
        "chat_wallpaper": ws.get("chat_wallpaper") if ws.get("chat_wallpaper") in CHAT_WALLPAPERS else "none",
        "bubble_style": ws.get("bubble_style") if ws.get("bubble_style") in {"rounded", "compact", "pill"} else "rounded",
        "font_family": ws.get("font_family") if ws.get("font_family") in WIDGET_FONTS else "system",
        "heading_font": ws.get("heading_font") if ws.get("heading_font") in WIDGET_FONTS else "",
        "text_size": ws.get("text_size") if ws.get("text_size") in TEXT_SIZES else "medium",
        "visitor_bubble_color": _clean_hex(ws.get("visitor_bubble_color")),
        "bot_bubble_color": _clean_hex(ws.get("bot_bubble_color")),
        "show_powered_by": bool(ws.get("show_powered_by")),
        "powered_by_text": _powered_by(ws),
        "powered_by_url": (
            str(ws.get("powered_by_url") or "").strip()[:300]
            if str(ws.get("powered_by_url") or "").strip().startswith(("https://", "http://", "/"))
            else ""
        ),
    }


async def _suggested_articles(db: AsyncSession, project: Project) -> dict[str, Any]:
    """The Home screen's suggested articles, with titles (unpublished ones are left out)."""
    raw = clean_suggested(project.widget_settings.get("suggested_articles"))
    rules = raw["rules"]
    wanted = set(raw["article_ids"])
    for r in rules:
        wanted |= {int(i) for i in r.get("article_ids") or []}
    titles: dict[int, str] = {}
    if wanted:
        rows = await db.execute(
            select(HelpArticle.id, HelpArticle.published_title).where(
                HelpArticle.project_id == project.id,
                HelpArticle.id.in_(wanted),
                HelpArticle.internal.is_(False),
                HelpArticle.signed_in_only.is_(False),  # Home is the same for every visitor
                HelpArticle.published_body_html.is_not(None),
            )
        )
        titles = {int(i): str(t or "") for i, t in rows.all()}

    def cards(ids: Any) -> list[dict[str, Any]]:
        return [{"id": int(i), "title": titles[int(i)]} for i in ids or [] if int(i) in titles]

    return {
        "articles": cards(raw["article_ids"]),
        "rules": [
            {"page": r["page"], "articles": cards(r.get("article_ids"))}
            for r in rules
            if cards(r.get("article_ids"))
        ],
    }


@router.post("/api/widget/{key}/session")
async def widget_session(
    key: str, body: SessionIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Start or resume a visitor's conversation. No contact is created until they write."""
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    await _rate_limit("session-ip", client_ip(request), IP_SESSIONS_PER_MINUTE)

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
                visitor.profile_pic_url or prev_lead.profile_pic_url,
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
    now_ms = int(time.time() * 1000)
    assigned_to = (lead.metadata_json or {}).get("assigned_to") if lead is not None else None
    assigned_agent: dict[str, Any] | None = None
    if assigned_to:
        if assigned_to == get_settings().ADMIN_USERNAME:
            s = await db.scalar(select(AppSetting).where(AppSetting.key == f"user_avatar:{assigned_to}"))
            lbl = "Team" if assigned_to.lower() == "admin" else assigned_to
            assigned_agent = {
                "name": lbl,
                "initials": _initials(lbl),
                "avatar_url": _face_url(s.value) if s and s.value else None,
            }
        else:
            tm = await db.scalar(select(TeamUser).where(TeamUser.username == assigned_to))
            if tm is not None:
                assigned_agent = {
                    "name": tm.display_name,
                    "initials": _initials(tm.display_name),
                    "avatar_url": _face_url(tm.avatar_url),
                }
    from app.services.bot.respond import BOT_PAUSE_MS

    bot_paused = bool(
        lead is not None
        and lead.bot_paused_at is not None
        and (now_ms - lead.bot_paused_at) < BOT_PAUSE_MS
    )
    # A teammate gave the chat back to the bot, and nobody has written or got the chat since.
    lead_meta: dict[str, Any] = (lead.metadata_json or {}) if lead is not None else {}
    bot_is_back = (
        lead is not None
        and lead.bot_paused_at is None
        and lead_meta.get("bot_took_over_from") == (assigned_to or "")
    )
    if bot_is_back:
        assigned_agent = None
    human_handoff = bool(
        lead is not None
        and not bot_is_back
        and (
            lead.needs_human
            or bot_paused
            or ticket is not None
            or assigned_agent is not None
            or any(m.role == "agent" for m in messages)
        )
    )
    authors = await _author_cards(
        db, {m.author for m in messages if m.role == "agent" and m.author}
    )
    return {
        "token": token_out,
        "visitor_id": visitor.visitor_id,
        "name": visitor.name,
        "needs_contact": _asks_for_contact(project) and not visitor.email,
        "conversation_status": lead.conversation_status if lead is not None else "open",
        "chat_rated": bool(
            lead is not None
            and lead.conversation_status == "closed"
            and isinstance((lead.metadata_json or {}).get("conversation_rating"), dict)
            and (lead.metadata_json or {})["conversation_rating"].get("closed_at") == lead.closed_at
        ),
        "team_live": await ticket_svc.team_live(project, now_ms),
        "back_at_ms": ticket_svc.next_open_ms(project, now_ms),
        "reply_time": await ticket_svc.reply_time(db, project.id, now_ms),
        "human_handoff": human_handoff,
        "bot_paused": bot_paused,
        "assigned_agent": assigned_agent,
        "agent_seen_at_ms": (lead.metadata_json or {}).get("agent_seen_at_ms")
        if lead is not None
        else None,
        "known_email": bool(visitor.email or (lead is not None and lead.email)),
        "waiting": bool(
            lead is not None and lead.needs_human and lead.conversation_status != "closed"
        ),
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
                **({"agent": authors[m.author]} if m.author and m.author in authors else {}),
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
) -> dict[str, Any]:
    """Is the team online right now? The open widget asks every 30 seconds."""
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    await _rate_limit("presence-ip", client_ip(request), IP_MESSAGES_PER_MINUTE)
    now_ms = int(time.time() * 1000)
    return {
        "team_live": await ticket_svc.team_live(project, now_ms),
        "back_at_ms": ticket_svc.next_open_ms(project, now_ms),
        "reply_time": await ticket_svc.reply_time(db, project.id, now_ms),
    }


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


class SeenIn(BaseModel):
    token: str
    at_ms: int = Field(ge=0)


async def _visitor_receipt(
    db: AsyncSession, request: Request, body: SeenIn, *, seen: bool
) -> dict[str, Any]:
    """Move the visitor's delivered (and, when seen, read) mark forward to at_ms.

    These drive the Inbox ticks: grey double tick once replies reach the visitor's page,
    blue once the visitor has the chat open. A read reply was delivered too.
    """
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    lead = await db.scalar(
        select(Lead).where(
            Lead.project_id == project.id,
            Lead.subscriber_id == _subscriber_id(visitor.visitor_id),
        )
    )
    if lead is None:
        return {"status": "ok"}
    now_ms = int(time.time() * 1000)
    clamped = min(body.at_ms, now_ms + 60_000)
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    keys = ["visitor_delivered_at_ms"] + (["visitor_seen_at_ms"] if seen else [])
    moved = [k for k in keys if clamped > int(meta.get(k) or 0)]
    if moved:
        for k in moved:
            meta[k] = clamped
        lead.metadata_json = meta
        await db.commit()
        if "visitor_delivered_at_ms" in moved:
            await publish_inbox_event(
                project.id, lead.subscriber_id, "visitor.delivered", {"at_ms": clamped}
            )
        if "visitor_seen_at_ms" in moved:
            await publish_inbox_event(
                project.id, lead.subscriber_id, "visitor.seen", {"at_ms": clamped}
            )
    mark = "visitor_seen_at_ms" if seen else "visitor_delivered_at_ms"
    return {"status": "ok", "at_ms": int(meta.get(mark) or 0)}


@router.post("/api/widget/seen")
async def widget_seen(
    body: SeenIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Record that the visitor has read replies up to at_ms."""
    return await _visitor_receipt(db, request, body, seen=True)


@router.post("/api/widget/delivered")
async def widget_delivered(
    body: SeenIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Record that replies up to at_ms reached the visitor's page (not read yet)."""
    return await _visitor_receipt(db, request, body, seen=False)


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


@router.post("/api/widget/email")
async def widget_email(
    body: EmailIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """The visitor wants the team's reply by email too. An email we already have stays."""
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    await _rate_limit("visitor", visitor.visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    lead = await _visitor_lead(db, project, visitor)
    email = _clean_email(body.email)
    if email is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Please enter a valid email."
        )
    if lead.email:
        return {"status": "known"}
    lead.email = email
    await db.commit()
    await publish_inbox_event(project.id, lead.subscriber_id, "lead.updated", {"email": email})
    # A teammate may have replied just before: that reply counts too.
    pool = getattr(request.app.state, "arq", None)
    if pool is not None and email_configured():
        await pool.enqueue_job(
            "email_missed_replies_job",
            project.id,
            lead.subscriber_id,
            _defer_by=get_settings().REPLY_EMAIL_DELAY_SECONDS,
        )
    return {"status": "saved"}


@router.post("/api/widget/rate")
async def widget_rate(
    body: RateIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """The visitor rates a resolved ticket or a closed conversation."""
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    await _rate_limit("visitor", visitor.visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    lead = await _visitor_lead(db, project, visitor)
    now_ms = int(time.time() * 1000)
    if not body.ticket or body.ticket == "chat":
        if lead.conversation_status != "closed":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Conversation is still open"
            )
        await lock_lead(db, lead)
        meta = dict(lead.metadata_json or {})
        existing = meta.get("conversation_rating")
        if isinstance(existing, dict) and existing.get("closed_at") == lead.closed_at:
            return {"conversation_rating": existing}
        rating_doc = {
            "rating": body.rating,
            "comment": (body.comment or "").strip() or None,
            "rated_at_ms": now_ms,
            "closed_at": lead.closed_at,
        }
        meta["conversation_rating"] = rating_doc
        lead.metadata_json = meta
        await db.commit()
        await publish_inbox_event(
            project.id, lead.subscriber_id, "conversation.rated", rating_doc
        )
        return {"conversation_rating": rating_doc}
    try:
        ticket = await ticket_flow.rate_ticket(
            db, project, lead, body.ticket, body.rating, body.comment, now_ms
        )
    except ticket_flow.TicketFormError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return {"ticket": ticket_svc.public_view(ticket)}


class EndIn(BaseModel):
    token: str


@router.post("/api/widget/end")
async def widget_end(
    body: EndIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """The visitor ends the chat themselves. An open ticket stays open."""
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    await _rate_limit("visitor", visitor.visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    if not _can_end_chat(project):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="This chat can't be ended here."
        )
    lead = await _visitor_lead(db, project, visitor)
    await lock_lead(db, lead)
    if lead.conversation_status != CLOSED:
        now_ms = int(time.time() * 1000)
        apply_status(lead, CLOSED, now_ms)
        lead.metadata_json = {**(lead.metadata_json or {}), "visitor_ended_at": now_ms}
        await db.commit()
        await publish_status(lead)
    return {"conversation_status": lead.conversation_status}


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
    await _rate_limit("presence-ip", client_ip(request), IP_MESSAGES_PER_MINUTE)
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
    if body.client_id and await get_redis().exists(_sent_key(visitor.visitor_id, body.client_id)):
        return {"status": "sent"}  # a retry of a message that already arrived
    await _rate_limit("visitor", visitor.visitor_id, VISITOR_MESSAGES_PER_MINUTE)
    await _rate_limit("ip", client_ip(request), IP_MESSAGES_PER_MINUTE)

    text = body.text.strip()
    attachment = _visitor_attachment(body.attachment)
    if not text and attachment is None:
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
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    ip = client_ip(request)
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
    prior_lead_msg = await db.scalar(
        select(Message.id).where(
            Message.project_id == project.id,
            Message.subscriber_id == subscriber_id,
            Message.role == "lead",
        )
    )
    is_first_message = prior_lead_msg is None
    db.add(
        Message(
            project_id=project.id,
            subscriber_id=subscriber_id,
            role="lead",
            text=text,
            attachments=[attachment] if attachment else [],
            created_at_ms=now_ms,
        )
    )
    if attachment is not None and not text:
        lead.needs_human = True  # the bot can't read photos or files: a person should look
    await db.commit()
    if body.client_id:
        await get_redis().set(
            _sent_key(visitor.visitor_id, body.client_id), "1", ex=MESSAGE_DEDUPE_SECONDS
        )
    await publish_inbox_event(
        project.id,
        subscriber_id,
        "message.created",
        {
            "role": "lead",
            "text": text,
            "created_at_ms": now_ms,
            "attachments": [attachment] if attachment else [],
        },
    )
    if reopened:
        await publish_status(lead)
    if ticket_changed is not None:
        await ticket_svc.publish(ticket_changed)

    skip_ai = False
    if is_first_message:
        r_first = await apply_chatbot_rules(
            db, project, lead, trigger="first_message", text=text, now_ms=now_ms
        )
        skip_ai = skip_ai or bool(r_first.get("skip_ai"))
    if text:
        r_kw = await apply_chatbot_rules(
            db, project, lead, trigger="message_contains", text=text, now_ms=now_ms
        )
        skip_ai = skip_ai or bool(r_kw.get("skip_ai"))

    pool = getattr(request.app.state, "arq", None)
    if pool is not None and lead.status == "active" and text and not skip_ai:
        await pool.enqueue_job("widget_bot_reply", project.id, subscriber_id, text, now_ms)
    return {"status": "sent"}


def _visitor_attachment(item: AttachmentIn | None) -> dict[str, Any] | None:
    """Only files uploaded through the widget (our Cloudinary, visitors folder) are accepted."""
    if item is None:
        return None
    asset = asset_of(item.url)
    if asset is None or not asset[1].startswith(VISITOR_UPLOAD_FOLDER + "/"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid attachment")
    out: dict[str, Any] = {"type": item.type, "url": item.url}
    if item.name:
        out["name"] = item.name
    if item.size:
        out["size"] = item.size
    return out


@router.post("/api/widget/typing")
async def widget_typing(
    body: TypingIn, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """The visitor is typing: the Inbox shows "typing..." (never what they type)."""
    project, visitor = await _visitor(db, body.token)
    _check_origin(project, _request_origin(request))
    await _rate_limit("typing", visitor.visitor_id, VISITOR_TYPING_PER_MINUTE)
    await publish_inbox_event(
        project.id, _subscriber_id(visitor.visitor_id), "visitor.typing", {}
    )
    return {"status": "ok"}


@router.post("/api/widget/upload")
async def widget_upload(
    request: Request,
    token: str = Form(...),
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """A visitor uploads a photo or document to send in their chat."""
    project, visitor = await _visitor(db, token)
    _check_origin(project, _request_origin(request))
    if _asks_for_contact(project) and not visitor.email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please share your name and email first.",
        )
    await _rate_limit("upload", visitor.visitor_id, VISITOR_UPLOADS_PER_MINUTE)
    await _rate_limit("upload-ip", client_ip(request), IP_UPLOADS_PER_MINUTE)
    content = await file.read(VISITOR_UPLOAD_BYTES + 1)
    try:
        stored = await store_attachment(
            content,
            file.filename,
            file.content_type,
            folder=VISITOR_UPLOAD_FOLDER,
            max_bytes=VISITOR_UPLOAD_BYTES,
            allow_video=False,
        )
    except AttachmentError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Uploads aren't available right now. Please try again later.",
        ) from exc
    stored["type"] = stored.pop("media_type")
    return stored


def handoff_frame(data: dict[str, Any]) -> dict[str, Any] | None:
    """Tell the visitor who has their chat now. None for any other change to the chat (a tag,
    "Needs reply", a note): the teammate they are talking to is still there."""
    if "assigned_agent" not in data:
        return None
    raw_agent = data["assigned_agent"]
    agent = (
        {
            "name": raw_agent.get("name"),
            "initials": raw_agent.get("initials"),
            "avatar_url": _face_url(raw_agent.get("avatar_url")),
        }
        if isinstance(raw_agent, dict)
        else None
    )
    return {"type": "handoff", "human_handoff": bool(agent), "agent": agent}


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
        if event.get("type") == "bot.resumed":
            await websocket.send_json(
                {"type": "handoff", "human_handoff": False, "agent": None, "bot_paused": False}
            )
            return
        if event.get("type") == "lead.updated":
            if "needs_human" in data:
                await websocket.send_json(
                    {"type": "waiting", "waiting": bool(data["needs_human"])}
                )
            frame = handoff_frame(data)
            if frame is not None:
                await websocket.send_json(frame)
            return
        if event.get("type") == "agent.seen":
            await websocket.send_json({"type": "seen", "at_ms": data.get("at_ms")})
            return
        if event.get("type") == "agent.typing":
            await websocket.send_json(
                {
                    "type": "typing",
                    "name": data.get("name") or "Someone from the team",
                    "avatar_url": _face_url(data.get("avatar_url")),
                }
            )
            return
        if event.get("type") == "message.created" and data.get("role") in ("bot", "agent"):
            raw_agent = data.get("agent") if data.get("role") == "agent" else None
            clean_agent = (
                {
                    "name": raw_agent.get("name"),
                    "initials": raw_agent.get("initials"),
                    "avatar_url": _face_url(raw_agent.get("avatar_url")),
                }
                if isinstance(raw_agent, dict)
                else None
            )
            await websocket.send_json(
                {
                    "role": data["role"],
                    "text": data.get("text", ""),
                    "created_at_ms": data.get("created_at_ms"),
                    "agent": clean_agent,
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
