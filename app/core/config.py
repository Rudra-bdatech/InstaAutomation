"""Core configuration settings."""

from functools import lru_cache

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_SESSION_SECRET = "dev-insecure-secret-change-in-production"
DEFAULT_ADMIN_PASSWORD = "admin123"
DEFAULT_VERIFY_TOKEN = "instaflow-verify-token"


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "HelpAssist"
    # Shown on /privacy and /terms as the owner and the address for privacy questions.
    LEGAL_COMPANY: str = "BDA Technologies Pvt. Ltd."
    LEGAL_CONTACT_EMAIL: str = "rudranath@bda.co.in"
    ENV: str = "production"
    DEBUG: bool = False
    BASE_URL: str = "http://localhost:8000"
    # How many proxies in front of the app add to X-Forwarded-For (Coolify's Traefik = 1).
    TRUSTED_PROXY_HOPS: int = 1
    PORT: int = 8000

    # Security
    SESSION_SECRET: str = DEFAULT_SESSION_SECRET
    # After changing SESSION_SECRET, the value it had before: saved mailbox and Instagram logins
    # were encrypted with it. It is only used to read those, never to sign anyone in.
    SESSION_SECRET_OLD: str = ""
    ADMIN_USERNAME: str = "admin"
    ADMIN_PASSWORD: str = DEFAULT_ADMIN_PASSWORD

    # PostgreSQL (Async)
    DATABASE_URL: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/instaflow"

    # Redis
    REDIS_URL: str = "redis://localhost:6379/0"

    # Meta / Instagram Graph API
    META_APP_ID: str = ""
    META_APP_SECRET: str = ""
    META_VERIFY_TOKEN: str = DEFAULT_VERIFY_TOKEN
    META_LOGIN_CONFIG_ID: str = ""
    # "Connect with Instagram" (Instagram Login, no Facebook Page): Meta shows this app's own
    # Instagram app ID and secret under Instagram > API setup. Empty = use META_APP_ID/SECRET.
    INSTAGRAM_APP_ID: str = ""
    INSTAGRAM_APP_SECRET: str = ""
    META_GRAPH_VERSION: str = "v21.0"

    # "Sign in with Microsoft" for Outlook / Microsoft 365 support mailboxes (free Entra ID app).
    MS_CLIENT_ID: str = ""
    MS_CLIENT_SECRET: str = ""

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
    # Inbox voice typing clean-up. Google counts the free limit per model, so these must be
    # different models from the two above: voice notes then never use up the bots' allowance.
    GEMINI_VOICE_MODEL: str = "gemini-3.1-flash-lite"
    GEMINI_VOICE_FALLBACK_MODEL: str = "gemini-3-flash-preview"
    # Most voice clean-ups per day for the whole server (0 turns the clean-up off).
    VOICE_CLEANUP_DAILY_LIMIT: int = 300
    EMBEDDING_MODEL_DIR: str = "/app/models/e5-small"

    # Meta rate limit protection: max automated DMs per hour (all flows)
    HOURLY_DM_LIMIT: int = 250
    # WhatsApp (linked like WhatsApp Web): the private `whatsapp` container and its shared secret.
    WHATSAPP_SERVICE_URL: str = "http://whatsapp:4100"
    WHATSAPP_SERVICE_SECRET: str = ""
    # Telegram (linked like Telegram Desktop): the private `telegram` container and its secret.
    TELEGRAM_SERVICE_URL: str = "http://telegram:4200"
    TELEGRAM_SERVICE_SECRET: str = ""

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

    @property
    def is_public(self) -> bool:
        """Running on a real https domain (not a laptop or the test suite)."""
        return self.BASE_URL.startswith("https://")

    @model_validator(mode="after")
    def _require_real_secret(self) -> "Settings":
        # Everyone can read the default secret here, and it signs admin logins.
        if self.is_public and (
            self.SESSION_SECRET == DEFAULT_SESSION_SECRET
            or self.SESSION_SECRET.startswith("change-this")  # the example in .env.example
            or len(self.SESSION_SECRET) < 32
        ):
            raise ValueError(
                "SESSION_SECRET must be set to a random value of at least 32 characters "
                "in production (e.g. `openssl rand -hex 32`)."
            )
        return self


@lru_cache
def get_settings() -> Settings:
    """Return cached settings singleton."""
    return Settings()
