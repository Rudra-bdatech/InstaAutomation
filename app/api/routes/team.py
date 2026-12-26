"""Admin-only management of teammate (agent) accounts and project assignments."""

import logging
import secrets
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin
from app.core.config import get_settings
from app.core.database import get_db
from app.core.live import tell_after_commit
from app.core.security import hash_password
from app.models.handover import HandedOver
from app.models.notification import Notification
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser
from app.services.account_email import send_invite, send_reset
from app.services.audit import audit_note, audited
from app.services.email import domain_accepts_mail, email_configured
from app.services.tickets import EMAIL_RE

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/team", tags=["team"])


class TeamCreate(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    display_name: str = Field(min_length=1, max_length=128)
    # Leave the password out to email the teammate an invite instead.
    password: str | None = Field(default=None, min_length=8, max_length=128)
    email: str | None = Field(default=None, max_length=254)
    avatar_url: str | None = Field(default=None, max_length=1024)
    project_ids: list[int] = Field(default_factory=list)
    # Per project: "all" chats (default), only "teams" chats, or its "manager". Keys: project ids.
    project_scopes: dict[int, Literal["all", "teams", "manager"]] = Field(default_factory=dict)
    is_admin: bool = False


class TeamUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=128)
    password: str | None = Field(default=None, min_length=8, max_length=128)
    email: str | None = Field(default=None, max_length=254)
    avatar_url: str | None = Field(default=None, max_length=1024)
    is_active: bool | None = None
    project_ids: list[int] | None = None
    project_scopes: dict[int, Literal["all", "teams", "manager"]] | None = None
    is_admin: bool | None = None


def _bad(detail: str, code: int = status.HTTP_400_BAD_REQUEST) -> HTTPException:
    return HTTPException(status_code=code, detail=detail)


def clean_avatar_url(raw: str | None) -> str | None:
    """A photo link must be a web address or a path on this site (no javascript:, data: …)."""
    url = (raw or "").strip()
    if not url:
        return None
    low = url.lower()
    if low.startswith(("https://", "http://", "/")) and not low.startswith("//"):
        return url
    raise _bad("Avatar URL must start with https://, http://, or /.")


async def _clean_email(db: AsyncSession, raw: str, user_id: int | None = None) -> str | None:
    email = raw.strip().lower()
    if not email:
        return None
    if not EMAIL_RE.match(email):
        raise _bad("Please enter a valid email.")
    clash = await db.scalar(select(TeamUser).where(TeamUser.email == email))
    if clash is not None and clash.id != user_id:
        raise _bad(f"That email is already used by @{clash.username}.", status.HTTP_409_CONFLICT)
    return email


async def _require_sendable(email: str) -> None:
    if not email_configured():
        raise _bad("Email sending isn't set up on this server, so set a password instead.")
    if not await domain_accepts_mail(email):
        raise _bad("That email's domain doesn't accept mail. Check the address.")


async def _valid_project_ids(db: AsyncSession, ids: list[int]) -> list[int]:
    unique = list(dict.fromkeys(ids))
    if not unique:
        return []
    found = set((await db.scalars(select(Project.id).where(Project.id.in_(unique)))).all())
    return [pid for pid in unique if pid in found]


async def _member_out(db: AsyncSession, user: TeamUser) -> dict[str, Any]:
    rows = (
        await db.scalars(
            select(ProjectMember)
            .where(ProjectMember.user_id == user.id)
            .order_by(ProjectMember.project_id)
        )
    ).all()
    pids = [m.project_id for m in rows]
    return {
        "id": user.id,
        "username": user.username,
        "display_name": user.display_name,
        "avatar_url": user.avatar_url,
        "is_active": user.is_active,
        "is_admin": user.is_admin,
        "email": user.email,
        "invite_pending": user.invite_pending,
        "two_factor": user.totp_enabled,
        "project_ids": pids,
        "project_scopes": {str(m.project_id): m.scope for m in rows},
    }


