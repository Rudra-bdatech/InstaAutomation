"""Security utilities: Meta HMAC-SHA256 webhook verification, bcrypt, and signed sessions."""

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from typing import Any

import bcrypt
from itsdangerous import BadSignature, SignatureExpired, URLSafeSerializer, URLSafeTimedSerializer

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


def _bcrypt_bytes(password: str) -> bytes:
    return password.encode("utf-8")[:72]  # bcrypt reads no further, and refuses longer input


def hash_password(password: str) -> str:
    """Hash a plaintext password using bcrypt."""
    salt = bcrypt.gensalt(rounds=12)
    return bcrypt.hashpw(_bcrypt_bytes(password), salt).decode("utf-8")


def verify_password(plain_password: str, stored_password: str) -> bool:
    """Verify a password against a bcrypt hash or plain constant-time fallback."""
    if stored_password.startswith("$2b$") or stored_password.startswith("$2a$"):
        return bcrypt.checkpw(
            _bcrypt_bytes(plain_password),
            stored_password.encode("utf-8"),
        )
    return hmac.compare_digest(plain_password.encode(), stored_password.encode())


def _get_serializer() -> URLSafeTimedSerializer:
    settings = get_settings()
    return URLSafeTimedSerializer(settings.SESSION_SECRET, salt="instaflow-session")


def create_session_token(
    username: str,
    role: str = "admin",
    user_id: int | None = None,
    password_hash: str | None = None,
) -> str:
    """Create a signed session cookie token.

    It carries a fingerprint of the password hash, so changing or resetting the password
    signs out every older session (including a stolen cookie).
    """
    serializer = _get_serializer()
    # "n" makes every sign-in its own, so signing out ends only that one.
    payload: dict[str, Any] = {"sub": username, "role": role, "n": secrets.token_hex(6)}
    if user_id is not None:
        payload["uid"] = user_id
    if password_hash:
        payload["fp"] = password_fingerprint(password_hash)
    return serializer.dumps(payload)


def verify_session_token(token: str) -> dict[str, Any] | None:
    """Verify and decode a signed session cookie token."""
    serializer = _get_serializer()
    try:
        data = serializer.loads(token, max_age=SESSION_MAX_AGE_SECONDS)
        if isinstance(data, dict) and "sub" in data:
            uid = data.get("uid")
            fp = data.get("fp")
            return {
                "sub": str(data["sub"]),
                "role": str(data.get("role", "admin")),
                "uid": uid if isinstance(uid, int) else None,
                "fp": fp if isinstance(fp, str) else None,
            }
        return None
    except (BadSignature, SignatureExpired):
        return None


def _oauth_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(get_settings().SESSION_SECRET, salt="instaflow-oauth-state")


def create_oauth_state(project_id: int, via: str = "") -> str:
    """Signed, short-lived Meta OAuth state naming the project being connected (and, for
    "Connect with Instagram", which login it started)."""
    data: dict[str, object] = {"pid": project_id, "n": secrets.token_hex(8)}
    if via:
        data["via"] = via
    return _oauth_serializer().dumps(data)


def oauth_state_via(state: str) -> str:
    """Which login a valid state started ("instagram"), or "" for the default one."""
    try:
        data = _oauth_serializer().loads(state, max_age=OAUTH_STATE_MAX_AGE_SECONDS)
    except (BadSignature, SignatureExpired):
        return ""
    via = data.get("via") if isinstance(data, dict) else None
    return via if isinstance(via, str) else ""


def verify_oauth_state(state: str) -> int | None:
    """Return the project ID from a valid OAuth state, or None if forged or expired."""
    try:
        data = _oauth_serializer().loads(state, max_age=OAUTH_STATE_MAX_AGE_SECONDS)
    except (BadSignature, SignatureExpired):
        return None
    pid = data.get("pid") if isinstance(data, dict) else None
    return pid if isinstance(pid, int) else None


WIDGET_TOKEN_MAX_AGE_SECONDS = 180 * 24 * 60 * 60


INVITE_LINK_MAX_AGE_SECONDS = 7 * 24 * 60 * 60
RESET_LINK_MAX_AGE_SECONDS = 60 * 60


def _password_link_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(get_settings().SESSION_SECRET, salt="instaflow-password-link")


