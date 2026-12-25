"""Checks made before a request reaches any page: its size, and which website sent it."""

from urllib.parse import urlsplit

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import get_settings

KB, MB = 1024, 1024 * 1024
# The first match counts. Uploads get their own limit plus room for the form around the file.
BODY_LIMITS: tuple[tuple[str, int], ...] = (
    ("/api/widget/upload", 11 * MB),
    ("/api/media/upload", 16 * MB),
    ("/api/knowledge/docs", 11 * MB),
    ("/api/auth/me/chat-theme", 2 * MB),
    ("/api/auth/", 32 * KB),
    ("/api/widget/", 128 * KB),
    ("/api/help-site/", 32 * KB),
)
DEFAULT_LIMIT = 3 * MB


def body_limit(path: str) -> int:
    return next((size for start, size in BODY_LIMITS if path.startswith(start)), DEFAULT_LIMIT)


class TooBig(Exception):
    pass


class LimitBody:
    """Refuse a request that is too big before it fills the server's memory."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = body_limit(scope.get("path", ""))
        length = dict(scope["headers"]).get(b"content-length", b"")
        refuse = JSONResponse({"detail": "That's too big to send."}, status_code=413)
        if length.isdigit() and int(length) > limit:
            await refuse(scope, receive, send)
            return
        got = 0
        started = refused = False

        async def counted() -> Message:
            nonlocal got
            message = await receive()
            got += len(message.get("body", b""))
            if got > limit:  # sent in pieces, without saying how big it is
                raise TooBig
            return message

        async def watched(message: Message) -> None:
            nonlocal started, refused
            if got > limit and not started:  # whatever the page made of the cut-off request
                if not refused:
                    refused = True
                    await refuse(scope, receive, send)
                return
            started = True
            await send(message)

        try:
            await self.app(scope, counted, watched)
        except TooBig:
            if not started and not refused:
                await refuse(scope, receive, send)


_LOCAL = {"localhost", "127.0.0.1"}


def same_site(origin: str | None, host: str | None) -> bool:
    """Whether a browser request comes from our own pages. No Origin: not a browser's
    cross-site request, so there is nothing to protect."""
    if not origin:
        return True
    try:
        parts = urlsplit(origin)
        name = parts.hostname or ""
        asked = urlsplit(f"//{host or ''}").hostname or ""
    except ValueError:
        return False
    if parts.netloc.lower() in {(host or "").lower(), urlsplit(get_settings().BASE_URL).netloc}:
        return bool(parts.netloc)
    return name in _LOCAL and asked in _LOCAL  # the developer's page on another port


def app_csp(host: str) -> str:
    """The dashboard: only our own scripts may run."""
    return "; ".join((
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https: http:",
        "media-src 'self' data: blob: https:",
        "font-src 'self' data:",
        f"connect-src 'self' ws://{host} wss://{host} data: blob: https://res.cloudinary.com",
        "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com"
        " https://player.vimeo.com https://www.loom.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'self'",
    ))


def page_csp(nonce: str = "") -> str:
    """Public pages (help site, hosted chat, policies): our files, plus the page's own
    scripts, which carry a one-time number."""
    own = f" 'nonce-{nonce}'" if nonce else ""
    return (
        f"script-src 'self'{own}; object-src 'none'; base-uri 'self'; form-action 'self'; "
        "frame-ancestors 'self'"
    )