@router.get("")
async def list_team(
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, Any] = Depends(get_current_admin),
) -> list[dict[str, Any]]:
    users = (await db.scalars(select(TeamUser).order_by(TeamUser.id))).all()
    members = (await db.scalars(select(ProjectMember).order_by(ProjectMember.project_id))).all()
    by_user: dict[int, list[int]] = {}
    scopes: dict[int, dict[str, str]] = {}
    for m in members:
        by_user.setdefault(m.user_id, []).append(m.project_id)
        scopes.setdefault(m.user_id, {})[str(m.project_id)] = m.scope
    return [
        {
            "id": u.id,
            "username": u.username,
            "display_name": u.display_name,
            "avatar_url": u.avatar_url,
            "is_active": u.is_active,
            "is_admin": u.is_admin,
            "email": u.email,
            "invite_pending": u.invite_pending,
            "two_factor": u.totp_enabled,
            "project_ids": by_user.get(u.id, []),
            "project_scopes": scopes.get(u.id, {}),
        }
        for u in users
    ]


@router.post(
    "", status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(audited("Added a teammate"))],
)
async def create_teammate(
    body: TeamCreate,
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    uname = body.username.strip()
    if len(uname) < 2:
        raise _bad("Username must be at least 2 characters.")
    dname = body.display_name.strip()
    if not dname:
        raise _bad("Display name cannot be empty.")
    email = await _clean_email(db, body.email or "")
    avatar_url = clean_avatar_url(body.avatar_url)
    invite = not body.password
    if invite:
        if email is None:
            raise _bad("Enter an email to send an invite, or set a password.")
        await _require_sendable(email)
    if uname.lower() == get_settings().ADMIN_USERNAME.lower():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="That username is reserved for the admin account.",
        )
    existing = await db.scalar(
        select(TeamUser).where(func.lower(TeamUser.username) == uname.lower())
    )
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Teammate '{uname}' already exists.",
        )
    user = TeamUser(
        username=uname,
        display_name=dname,
        avatar_url=avatar_url,
        # An invited teammate gets an unguessable placeholder until they pick a password.
        password_hash=hash_password(body.password or secrets.token_urlsafe(32)),
        email=email,
        invite_pending=invite,
        is_active=True,
        is_admin=body.is_admin,
    )
    db.add(user)
    await db.flush()
    # Work handed over by someone who used this username before isn't theirs to take back.
    await db.execute(delete(HandedOver).where(HandedOver.owner == uname))
    for pid in await _valid_project_ids(db, body.project_ids):
        db.add(
            ProjectMember(
                user_id=user.id, project_id=pid, scope=body.project_scopes.get(pid, "all")
            )
        )
    tell_after_commit(db, "team")
    await db.commit()
    await db.refresh(user)
    audit_note(user.display_name)
    out = await _member_out(db, user)
    if invite:
        try:
            await send_invite(user, str(admin["sub"]))
            out["invite_sent"] = True
        except Exception:
            logger.exception("Invite email to teammate %s failed", user.id)
            out["invite_sent"] = False
    return out


