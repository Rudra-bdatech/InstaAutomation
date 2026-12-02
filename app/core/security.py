"""Security utilities: Meta HMAC-SHA256 webhook verification, bcrypt, and signed sessions."""

import hashlib
import hmac
import secrets

import bcrypt
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from app.core.config import get_settings

SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7  # 7 days
OAUTH_STATE_MAX_AGE_SECONDS = 15 * 60


def verify_meta_signature(raw_body: bytes, signature_header: str | None, app_secret: str) -> bool:
    """Verify Meta X-Hub-Signature-256 header using timing-safe comparison."""
    if not signature_header or not app_secret:
        return False
    if not signature_header.startswith("sha256="):
        return False
    expected_hex = signature_header.removeprefix("sha256=")
    computed_hex = hmac.new(
        key=app_secret.encode("utf-8"),
        msg=raw_body,
        digestmod=hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(computed_hex, expected_hex)


def hash_password(password: str) -> str:
    """Hash a plaintext password using bcrypt."""
    salt = bcrypt.gensalt(rounds=12)
    return bcrypt.hashpw(password.encode("utf-8"), salt).decode("utf-8")


def verify_password(plain_password: str, stored_password: str) -> bool:
    """Verify a password against a bcrypt hash or plain constant-time fallback."""
    if stored_password.startswith("$2b$") or stored_password.startswith("$2a$"):
        return bcrypt.checkpw(
            plain_password.encode("utf-8"),
            stored_password.encode("utf-8"),
        )
    return hmac.compare_digest(plain_password, stored_password)


def _get_serializer() -> URLSafeTimedSerializer:
    settings = get_settings()
    return URLSafeTimedSerializer(settings.SESSION_SECRET, salt="instaflow-session")


def create_session_token(username: str, role: str = "admin") -> str:
    """Create a signed session cookie token."""
    serializer = _get_serializer()
    return serializer.dumps({"sub": username, "role": role})


def verify_session_token(token: str) -> dict[str, str] | None:
    """Verify and decode a signed session cookie token."""
    serializer = _get_serializer()
    try:
        data = serializer.loads(token, max_age=SESSION_MAX_AGE_SECONDS)
        if isinstance(data, dict) and "sub" in data:
            return {"sub": str(data["sub"]), "role": str(data.get("role", "admin"))}
        return None
    except (BadSignature, SignatureExpired):
        return None


def _oauth_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(get_settings().SESSION_SECRET, salt="instaflow-oauth-state")


def create_oauth_state(project_id: int) -> str:
    """Signed, short-lived Meta OAuth state naming the project being connected."""
    return _oauth_serializer().dumps({"pid": project_id, "n": secrets.token_hex(8)})


def verify_oauth_state(state: str) -> int | None:
    """Return the project ID from a valid OAuth state, or None if forged or expired."""
    try:
        data = _oauth_serializer().loads(state, max_age=OAUTH_STATE_MAX_AGE_SECONDS)
    except (BadSignature, SignatureExpired):
        return None
    pid = data.get("pid") if isinstance(data, dict) else None
    return pid if isinstance(pid, int) else None


WIDGET_TOKEN_MAX_AGE_SECONDS = 180 * 24 * 60 * 60


def _widget_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(get_settings().SESSION_SECRET, salt="instaflow-widget-visitor")


def create_widget_token(project_id: int, visitor_id: str) -> str:
    """Signed token a website visitor's browser keeps to resume its own conversation."""
    return _widget_serializer().dumps({"pid": project_id, "vid": visitor_id})


def verify_widget_token(token: str) -> tuple[int, str] | None:
    """Return (project_id, visitor_id) from a valid widget token, or None."""
    try:
        data = _widget_serializer().loads(token, max_age=WIDGET_TOKEN_MAX_AGE_SECONDS)
    except (BadSignature, SignatureExpired):
        return None
    if not isinstance(data, dict):
        return None
    pid, vid = data.get("pid"), data.get("vid")
    if not isinstance(pid, int) or not isinstance(vid, str) or not vid:
        return None
    return pid, vid
