"""Sign in with Microsoft: connect an Outlook / Microsoft 365 support mailbox to a project.

/auth/microsoft/start sends an admin to Microsoft's sign-in page with a signed, 15-minute state
naming the project. /auth/microsoft/callback checks that state (and that the same admin is still
signed in), swaps Microsoft's code for keys, tests reading and sending, and saves the mailbox.
"""

from typing import Any
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Query, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_project_manager, load_project, require_manager
from app.api.routes.email_settings import mark_connected
from app.core.database import get_db
from app.models.project import Project
from app.services import email_channel as mail
from app.services import microsoft_mail

router = APIRouter(tags=["email"])


def _back(**params: str) -> RedirectResponse:
    return RedirectResponse(
        url=f"/settings/channels?{urlencode(params)}", status_code=status.HTTP_302_FOUND
    )


@router.get("/auth/microsoft/start")
async def microsoft_start(
    project_id: int = Query(...),
    folder: str = Query(default=mail.DEFAULT_FOLDER, max_length=120),
    bot: bool = Query(default=False),
    from_name: str = Query(default="", max_length=80),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_project_manager),
) -> RedirectResponse:
    creds = await microsoft_mail.credentials(db)
    if creds is None:
        return _back(email_error="Outlook sign-in isn't set up on this server yet.")
    project = await load_project(db, project_id)
    folder = " ".join(folder.split()) or mail.DEFAULT_FOLDER
    state = microsoft_mail.make_state(project.id, folder, bot, " ".join(from_name.split()))
    return RedirectResponse(
        microsoft_mail.authorize_url(state, creds.client_id), status_code=status.HTTP_302_FOUND
    )


@router.get("/auth/microsoft/callback")
async def microsoft_callback(
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
    error_description: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_current_user),
) -> RedirectResponse:
    data = microsoft_mail.read_state(state or "")
    if data is None:
        return _back(email_error="The sign-in link expired. Click Sign in with Microsoft again.")
    await require_manager(db, _admin, int(data["pid"]))
    project = await load_project(db, int(data["pid"]))
    if error or not code:
        cancelled = error == "access_denied"
        text = "Microsoft sign-in was cancelled." if cancelled else "Microsoft sign-in failed."
        if error_description and not cancelled:
            text = f"{text} {error_description.splitlines()[0][:200]}"
        return _back(email_error=text)

    try:
        tokens = await microsoft_mail.exchange_code(code, db)
    except mail.MailboxError as exc:
        return _back(email_error=str(exc))
    address = tokens.address

    clash = await db.scalar(
        select(Project.name).where(Project.email_address == address, Project.id != project.id)
    )
    if clash is not None:
        return _back(email_error=f"{address} is already connected to "
            + (f"the project {clash}." if _admin.get("role") == "admin" else "another project."))

    old = dict(project.email_settings or {}) if project.email_address == address else {}
    old.pop("password_enc", None)  # a Microsoft mailbox never keeps an app password
    folder = str(data.get("folder") or mail.DEFAULT_FOLDER)
    new: dict[str, Any] = {
        **old,
        **microsoft_mail.settings_from_tokens(tokens),
        "folder": folder,
        "bot_enabled": bool(data.get("bot")),
        "from_name": str(data.get("name") or old.get("from_name") or ""),
        "signature": str(old.get("signature") or ""),
    }
    try:
        cfg, new = await microsoft_mail.mailbox_config(address, new, db)
        validity, uidnext = await mail.check_connection(cfg)
    except mail.MailboxError as exc:
        return _back(email_error=str(exc))
    mark_connected(new, validity, uidnext, same_folder=bool(old) and folder == old.get("folder"))
    project.email_address = address
    project.email_settings = new
    await db.commit()
    return _back(email_connected=address)
