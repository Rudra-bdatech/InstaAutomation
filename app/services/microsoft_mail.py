"""Sign in with Microsoft for Outlook / Microsoft 365 support mailboxes.

Microsoft has switched off app passwords for Outlook.com and Microsoft 365, so these mailboxes
connect with OAuth 2.0: the brand signs in on Microsoft's own page, and HelpAssist keeps an
encrypted refresh key that it swaps for a 1-hour access key whenever it reads or sends mail
(IMAP and SMTP with XOAUTH2). HelpAssist never sees the mailbox password.

Permissions asked for: read mail over IMAP and send over SMTP, nothing else.
"""

import base64
import binascii
import json
import secrets
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import httpx
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from app.core.config import get_settings
from app.services import email_channel as mail

AUTHORIZE_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token"
SCOPES = (
    "offline_access openid email "
    "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send"
)
# Microsoft's tenant ID for personal accounts (outlook.com, hotmail.com, live.com).
PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad"
IMAP_SERVER = ("outlook.office365.com", 993)
SMTP_WORK = ("smtp.office365.com", 587)
SMTP_PERSONAL = ("smtp-mail.outlook.com", 587)
STATE_MAX_AGE_SECONDS = 15 * 60
REFRESH_EARLY_MS = 5 * 60 * 1000  # get a new access key 5 minutes before the old one ends
TIMEOUT = 15.0

EXPIRED_MESSAGE = (
    "Microsoft sign-in has expired or was removed. Click Sign in with Microsoft again."
)


def ready() -> bool:
    """True when this server has a Microsoft app registration configured."""
    s = get_settings()
    return bool(s.MS_CLIENT_ID and s.MS_CLIENT_SECRET)


def redirect_uri() -> str:
    return f"{get_settings().BASE_URL.rstrip('/')}/auth/microsoft/callback"


# --- Sign-in link ---------------------------------------------------------------------------------


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(get_settings().SESSION_SECRET, salt="helpassist-microsoft-mail")


def make_state(project_id: int, folder: str, bot_enabled: bool, from_name: str) -> str:
    """Signed, 15-minute state naming the project (and the choices made before signing in)."""
    return _serializer().dumps(
        {
            "pid": project_id,
            "folder": folder,
            "bot": bot_enabled,
            "name": from_name,
            "n": secrets.token_hex(8),
        }
    )


def read_state(state: str) -> dict[str, Any] | None:
    """The state's contents, or None if it was changed, forged or is too old."""
    try:
        data = _serializer().loads(state, max_age=STATE_MAX_AGE_SECONDS)
    except (BadSignature, SignatureExpired):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("pid"), int):
        return None
    return data


def authorize_url(state: str) -> str:
    params = {
        "client_id": get_settings().MS_CLIENT_ID,
        "response_type": "code",
        "redirect_uri": redirect_uri(),
        "response_mode": "query",
        "scope": SCOPES,
        "state": state,
        "prompt": "select_account",
    }
    return f"{AUTHORIZE_URL}?{urlencode(params)}"


# --- Keys -----------------------------------------------------------------------------------------


@dataclass
class Tokens:
    access: str
    refresh: str
    expires_at_ms: int
    address: str = ""
    personal: bool = False


def _claims(id_token: str) -> dict[str, Any]:
    """Read the ID token's claims. It came straight from Microsoft's token endpoint over HTTPS,
    so (per OpenID Connect) its signature doesn't need checking here."""
    try:
        payload = id_token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        data = json.loads(base64.urlsafe_b64decode(payload))
    except (IndexError, ValueError, binascii.Error):
        return {}
    return data if isinstance(data, dict) else {}