@router.patch(
    "/{user_id}",
    dependencies=[Depends(audited("Changed a teammate"))],
)
async def update_teammate(
    user_id: int,
    body: TeamUpdate,
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    user = await db.scalar(select(TeamUser).where(TeamUser.id == user_id))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teammate not found")
    if admin.get("uid") == user.id and (body.is_admin is False or body.is_active is False):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You can't remove your own admin access. Ask another admin.",
        )
    if admin.get("uid") == user.id and body.password is not None:
        # That way asks for the current password; this one would let an open screen be enough.
        raise _bad("To change your own password, click your picture and choose Change password.")
    if body.is_admin is not None:
        user.is_admin = body.is_admin
    if body.display_name is not None:
        dname = body.display_name.strip()
        if not dname:
            raise _bad("Display name cannot be empty.")
        user.display_name = dname
    if body.avatar_url is not None:
        user.avatar_url = clean_avatar_url(body.avatar_url)
    if body.email is not None:
        user.email = await _clean_email(db, body.email, user.id)
    if body.password is not None:
        user.password_hash = hash_password(body.password)
        user.invite_pending = False
    if body.is_active is not None:
        user.is_active = body.is_active
    if body.project_ids is not None:
        # Keep each project's access level unless a new one was sent.
        old = {
            m.project_id: m.scope
            for m in (
                await db.scalars(select(ProjectMember).where(ProjectMember.user_id == user.id))
            ).all()
        }
        given = body.project_scopes or {}
        await db.execute(delete(ProjectMember).where(ProjectMember.user_id == user.id))
        kept = await _valid_project_ids(db, body.project_ids)
        for pid in kept:
            scope = given.get(pid) or old.get(pid) or "all"
            db.add(ProjectMember(user_id=user.id, project_id=pid, scope=scope))
        if not user.is_admin:
            # Their bell shouldn't keep previews of chats in projects they've left.
            await db.execute(
                delete(Notification).where(
                    Notification.username == user.username,
                    Notification.project_id.not_in(kept),
                )
            )
    elif body.project_scopes:
        for m in (
            await db.scalars(select(ProjectMember).where(ProjectMember.user_id == user.id))
        ).all():
            if m.project_id in body.project_scopes:
                m.scope = body.project_scopes[m.project_id]
    # Their own tabs change at once (or sign out), and everyone's Team page follows.
    tell_after_commit(db, "account", [user.username])
    tell_after_commit(db, "team")
    await db.commit()
    audit_note(user.display_name)
    await db.refresh(user)
    return await _member_out(db, user)


@router.post(
    "/{user_id}/send-link",
    dependencies=[Depends(audited("Sent a password link"))],
)
async def send_password_link(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, str]:
    """Email the teammate an invite (if they haven't joined yet) or a password-reset link."""
    user = await db.scalar(select(TeamUser).where(TeamUser.id == user_id))
    if user is None:
        raise _bad("Teammate not found", status.HTTP_404_NOT_FOUND)
    if not user.email:
        raise _bad("Add an email for this teammate first.")
    if not user.is_active:
        raise _bad("This account is disabled. Turn it back on first.")
    await _require_sendable(user.email)
    try:
        if user.invite_pending:
            await send_invite(user, str(admin["sub"]))
        else:
            await send_reset(user)
    except Exception as exc:
        logger.exception("Password link email to teammate %s failed", user.id)
        raise _bad("The email couldn't be sent. Try again in a minute.", 502) from exc
    return {"status": "ok", "kind": "invite" if user.invite_pending else "reset"}


@router.post(
    "/{user_id}/reset-two-factor",
    dependencies=[Depends(audited("Turned off a teammate's phone code"))],
)
async def reset_two_factor(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    """They lost their phone: sign-in asks only for the password until they set it up again."""
    user = await db.scalar(select(TeamUser).where(TeamUser.id == user_id))
    if user is None:
        raise _bad("Teammate not found", status.HTTP_404_NOT_FOUND)
    if admin.get("uid") == user.id:
        raise _bad("To turn off your own phone code, click your picture and choose Phone code.")
    user.totp_secret, user.totp_enabled, user.totp_backup = None, False, None
    await db.commit()
    audit_note(user.display_name)
    return await _member_out(db, user)


@router.delete(
    "/{user_id}", status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(audited("Removed a teammate"))],
)
async def delete_teammate(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> Response:
    user = await db.scalar(select(TeamUser).where(TeamUser.id == user_id))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teammate not found")
    if admin.get("uid") == user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You can't delete your own account. Ask another admin.",
        )
    # A future account with the same username must not inherit these.
    await db.execute(delete(Notification).where(Notification.username == user.username))
    await db.execute(delete(HandedOver).where(HandedOver.owner == user.username))
    audit_note(user.display_name)
    tell_after_commit(db, "account", [user.username])
    tell_after_commit(db, "team")
    await db.delete(user)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
