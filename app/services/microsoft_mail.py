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
import re
import secrets
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import httpx
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.setting import AppSetting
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
APP_WRONG_MESSAGE = (
    "Microsoft didn't accept HelpAssist's app ID or secret (or the secret has expired). "
    "Check them in Settings → Email → Outlook sign-in setup."
)


# The Microsoft app (one for the whole server) can be saved in HelpAssist by an admin, or set
# as MS_CLIENT_ID / MS_CLIENT_SECRET in the server's settings. The one saved in HelpAssist wins.
KEY_CLIENT_ID = "ms_client_id"
KEY_SECRET = "ms_client_secret_enc"
_GUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


@dataclass(frozen=True)
class AppCredentials:
    client_id: str
    secret: str
    source: str  # "helpassist" (saved by an admin) or "server" (Coolify settings)


async def credentials(db: AsyncSession) -> AppCredentials | None:
    rows = dict(
        (await db.execute(
            select(AppSetting.key, AppSetting.value).where(
                AppSetting.key.in_([KEY_CLIENT_ID, KEY_SECRET])
            )
        )).all()
    )
    if rows.get(KEY_CLIENT_ID) and rows.get(KEY_SECRET):
        try:
            secret = mail.decrypt_password(rows[KEY_SECRET])
        except mail.MailboxError:
            secret = ""
        if secret:
            return AppCredentials(rows[KEY_CLIENT_ID], secret, "helpassist")
    s = get_settings()
    if s.MS_CLIENT_ID and s.MS_CLIENT_SECRET:
        return AppCredentials(s.MS_CLIENT_ID, s.MS_CLIENT_SECRET, "server")
    return None


async def ready(db: AsyncSession) -> bool:
    """True when this server has a Microsoft app registration to sign in with."""
    return await credentials(db) is not None


def valid_client_id(value: str) -> bool:
    return bool(_GUID.match(value.strip()))


APP_NOT_FOUND_MESSAGE = (
    "Microsoft can't find an app with this ID that allows personal Microsoft accounts. "
    "Check the Application (client) ID, and that the app's account types include "
    "personal Microsoft accounts."
)
SECRET_WRONG_MESSAGE = (
    "Microsoft found the app but didn't accept the secret. Copy the secret's Value column "
    "(not the Secret ID), or make a new secret if this one has expired."
)
CHECK_UNSURE_MESSAGE = "Microsoft didn't give a clear answer. Please try again in a minute."


async def check_app(client_id: str, secret: str) -> None:
    """Ask Microsoft whether this app ID and secret belong together.

    There is no sign-in yet, so we send a made-up Outlook-style sign-in code. Microsoft checks
    the app and secret first: when both are right the only complaint left is the made-up code.
    (A code in another shape is refused as "malformed" before the app is even looked at.)
    """
    body = {
        "client_id": client_id.strip(),
        "client_secret": secret.strip(),
        "grant_type": "authorization_code",
        "code": "M.C5_BAY.2.U." + secrets.token_urlsafe(40),
        "redirect_uri": redirect_uri(),
        "scope": SCOPES,
    }
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            resp = await client.post(TOKEN_URL, data=body)
        data = resp.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise mail.MailboxError("Can't reach Microsoft right now. Try again in a minute.") from exc
    if not isinstance(data, dict):
        raise mail.MailboxError(CHECK_UNSURE_MESSAGE)
    error = str(data.get("error") or "")
    codes = {int(c) for c in data.get("error_codes") or [] if str(c).isdigit()}
    if error == "unauthorized_client" or 700016 in codes:
        raise mail.MailboxError(APP_NOT_FOUND_MESSAGE)
    if error == "invalid_client":
        raise mail.MailboxError(SECRET_WRONG_MESSAGE)
    if error == "invalid_grant" and 9002313 not in codes:
        return  # only the made-up code was refused: the app and secret are right
    raise mail.MailboxError(CHECK_UNSURE_MESSAGE)


async def save_app(db: AsyncSession, client_id: str, secret: str) -> None:
    await clear_app(db)
    db.add(AppSetting(key=KEY_CLIENT_ID, value=client_id.strip()))
    db.add(AppSetting(key=KEY_SECRET, value=mail.encrypt_password(secret.strip())))
    await db.commit()


async def clear_app(db: AsyncSession) -> None:
    await db.execute(delete(AppSetting).where(AppSetting.key.in_([KEY_CLIENT_ID, KEY_SECRET])))
    await db.commit()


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


def authorize_url(state: str, client_id: str) -> str:
    params = {
        "client_id": client_id,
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


async def _token_request(form: dict[str, str], creds: AppCredentials) -> dict[str, Any]:
    body = {"client_id": creds.client_id, "client_secret": creds.secret, **form}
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
        if data.get("error") in ("invalid_client", "unauthorized_client"):
            raise mail.MailboxError(APP_WRONG_MESSAGE)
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


async def exchange_code(code: str, db: AsyncSession) -> Tokens:
    """Swap the code Microsoft sent back for keys, and learn which mailbox signed in."""
    creds = await credentials(db)
    if creds is None:
        raise mail.MailboxError("Outlook sign-in isn't set up on this server.")
    data = await _token_request(
        {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri(),
            "scope": SCOPES,
        },
        creds,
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
    address: str, es: dict[str, Any], db: AsyncSession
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
    creds = await credentials(db)
    if creds is None:
        raise mail.MailboxError("Outlook sign-in isn't set up on this server.")
    refresh = mail.decrypt_password(str(es.get("refresh_enc") or ""))
    data = await _token_request(
        {"grant_type": "refresh_token", "refresh_token": refresh, "scope": SCOPES}, creds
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
