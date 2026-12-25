"""The main admin's recovery email. That account has no teammate row, so its address is kept in
the settings. Once it is set, changing the password, this address, or setting up the phone code
needs a code sent there: knowing the password isn't enough.
"""

import hashlib
import hmac
import logging
import secrets

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import get_redis
from app.models.setting import AppSetting

logger = logging.getLogger(__name__)

EMAIL_KEY = "admin_recovery_email"  # same key app/cli.py clears
CODE_SECONDS = 10 * 60
MAX_TRIES = 5  # wrong codes before a new one is needed
MAX_SENDS = 6  # per purpose, in 15 minutes


async def get_email(db: AsyncSession) -> str:
    return await db.scalar(select(AppSetting.value).where(AppSetting.key == EMAIL_KEY)) or ""


async def save_email(db: AsyncSession, email: str) -> None:
    row = await db.scalar(select(AppSetting).where(AppSetting.key == EMAIL_KEY))
    if row is None:
        db.add(AppSetting(key=EMAIL_KEY, value=email))
    else:
        row.value = email
    await db.commit()


def masked(email: str) -> str:
    """ru•••@example.com: enough to recognise it, for a screen others may see."""
    name, _, domain = email.partition("@")
    return f"{name[:2] if len(name) > 3 else name[:1]}•••@{domain}" if domain else ""


def _key(purpose: str) -> str:
    return f"instaflow:admin-mail-code:{purpose}"


def _print(purpose: str, email: str, code: str) -> str:
    """Only this is kept. It includes the address, so a code fits only where it was sent."""
    key = get_settings().SESSION_SECRET.encode()
    text = f"mail-code:{purpose}:{email}:{code}"
    return hmac.new(key, text.encode(), hashlib.sha256).hexdigest()


async def may_send(purpose: str) -> bool:
    r = get_redis()
    key = f"{_key(purpose)}:sends"
    count = int(await r.incr(key))
    if count == 1:
        await r.expire(key, 15 * 60)
    return count <= MAX_SENDS


async def new_code(purpose: str, email: str) -> str:
    """A fresh code; an earlier one for the same purpose stops working."""
    code = f"{secrets.randbelow(1_000_000):06d}"
    r = get_redis()
    await r.delete(f"{_key(purpose)}:tries")
    await r.set(_key(purpose), _print(purpose, email, code), ex=CODE_SECONDS)
    return code


async def check_codes(*wanted: tuple[str, str, str]) -> bool:
    """Whether every (purpose, address, typed code) is right. They work once, all together."""
    r = get_redis()
    good = True
    for purpose, email, typed in wanted:
        tries = int(await r.incr(f"{_key(purpose)}:tries"))
        await r.expire(f"{_key(purpose)}:tries", CODE_SECONDS)
        saved = await r.get(_key(purpose)) if tries <= MAX_TRIES else None
        code = "".join(c for c in typed if c.isdigit())
        if not saved or not hmac.compare_digest(saved, _print(purpose, email, code)):
            good = False
    if not good:
        return False
    # Whoever deletes them first wins: two requests at once can't both use a code.
    return int(await r.delete(*(_key(p) for p, _, _ in wanted))) == len(wanted)
