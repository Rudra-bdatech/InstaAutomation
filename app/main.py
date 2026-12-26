"""FastAPI application factory and lifespan manager."""

import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from arq import create_pool
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

from app.api.deps import SESSION_COOKIE_NAME
from app.api.routes import (
    analytics,
    audit,
    auth,
    banners,
    custom_fields,
    email_links,
    email_settings,
    email_track,
    exports,
    flows,
    handover,
    health,
    help_admin,
    help_public,
    inbox,
    inbox_scheduled,
    inbox_teams,
    inbox_views,
    knowledge,
    legal,
    links,
    live,
    media,
    meta,
    microsoft_auth,
    notifications,
    projects,
    push,
    saved_replies,
    tags,
    team,
    # telegram,  # Telegram switched off for now
    tickets,
    updates,
    voice,
    whatsapp,
    widget,
    widget_help,
)
from app.core.config import get_settings
from app.core.database import engine
from app.core.guards import LimitBody, app_csp, page_csp, same_site
from app.core.redis import close_redis
from app.services.flow.engine import set_default_schedule
from app.workers.arq_settings import get_redis_settings

STATIC_DIR = Path(__file__).parent / "static"
logger = logging.getLogger(__name__)


class CompressBigAnswers:
    """Zip the chat list and the app's own files, about a tenth of the size to download.

    Only those: media is already compressed, and players ask for it in pieces.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.plain = app
        self.zipped = GZipMiddleware(app, minimum_size=2000, compresslevel=5)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        big = scope["type"] == "http" and (
            path == "/api/inbox/threads" or path.startswith(("/assets/", "/widget/doodles/"))
        )
        await (self.zipped if big else self.plain)(scope, receive, send)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Manage ARQ Redis pool, DB engine, and Redis cleanup."""
    try:
        pool = await create_pool(get_redis_settings())
        app.state.arq = pool

        async def _run_later(run_id: int, seconds: int) -> None:
            await pool.enqueue_job("run_delayed_flow", run_id, _defer_by=seconds)

        set_default_schedule(_run_later)
    except Exception:
        app.state.arq = None
    try:
        yield
    finally:
        if getattr(app.state, "arq", None) is not None:
            await app.state.arq.aclose()
        await close_redis()
        await engine.dispose()


def create_app() -> FastAPI:
    """Create and configure the FastAPI application."""
    settings = get_settings()
    app = FastAPI(
        title=settings.APP_NAME,
        version="1.0.0",
        lifespan=lifespan,
        # The API reference would map every endpoint for an attacker; keep it on laptops only.
        docs_url=None if settings.is_public else "/docs",
        redoc_url=None if settings.is_public else "/redoc",
        openapi_url=None if settings.is_public else "/openapi.json",
    )

    @app.middleware("http")
    async def security_headers(request: Request, call_next: Any) -> Response:
        """Browser protections on every response (the widget renders on the host page itself)."""
        response: Response = await call_next(request)
        headers = response.headers
        # Only this site may frame its pages (the Chat Editor previews /widget/test).
        headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        kind = headers.get("content-type", "")
        if kind.startswith("text/html") and request.url.path not in ("/docs", "/redoc"):
            headers.setdefault("Content-Security-Policy", page_csp())
            headers.setdefault(
                "Permissions-Policy",
                "microphone=(self), camera=(), geolocation=(), payment=(), usb=()",
            )
        else:
            headers.setdefault("Content-Security-Policy", "frame-ancestors 'self'")
        headers.setdefault("X-Content-Type-Options", "nosniff")
        headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        # Their names change with their contents, so browsers can keep them for good.
        if request.url.path.startswith("/assets/") and response.status_code == 200:
            headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        if settings.is_public:
            headers.setdefault("Strict-Transport-Security", "max-age=31536000")
        return response

    @app.middleware("http")
    async def widget_cors(request: Request, call_next: Any) -> Response:
        """Let other websites call the public widget API (no cookies; each route checks origin)."""
        if not request.url.path.startswith("/api/widget/"):
            response: Response = await call_next(request)
            return response
        if request.method == "OPTIONS":
            response = Response(status_code=204)
        else:
            try:
                response = await call_next(request)
            except Exception:
                logger.exception("Unhandled error on widget endpoint %s", request.url.path)
                response = JSONResponse({"detail": "Internal server error"}, status_code=500)
        origin = request.headers.get("origin")
        if origin:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Vary"] = "Origin"
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Widget-Token"
            response.headers["Access-Control-Max-Age"] = "600"
        return response

    @app.middleware("http")
    async def own_pages_only(request: Request, call_next: Any) -> Response:
        """Another website can't make a signed-in browser change something here."""
        if (
            request.method not in ("GET", "HEAD", "OPTIONS")
            and SESSION_COOKIE_NAME in request.cookies
            and not request.url.path.startswith("/api/widget/")
            and not same_site(request.headers.get("origin"), request.headers.get("host"))
        ):
            return JSONResponse({"detail": "This must be done on HelpAssist itself."}, 403)
        answer: Response = await call_next(request)
        return answer

    app.add_middleware(CompressBigAnswers)
    app.add_middleware(LimitBody)  # added last: it looks at every request first

    # Register routers
    app.include_router(health.router)
    app.include_router(meta.router)
    app.include_router(auth.router)
    app.include_router(flows.router)
    app.include_router(inbox.router)
    app.include_router(live.router)
    app.include_router(email_links.router)
    app.include_router(email_track.router)
    app.include_router(links.router)
    app.include_router(media.router)
    app.include_router(analytics.router)
    app.include_router(projects.router)
    app.include_router(push.router)
    app.include_router(team.router)
    app.include_router(audit.router)
    app.include_router(knowledge.router)
    app.include_router(saved_replies.router)
    app.include_router(tags.router)
    app.include_router(inbox_views.router)
    app.include_router(custom_fields.router)
    app.include_router(inbox_teams.router)
    app.include_router(handover.router)
    app.include_router(inbox_scheduled.router)
    app.include_router(banners.router)
    app.include_router(updates.router)
    app.include_router(notifications.router)
    app.include_router(exports.router)
    app.include_router(email_settings.router)
    app.include_router(microsoft_auth.router)
    app.include_router(help_admin.router)
    app.include_router(help_public.router)
    app.include_router(tickets.router)
    app.include_router(widget.router)
    app.include_router(widget_help.router)
    app.include_router(voice.router)
    app.include_router(whatsapp.router)
    # app.include_router(telegram.router)  # Telegram switched off for now
    app.include_router(legal.router)

    # Serve compiled React SPA in production
    if STATIC_DIR.exists():
        assets_dir = STATIC_DIR / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        static_root = STATIC_DIR.resolve()

        @app.get("/{full_path:path}", include_in_schema=False)
        async def serve_spa(full_path: str, request: Request) -> FileResponse:
            # Never serve anything outside the built site, e.g. "/..%2f..%2fapp/core/config.py".
            target = (static_root / full_path).resolve()
            is_page = target.name == "index.html"
            if target.is_relative_to(static_root) and target.is_file() and not is_page:
                return FileResponse(target)
            # Programs look here for files we don't have; the page would only confuse them.
            if full_path.startswith(".well-known/"):
                raise HTTPException(status_code=404, detail="Not found")
            # The page must be checked again on every visit, or browsers keep showing the
            # old app for hours after a deploy. Its files in /assets have unique names.
            return FileResponse(
                static_root / "index.html",
                headers={
                    "Cache-Control": "no-cache",
                    "Content-Security-Policy": app_csp(request.url.netloc),
                },
            )

    return app


app = create_app()