def password_fingerprint(password_hash: str) -> str:
    return hashlib.sha256(password_hash.encode("utf-8")).hexdigest()[:16]


def create_password_link_token(user_id: int, password_hash: str, purpose: str) -> str:
    """Signed link letting a teammate set a password ("invite" or "reset").

    It carries a fingerprint of the current password hash, so it stops working once used.
    """
    return _password_link_serializer().dumps(
        {"uid": user_id, "fp": password_fingerprint(password_hash), "p": purpose}
    )


def read_password_link_token(token: str) -> tuple[int, str, str] | None:
    """Return (user_id, fingerprint, purpose) for an unexpired link, else None."""
    try:
        data = _password_link_serializer().loads(token, max_age=INVITE_LINK_MAX_AGE_SECONDS)
    except (BadSignature, SignatureExpired):
        return None
    if not isinstance(data, dict):
        return None
    uid, fp, purpose = data.get("uid"), data.get("fp"), data.get("p")
    if not isinstance(uid, int) or not isinstance(fp, str) or purpose not in ("invite", "reset"):
        return None
    if purpose == "reset":
        try:
            _password_link_serializer().loads(token, max_age=RESET_LINK_MAX_AGE_SECONDS)
        except SignatureExpired:
            return None
    return uid, fp, purpose


def password_link_matches(fingerprint: str, password_hash: str) -> bool:
    return hmac.compare_digest(fingerprint, password_fingerprint(password_hash))


def _widget_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(get_settings().SESSION_SECRET, salt="instaflow-widget-visitor")


@dataclass(frozen=True)
class WidgetVisitor:
    """Who is chatting in a website widget, as vouched for by InstaFlow's own signature."""

    project_id: int
    visitor_id: str
    name: str | None = None
    email: str | None = None
    verified: bool = False
    profile_pic_url: str | None = None


def create_widget_token(visitor: WidgetVisitor) -> str:
    """Signed token a website visitor's browser keeps to resume its own conversation."""
    data: dict[str, object] = {"pid": visitor.project_id, "vid": visitor.visitor_id}
    if visitor.name:
        data["n"] = visitor.name
    if visitor.email:
        data["e"] = visitor.email
    if visitor.verified:
        data["v"] = 1
    if visitor.profile_pic_url:
        data["p"] = visitor.profile_pic_url
    return _widget_serializer().dumps(data)


def verify_widget_token(token: str) -> WidgetVisitor | None:
    """Decode a widget token, or None if it was forged, tampered with, or expired."""
    try:
        data = _widget_serializer().loads(token, max_age=WIDGET_TOKEN_MAX_AGE_SECONDS)
    except (BadSignature, SignatureExpired):
        return None
    if not isinstance(data, dict):
        return None
    pid, vid = data.get("pid"), data.get("vid")
    if not isinstance(pid, int) or not isinstance(vid, str) or not vid:
        return None
    name, email = data.get("n"), data.get("e")
    pic = data.get("p")
    return WidgetVisitor(
        project_id=pid,
        visitor_id=vid,
        name=name if isinstance(name, str) else None,
        email=email if isinstance(email, str) else None,
        verified=data.get("v") == 1,
        profile_pic_url=pic if isinstance(pic, str) else None,
    )


def _optout_serializer() -> URLSafeSerializer:
    return URLSafeSerializer(get_settings().SESSION_SECRET, salt="instaflow-email-optout")


def create_email_optout_token(project_id: int, subscriber_id: str) -> str:
    """Signed link token that stops reply emails for one conversation."""
    return _optout_serializer().dumps({"pid": project_id, "sub": subscriber_id})


def verify_email_optout_token(token: str) -> tuple[int, str] | None:
    try:
        data = _optout_serializer().loads(token)
    except BadSignature:
        return None
    if not isinstance(data, dict):
        return None
    pid, sub = data.get("pid"), data.get("sub")
    if not isinstance(pid, int) or not isinstance(sub, str) or not sub:
        return None
    return pid, sub


def widget_identity_hash(secret: str, email: str) -> str:
    """HMAC-SHA256 of the lower-cased email: what a website's server computes to vouch for it."""
    return hmac.new(
        secret.encode("utf-8"), email.strip().lower().encode("utf-8"), hashlib.sha256
    ).hexdigest()
