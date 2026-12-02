"""FastAPI application factory and lifespan manager."""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path

from arq import create_pool
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api.routes import (
    analytics,
    auth,
    flows,
    health,
    inbox,
    knowledge,
    legal,
    links,
    media,
    meta,
    projects,
)
from app.core.config import get_settings
from app.core.database import engine
from app.core.redis import close_redis
from app.workers.arq_settings import get_redis_settings

STATIC_DIR = Path(__file__).parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Manage ARQ Redis pool, DB engine, and Redis cleanup."""
    try:
        app.state.arq = await create_pool(get_redis_settings())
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
    )

    # Register routers
    app.include_router(health.router)
    app.include_router(meta.router)
    app.include_router(auth.router)
    app.include_router(flows.router)
    app.include_router(inbox.router)
    app.include_router(links.router)
    app.include_router(media.router)
    app.include_router(analytics.router)
    app.include_router(projects.router)
    app.include_router(knowledge.router)
    app.include_router(legal.router)

    # Serve compiled React SPA in production
    if STATIC_DIR.exists():
        assets_dir = STATIC_DIR / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def serve_spa(full_path: str) -> FileResponse:
            target = STATIC_DIR / full_path
            if target.is_file():
                return FileResponse(target)
            return FileResponse(STATIC_DIR / "index.html")

    return app


app = create_app()
