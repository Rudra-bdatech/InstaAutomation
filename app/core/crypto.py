"""Encryption for login details kept in the database (mailbox passwords, Instagram keys,
phone-code secrets).

The key comes from SESSION_SECRET. When that is changed, put the old value in
SESSION_SECRET_OLD: what was saved with it can still be read, and new saves use the new one.
"""

import base64
import hashlib
from typing import Any

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from sqlalchemy import Text
from sqlalchemy.types import TypeDecorator

from app.core.config import get_settings

PREFIX = "enc:"


def _key(secret: str) -> Fernet:
    digest = hashlib.sha256(b"helpassist-mailbox:" + secret.encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def _box() -> MultiFernet:
    s = get_settings()
    return MultiFernet([_key(x) for x in (s.SESSION_SECRET, s.SESSION_SECRET_OLD) if x])


def encrypt(text: str) -> str:
    return _box().encrypt(text.encode()).decode()


def decrypt(token: str) -> str | None:
    """The saved text, or None when it was saved with a key we no longer have."""
    try:
        return _box().decrypt(token.encode()).decode()
    except (InvalidToken, ValueError):
        return None


class EncryptedText(TypeDecorator[str]):
    """A text column that is encrypted in the database and plain in the code."""

    impl = Text
    cache_ok = True

    def process_bind_param(self, value: str | None, dialect: Any) -> str | None:
        return PREFIX + encrypt(value) if value else value

    def process_result_value(self, value: str | None, dialect: Any) -> str | None:
        if value and value.startswith(PREFIX):
            return decrypt(value.removeprefix(PREFIX)) or ""  # unreadable = not connected
        return value
