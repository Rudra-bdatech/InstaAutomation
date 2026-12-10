"""Project settings → Email: connect the brand's support mailbox (admins only)."""

import re
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_project
from app.core.database import get_db
from app.models.project import Project
from app.services import email_channel as mail
from app.services.email_inbox import mailbox_connected

router = APIRouter(prefix="/api/email", tags=["email"])

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_HOST = re.compile(r"^[A-Za-z0-9.-]{3,253}$")


def _view(project: Project) -> dict[str, Any]:
    es = project.email_settings or {}
    return {
        "connected": mailbox_connected(project),
        "address": project.email_address or "",
        "provider": es.get("provider") or "gmail",
        "username": es.get("username") or "",
        "imap_host": es.get("imap_host") or "",
        "imap_port": es.get("imap_port") or 993,
        "smtp_host": es.get("smtp_host") or "",
        "smtp_port": es.get("smtp_port") or 465,
        "folder": es.get("folder") or mail.DEFAULT_FOLDER,
        "bot_enabled": bool(es.get("bot_enabled")),
        "from_name": es.get("from_name") or "",
        "signature": es.get("signature") or "",
        "status": es.get("status") or ("connected" if mailbox_connected(project) else "off"),
        "error": es.get("error") or "",
        "checked_at_ms": es.get("checked_at_ms"),
        "providers": [
            {"id": key, "label": p["label"]} for key, p in mail.PROVIDERS.items()
        ] + [{"id": "custom", "label": "Other (enter servers)"}],
    }


def clean_signature(text: str) -> str:
    """Trim the signature and each of its lines (blank lines inside are kept)."""
    return "\n".join(line.rstrip() for line in text.strip().splitlines())


class EmailSettingsIn(BaseModel):
    address: str = Field(max_length=254)
    provider: str = Field(default="gmail", max_length=20)
    password: str | None = Field(default=None, max_length=200)
    username: str | None = Field(default=None, max_length=254)
    imap_host: str | None = Field(default=None, max_length=253)
    imap_port: int | None = Field(default=None, ge=1, le=65535)
    smtp_host: str | None = Field(default=None, max_length=253)
    smtp_port: int | None = Field(default=None, ge=1, le=65535)
    folder: str = Field(default=mail.DEFAULT_FOLDER, max_length=120)
    bot_enabled: bool = False
    from_name: str = Field(default="", max_length=80)
    signature: str = Field(default="", max_length=mail.MAX_SIGNATURE)


@router.get("/settings")
async def get_email_settings(project: Project = Depends(get_project)) -> dict[str, Any]:
    return _view(project)


@router.put("/settings")
async def save_email_settings(
    body: EmailSettingsIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Connect (or update) the mailbox. A login test runs before anything is saved."""
    address = body.address.strip().lower()
    if not _EMAIL.match(address):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter a valid email address.")
    folder = " ".join(body.folder.split()) or mail.DEFAULT_FOLDER
    if body.provider in mail.PROVIDERS:
        preset = mail.PROVIDERS[body.provider]
        imap_host, imap_port = preset["imap"]
        smtp_host, smtp_port = preset["smtp"]
    elif body.provider == "custom":
        imap_host, smtp_host = (body.imap_host or "").strip(), (body.smtp_host or "").strip()
        if not _HOST.match(imap_host) or not _HOST.match(smtp_host):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter the IMAP and SMTP servers.")
        imap_port, smtp_port = body.imap_port or 993, body.smtp_port or 465
    else:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Unknown email provider.")

    other = await db.scalar(
        select(Project.id).where(Project.email_address == address, Project.id != project.id)
    )
    if other is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This mailbox is already connected to another project."
        )

    old = dict(project.email_settings or {})
    same_mailbox = (
        project.email_address == address
        and old.get("imap_host") == imap_host
        and old.get("folder") == folder
        and old.get("password_enc")
    )
    password_enc = mail.encrypt_password(body.password) if body.password else (
        old.get("password_enc") if same_mailbox or project.email_address == address else None
    )
    if not password_enc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter the mailbox's app password.")

    new = {
        **old,
        "provider": body.provider,
        "username": (body.username or "").strip() or address,
        "imap_host": imap_host,
        "imap_port": imap_port,
        "smtp_host": smtp_host,
        "smtp_port": smtp_port,
        "folder": folder,
        "bot_enabled": body.bot_enabled,
        "from_name": " ".join(body.from_name.split()),
        "signature": clean_signature(body.signature),
        "password_enc": password_enc,
    }
    # Only the bot switch, sender name or signature changed: no need to log in again.
    needs_test = not (
        same_mailbox
        and not body.password
        and old.get("username") == new["username"]
        and old.get("status") == "connected"
    )
    if needs_test:
        try:
            validity, uidnext = await mail.check_connection(
                mail.config_from_settings(address, new)
            )
        except mail.MailboxError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        if not same_mailbox or old.get("uidvalidity") != validity:
            # Start from now: emails already in the label are not imported.
            new["uidvalidity"] = validity
            new["last_uid"] = max(0, uidnext - 1)
        new["status"] = "connected"
        new["error"] = ""
        new["checked_at_ms"] = int(time.time() * 1000)
        new.setdefault("connected_at_ms", int(time.time() * 1000))
    project.email_address = address
    project.email_settings = new
    await db.commit()
    return _view(project)


@router.delete("/settings")
async def disconnect_email(
    project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Forget the mailbox and its password. Past email conversations stay in the Inbox."""
    project.email_address = None
    project.email_settings = {}
    await db.commit()
    return _view(project)
