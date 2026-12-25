"""Pytest fixtures using async SQLite in-memory DB and fakeredis."""

from collections.abc import AsyncGenerator

import bcrypt
import fakeredis.aioredis
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.redis import set_redis_client
from app.main import create_app
from app.models.project import Project


@pytest.fixture(autouse=True)
def no_real_gemini(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests never call the real Gemini with the key from .env (it spends the free quota and
    makes results random). A test that needs Gemini sets a fake key and patches the call."""
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "")


@pytest.fixture(autouse=True)
def quick_passwords(monkeypatch: pytest.MonkeyPatch) -> None:
    """Scrambling a password is slow on purpose. Tests sign in all the time: use fewer rounds."""
    real = bcrypt.gensalt
    monkeypatch.setattr(bcrypt, "gensalt", lambda rounds=12: real(rounds=4))


@pytest.fixture
async def db_session() -> AsyncGenerator[AsyncSession, None]:
    """Create an isolated in-memory async SQLite database per test."""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)

    @event.listens_for(engine.sync_engine, "connect")
    def _enable_foreign_keys(dbapi_conn, _record):  # type: ignore[no-untyped-def]
        dbapi_conn.execute("PRAGMA foreign_keys=ON")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        yield session

    await engine.dispose()


@pytest.fixture
async def fake_redis() -> AsyncGenerator[fakeredis.aioredis.FakeRedis, None]:
    """Provide an isolated fakeredis client."""
    r = fakeredis.aioredis.FakeRedis(decode_responses=True)
    set_redis_client(r)
    yield r
    await r.aclose()


@pytest.fixture
async def api_client(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> AsyncGenerator[AsyncClient, None]:
    """FastAPI AsyncClient wired to test DB and fakeredis."""
    app = create_app()

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="https://test") as client:
        yield client


@pytest.fixture
async def project(db_session: AsyncSession) -> Project:
    """A connected project, as the Default project looks after migration."""
    p = Project(name="Default", ig_token="tok", ig_user_id="me", ig_handle="brand")
    db_session.add(p)
    await db_session.commit()
    return p