async def _token_request(form: dict[str, str]) -> dict[str, Any]:
    s = get_settings()
    body = {"client_id": s.MS_CLIENT_ID, "client_secret": s.MS_CLIENT_SECRET, **form}
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            resp = await client.post(TOKEN_URL, data=body)
    except httpx.HTTPError as exc:
        raise mail.MailboxError("Can't reach Microsoft right now. Try again in a minute.") from exc
    try:
        parsed = resp.json()
    except ValueError:
        parsed = None
    data: dict[str, Any] = parsed if isinstance(parsed, dict) else {}
    if resp.status_code != 200 or not data.get("access_token"):
        if data.get("error") == "invalid_grant":
            raise mail.MailboxError(EXPIRED_MESSAGE)
        if data.get("error") == "invalid_client":
            raise mail.MailboxError(
                "HelpAssist's Microsoft app settings are wrong or the secret has expired. "
                "Ask your HelpAssist admin to update MS_CLIENT_SECRET."
            )
        raise mail.MailboxError("Microsoft sign-in failed. Please try again.")
    return data


def _tokens(data: dict[str, Any], old_refresh: str = "") -> Tokens:
    claims = _claims(str(data.get("id_token") or ""))
    address = str(claims.get("email") or claims.get("preferred_username") or "").strip().lower()
    return Tokens(
        access=str(data["access_token"]),
        refresh=str(data.get("refresh_token") or old_refresh),
        expires_at_ms=int(time.time() * 1000) + int(data.get("expires_in") or 3600) * 1000,
        address=address,
        personal=claims.get("tid") == PERSONAL_TENANT,
    )


async def exchange_code(code: str) -> Tokens:
    """Swap the code Microsoft sent back for keys, and learn which mailbox signed in."""
    data = await _token_request(
        {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri(),
            "scope": SCOPES,
        }
    )
    tokens = _tokens(data)
    if not tokens.refresh:
        raise mail.MailboxError("Microsoft didn't allow staying signed in. Please try again.")
    if not mail.valid_address(tokens.address):
        raise mail.MailboxError("Microsoft didn't tell us the mailbox's email address.")
    return tokens


def settings_from_tokens(tokens: Tokens) -> dict[str, Any]:
    """The mailbox fields to save for a Microsoft sign-in (keys encrypted)."""
    smtp_host, smtp_port = SMTP_PERSONAL if tokens.personal else SMTP_WORK
    return {
        "auth": "microsoft",
        "provider": "outlook",
        "username": tokens.address,
        "imap_host": IMAP_SERVER[0],
        "imap_port": IMAP_SERVER[1],
        "smtp_host": smtp_host,
        "smtp_port": smtp_port,
        "refresh_enc": mail.encrypt_password(tokens.refresh),
        "access_enc": mail.encrypt_password(tokens.access),
        "access_exp_ms": tokens.expires_at_ms,
    }


async def mailbox_config(
    address: str, es: dict[str, Any]
) -> tuple[mail.MailboxConfig, dict[str, Any]]:
    """Login details for reading and sending.

    For Microsoft mailboxes this renews the access key when it is about to run out, and returns
    the updated settings (new keys) for the caller to save. Other mailboxes are unchanged.
    """
    cfg = mail.config_from_settings(address, es)
    if not mail.uses_microsoft(es):
        return cfg, es
    now = int(time.time() * 1000)
    if es.get("access_enc") and int(es.get("access_exp_ms") or 0) - REFRESH_EARLY_MS > now:
        cfg.oauth_token = mail.decrypt_password(str(es["access_enc"]))
        return cfg, es
    if not ready():
        raise mail.MailboxError("Microsoft sign-in isn't set up on this server.")
    refresh = mail.decrypt_password(str(es.get("refresh_enc") or ""))
    data = await _token_request(
        {"grant_type": "refresh_token", "refresh_token": refresh, "scope": SCOPES}
    )
    tokens = _tokens(data, old_refresh=refresh)
    es = {
        **es,
        "refresh_enc": mail.encrypt_password(tokens.refresh),
        "access_enc": mail.encrypt_password(tokens.access),
        "access_exp_ms": tokens.expires_at_ms,
    }
    cfg.oauth_token = tokens.access
    return cfg, es
