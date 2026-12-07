"""Core configuration settings."""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "InstaFlow"
    ENV: str = "production"
    DEBUG: bool = False
    BASE_URL: str = "http://localhost:8000"
    PORT: int = 8000

    # Security
    SESSION_SECRET: str = "dev-insecure-secret-change-in-production"
    ADMIN_USERNAME: str = "admin"
    ADMIN_PASSWORD: str = "admin123"

    # PostgreSQL (Async)
    DATABASE_URL: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/instaflow"

    # Redis
    REDIS_URL: str = "redis://localhost:6379/0"

    # Meta / Instagram Graph API
    META_APP_ID: str = ""
    META_APP_SECRET: str = ""
    META_VERIFY_TOKEN: str = "instaflow-verify-token"
    META_LOGIN_CONFIG_ID: str = ""
    META_GRAPH_VERSION: str = "v21.0"

    # Cloudinary
    CLOUDINARY_CLOUD_NAME: str = ""
    CLOUDINARY_API_KEY: str = ""
    CLOUDINARY_API_SECRET: str = ""

    # Optional Gemini Free Tier AI Setter
    GEMINI_API_KEY: str = ""
    # "-latest" aliases follow Google's current free Flash models, so a retirement doesn't
    # silently break replies (gemini-2.0-flash was retired and every call returned 404).
    GEMINI_MODEL: str = "gemini-flash-lite-latest"
    GEMINI_FALLBACK_MODEL: str = "gemini-3.5-flash-lite"
    EMBEDDING_MODEL_DIR: str = "/app/models/e5-small"

    # Meta rate limit protection: max automated DMs per hour (all flows)
    HOURLY_DM_LIMIT: int = 250

    # Free phone alerts via ntfy.sh: install the ntfy app and subscribe to this topic.
    # Anyone who knows the topic name can read it, so use a long random one. Empty = off.
    NTFY_TOPIC: str = ""
    NTFY_SERVER: str = "https://ntfy.sh"
    ALERT_COOLDOWN_SECONDS: int = 3600
    SEND_FAILURE_ALERT_THRESHOLD: int = 5

    # Email a website visitor a teammate's reply they haven't seen (SES or SocketLabs SMTP).
    # Empty SMTP_HOST = off. Port 465 uses TLS, anything else STARTTLS.
    SMTP_HOST: str = ""
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASS: str = ""
    SES_FROM_EMAIL: str = ""
    REPLY_EMAIL_DELAY_SECONDS: int = 180


@lru_cache
def get_settings() -> Settings:
    """Return cached settings singleton."""
    return Settings()
