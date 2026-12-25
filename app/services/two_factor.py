"""The phone code at sign-in (TOTP, as Google Authenticator and others make), plus one-time
backup codes for a lost phone. No outside service: the phone and we do the same sum."""

import base64
import hashlib
import hmac
import json
import secrets
import struct
import time
from dataclasses import dataclass, field
from urllib.parse import quote

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.crypto import decrypt, encrypt
from app.core.redis import get_redis
from app.models.setting import AppSetting
from app.models.team import TeamUser

ADMIN_KEY = "admin_two_factor"  # same key app/cli.py clears
STEP_SECONDS = 30
BACKUP_CODES = 8
_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # nothing that looks alike


@dataclass
class TwoFactor:
    secret: str = ""
    enabled: bool = False
    backup: list[str] = field(default_factory=list)  # fingerprints, never the codes


async def load(db: AsyncSession, uid: int | None) -> TwoFactor:
    if uid is None:  # the main admin has no account row
        raw = await db.scalar(select(AppSetting.value).where(AppSetting.key == ADMIN_KEY))
        data = json.loads(raw) if raw else {}
        secret, enabled, backup = data.get("secret"), data.get("enabled"), data.get("backup")
    else:
        user = await db.get(TeamUser, uid)
        if user is None:
            return TwoFactor()
        secret, enabled, backup = user.totp_secret, user.totp_enabled, user.totp_backup
    # With a key we can't read any more, `enabled` stays on: it must never open by itself.
    return TwoFactor(decrypt(secret) or "" if secret else "", bool(enabled), list(backup or []))


async def save(db: AsyncSession, uid: int | None, tf: TwoFactor) -> None:
    secret = encrypt(tf.secret) if tf.secret else None
    if uid is None:
        value = json.dumps({"secret": secret, "enabled": tf.enabled, "backup": tf.backup})
        row = await db.scalar(select(AppSetting).where(AppSetting.key == ADMIN_KEY))
        if row is None:
            db.add(AppSetting(key=ADMIN_KEY, value=value))
        else:
            row.value = value
    else:
        user = await db.get(TeamUser, uid)
        if user is None:
            return
        user.totp_secret, user.totp_enabled, user.totp_backup = secret, tf.enabled, tf.backup
    await db.commit()


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode()


def setup_uri(username: str, secret: str) -> str:
    app = get_settings().APP_NAME
    return f"otpauth://totp/{quote(app)}:{quote(username)}?secret={secret}&issuer={quote(app)}"


def code_at(secret: str, step: int) -> str:
    digest = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    at = digest[-1] & 15
    number = struct.unpack(">I", digest[at : at + 4])[0] & 0x7FFFFFFF
    return f"{number % 1_000_000:06d}"


def _clean(code: str) -> str:
    return "".join(c for c in code.lower() if c.isalnum())


def _fingerprint(code: str, secret: str = "") -> str:
    key = (secret or get_settings().SESSION_SECRET).encode()
    return hmac.new(key, b"backup:" + _clean(code).encode(), hashlib.sha256).hexdigest()


def make_backup_codes() -> tuple[list[str], list[str]]:
    """The codes to show once, and the fingerprints to keep."""
    codes = ["".join(secrets.choice(_ALPHABET) for _ in range(10)) for _ in range(BACKUP_CODES)]
    shown = [f"{c[:5]}-{c[5:]}" for c in codes]
    return shown, [_fingerprint(c) for c in shown]


async def check(uid: int | None, tf: TwoFactor, code: str) -> str | None:
    """"app" or "backup" when the code is right (a backup code is removed from `tf`, so save
    it), else None. A code from the phone works once."""
    typed = _clean(code)
    if tf.secret and len(typed) == 6 and typed.isdigit():
        now = int(time.time()) // STEP_SECONDS
        for step in (now, now - 1, now + 1):  # phones' clocks are a little off
            if hmac.compare_digest(code_at(tf.secret, step), typed):
                key = f"instaflow:2fa:used:{uid if uid is not None else 'admin'}:{step}"
                return "app" if await get_redis().set(key, "1", nx=True, ex=120) else None
        return None
    if len(typed) == 10:
        old = get_settings().SESSION_SECRET_OLD
        mine = [_fingerprint(typed), *([_fingerprint(typed, old)] if old else [])]
        for saved in tf.backup:
            if any(hmac.compare_digest(saved, m) for m in mine):
                tf.backup.remove(saved)
                return "backup"
    return None
