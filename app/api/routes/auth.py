"""Admin authentication and Meta OAuth login routes."""

import contextlib
import json
import logging
import re
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import httpx
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SESSION_COOKIE_NAME, get_current_admin, get_current_user, load_project
from app.api.routes.team import clean_avatar_url
from app.core.client_ip import client_ip
from app.core.config import DEFAULT_ADMIN_PASSWORD, get_settings
from app.core.crypto import decrypt, encrypt
from app.core.database import get_db
from app.core.redis import end_session, get_redis
from app.core.security import (
    SESSION_MAX_AGE_SECONDS,
    create_oauth_state,
    create_session_token,
    hash_password,
    oauth_state_via,
    password_link_matches,
    read_password_link_token,
    verify_oauth_state,
    verify_password,
    verify_session_token,
)
from app.models.project import Project
from app.models.setting import AppSetting, ErrorLog
from app.models.team import TeamUser
from app.services import recovery, two_factor
from app.services.account_email import (
    MAIN_ADMIN_ID,
    admin_link_secret,
    send_admin_reset,
    send_alert,
    send_code,
    send_reset,
)
from app.services.audit import record
from app.services.email import domain_accepts_mail, email_configured
from app.services.tickets import EMAIL_RE
from app.services.two_factor import TwoFactor

logger = logging.getLogger(__name__)

router = APIRouter(tags=["auth"])


class LoginRequest(BaseModel):
    """Admin console login credentials."""

    username: str = Field(max_length=128)
    password: str = Field(max_length=1024)
    # From the phone app, or a backup code: only for accounts that turned it on.
    code: str = Field(default="", max_length=32)


ADMIN_HASH_KEY = "admin_password_hash"  # same key app/cli.py resets
MAX_FAILED_LOGINS = 5  # per username from one IP, before that IP is locked out of it
MAX_FAILED_LOGINS_PER_IP = 30  # stops one machine guessing across many usernames
# Across all IPs: only a large spread-out attack locks the account itself, so a stranger
# can't keep the real admin out with a few wrong guesses.
MAX_FAILED_LOGINS_PER_USER = 100
LOCKOUT_SECONDS = 15 * 60
_DUMMY_HASH = "$2b$12$C6UzMDM.H6dfI/f/IKcEeO7l2wGHsJmFxHXV8HfI4nRcT6c5Su/hS"


def _fail_limits(uname: str, ip: str) -> tuple[tuple[str, int], ...]:
    user = uname.lower()
    return (
        (f"instaflow:login-fail:user-ip:{user}:{ip}", MAX_FAILED_LOGINS),
        (f"instaflow:login-fail:ip:{ip}", MAX_FAILED_LOGINS_PER_IP),
        (f"instaflow:login-fail:user:{user}", MAX_FAILED_LOGINS_PER_USER),
    )


async def _check_lockout(uname: str, ip: str) -> None:
    r = get_redis()
    for key, limit in _fail_limits(uname, ip):
        if int(await r.get(key) or 0) >= limit:
            wait = max(int(await r.ttl(key)), 60)
            minutes = (wait + 59) // 60
            unit = "minute" if minutes == 1 else "minutes"
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Too many attempts. Try again in {minutes} {unit}.",
            )


async def _record_failure(uname: str, ip: str) -> bool:
    """True when this try was the one that locked the username for this address."""
    r = get_redis()
    counts = []
    for key, _limit in _fail_limits(uname, ip):
        counts.append(int(await r.incr(key)))
        if counts[-1] == 1:
            await r.expire(key, LOCKOUT_SECONDS)
    return counts[0] == MAX_FAILED_LOGINS


# Wrong phone codes for one account, from anywhere. Whoever gets here knows the password, so
# this is stricter than for passwords.
MAX_WRONG_CODES = 10


def _codes_key(uname: str) -> str:
    return f"instaflow:2fa:fail:{uname.lower()}"


async def _phone_code_ok(
    db: AsyncSession, request: Request, uname: str, uid: int | None, tf: TwoFactor, code: str
) -> None:
    """Accept the code, or raise. Wrong ones count towards the same lockout as passwords."""
    r = get_redis()
    if int(await r.get(_codes_key(uname)) or 0) >= MAX_WRONG_CODES:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many wrong codes. Try again in 15 minutes.",
        )
    kind = await two_factor.check(uid, tf, code)
    if kind is None:
        if int(await r.incr(_codes_key(uname))) == 1:
            await r.expire(_codes_key(uname), LOCKOUT_SECONDS)
        if await _record_failure(uname, client_ip(request)):
            await record(db, request, uname, "Locked for 15 minutes", "Too many wrong codes")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="That code isn't right. Type the newest one from your phone.",
        )
    if kind == "backup":
        await two_factor.save(db, uid, tf)
        await record(db, request, uname, "Used a backup code", f"{len(tf.backup)} left")
    await r.delete(_codes_key(uname))


async def _admin_password_ok(db: AsyncSession, password: str) -> bool:
    """Check the main admin's password, kept hashed in the database.

    The first successful sign-in with the password from the environment saves its hash; from
    then on only the database copy counts, so the environment variable can be removed.
    """
    row = await db.scalar(select(AppSetting).where(AppSetting.key == ADMIN_HASH_KEY))
    if row is not None and row.value:
        return verify_password(password, row.value)
    settings = get_settings()
    env_password = settings.ADMIN_PASSWORD
    if settings.is_public and env_password == DEFAULT_ADMIN_PASSWORD:
        return False  # the well-known default never opens a live site
    if not env_password or not verify_password(password, env_password):
        return False
    db.add(AppSetting(key=ADMIN_HASH_KEY, value=hash_password(password)))
    await db.commit()
    return True


@router.post("/api/auth/login")
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Authenticate admin or teammate and issue HTTP-only signed session cookie."""
    settings = get_settings()
    uname = body.username.strip()
    ip = client_ip(request)
    await _check_lockout(uname, ip)
    role = "admin"
    user_id: int | None = None
    password_hash: str | None = None

    if uname == settings.ADMIN_USERNAME and await _admin_password_ok(db, body.password):
        row = await db.scalar(select(AppSetting).where(AppSetting.key == ADMIN_HASH_KEY))
        password_hash = row.value if row is not None else None
    else:
        member = await db.scalar(
            select(TeamUser).where(TeamUser.username == uname, TeamUser.is_active.is_(True))
        )
        # Check a dummy hash for unknown usernames so both cases take the same time.
        stored = member.password_hash if member is not None else _DUMMY_HASH
        if not verify_password(body.password, stored) or member is None:
            if await _record_failure(uname, ip):
                await record(
                    db, request, uname, "Locked for 15 minutes", "Too many wrong passwords"
                )
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid username or password",
            )
        role = "admin" if member.is_admin else "agent"
        user_id = member.id
        password_hash = member.password_hash

    tf = await two_factor.load(db, user_id)
    if tf.enabled:
        if not body.code.strip():
            return {"status": "code"}  # the password is right: now ask for the phone code
        await _phone_code_ok(db, request, uname, user_id, tf, body.code)

    await get_redis().delete(_fail_limits(uname, ip)[0][0])
    _set_session_cookie(response, uname, role, user_id, password_hash)
    await record(db, request, uname, "Signed in")
    return {"status": "ok", "username": uname, "role": role}


def _set_session_cookie(
    response: Response, uname: str, role: str, user_id: int | None, password_hash: str | None
) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=create_session_token(uname, role=role, user_id=user_id, password_hash=password_hash),
        httponly=True,
        samesite="lax",
        secure=get_settings().is_public,
        max_age=60 * 60 * 24 * 7,
    )


@router.post("/api/auth/logout")
async def logout(
    request: Request, response: Response, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """End this sign-in for good: a copy of the cookie stops working too."""
    token = request.cookies.get(SESSION_COOKIE_NAME)
    payload = verify_session_token(token) if token else None
    if token and payload:
        with contextlib.suppress(HTTPException):  # already ended or changed: nothing to record
            user = await get_current_user(token, db)
            await end_session(token, SESSION_MAX_AGE_SECONDS)
            await record(db, request, str(user["sub"]), "Signed out")
    response.delete_cookie(key=SESSION_COOKIE_NAME)
    return {"status": "ok"}


# ---- the main admin's recovery email ----


async def _save_admin_hash(db: AsyncSession, new_hash: str) -> None:
    row = await db.scalar(select(AppSetting).where(AppSetting.key == ADMIN_HASH_KEY))
    if row is None:
        db.add(AppSetting(key=ADMIN_HASH_KEY, value=new_hash))
    else:
        row.value = new_hash
    await db.commit()


async def _alert_admin(db: AsyncSession, request: Request, what: str, to: str = "") -> None:
    """Tell the owner by email. The change is already made, so a failure is only logged."""
    try:
        if email_configured() and (email := to or await recovery.get_email(db)):
            await send_alert(email, what, client_ip(request))
    except Exception:
        logger.exception("Telling the admin about %r failed", what)


async def _mail_code(purpose: str, email: str, reason: str) -> None:
    if not email_configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="This server can't send emails yet, so the code can't be sent.",
        )
    if not await recovery.may_send(purpose):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many codes sent. Try again in 15 minutes.",
        )
    try:
        await send_code(email, await recovery.new_code(purpose, email), reason)
    except Exception as exc:
        logger.exception("Sending the admin a code failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="The email couldn't be sent. Try again in a minute.",
        ) from exc


WRONG_MAIL_CODE = "That code isn't right, or it expired. Check the newest email, or start again."


async def _mail_code_step(
    db: AsyncSession, purpose: str, code: str, reason: str
) -> dict[str, str] | None:
    """Main admin with a recovery email: first call sends the code and says so, the next one
    checks it. None = go ahead."""
    email = await recovery.get_email(db)
    if not email:
        return None
    if not code.strip():
        await _mail_code(purpose, email, reason)
        return {"status": "email_code", "to": recovery.masked(email)}
    if not await recovery.check_codes((purpose, email, code)):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=WRONG_MAIL_CODE)
    return None


async def _main_admin(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    if user.get("uid") is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Only for the main admin account."
        )
    return user


def _new_email_key() -> str:
    return "instaflow:admin-mail-code:new-address"


class RecoveryEmail(BaseModel):
    password: str = Field(min_length=1, max_length=1024)
    email: str = Field(min_length=3, max_length=254)


class RecoveryConfirm(BaseModel):
    code: str = Field(min_length=6, max_length=16)
    old_code: str = Field(default="", max_length=16)


@router.get("/api/auth/recovery-email")
async def recovery_email_state(
    _user: dict[str, Any] = Depends(_main_admin), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return {
        "email": recovery.masked(await recovery.get_email(db)),
        "can_send": email_configured(),
    }


@router.post("/api/auth/recovery-email")
async def set_recovery_email(
    body: RecoveryEmail,
    request: Request,
    user: dict[str, Any] = Depends(_main_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Send a code to the new address, and one to the present address if there is one: only
    someone who can open both may move it."""
    await _check_own_password(db, request, user, body.password)
    email, old = body.email.strip().lower(), await recovery.get_email(db)
    if not EMAIL_RE.match(email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Please enter a valid email."
        )
    if email == old:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="That's already your recovery email."
        )
    if email_configured() and not await domain_accepts_mail(email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="That email's domain doesn't accept mail. Check the address.",
        )
    if old:
        await _mail_code("move-from", old, f"replace your recovery email with {email}")
    await _mail_code("move-to", email, "make this the recovery email of the admin account")
    await get_redis().set(_new_email_key(), email, ex=recovery.CODE_SECONDS)
    return {"to": recovery.masked(email), "old": recovery.masked(old)}


@router.post("/api/auth/recovery-email/confirm")
async def confirm_recovery_email(
    body: RecoveryConfirm,
    request: Request,
    user: dict[str, Any] = Depends(_main_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    email, old = await get_redis().get(_new_email_key()), await recovery.get_email(db)
    wanted = [("move-to", email or "", body.code)]
    if old:
        wanted.append(("move-from", old, body.old_code))
    if not await recovery.check_codes(*wanted) or not email:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=WRONG_MAIL_CODE)
    await recovery.save_email(db, email)
    await get_redis().delete(_new_email_key())
    shown = recovery.masked(email)
    await record(db, request, str(user["sub"]), "Set the recovery email", shown)
    if old:
        await _alert_admin(db, request, f"The recovery email was changed to {shown}", to=old)
    return {"email": shown}


class PasswordChange(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)
    # Main admin with a recovery email: the code sent there.
    email_code: str = Field(default="", max_length=16)


@router.post("/api/auth/password")
async def change_password(
    body: PasswordChange,
    request: Request,
    response: Response,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Change your own password (the main admin's is kept hashed in the database)."""
    username = str(user["sub"])
    ip = client_ip(request)
    await _check_lockout(username, ip)
    uid = user.get("uid")
    if uid is None:
        ok = await _admin_password_ok(db, body.current_password)
        member = None
    else:
        member = await db.scalar(select(TeamUser).where(TeamUser.id == uid))
        ok = member is not None and verify_password(body.current_password, member.password_hash)
    if not ok:
        await _record_failure(username, ip)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Your current password isn't right."
        )
    if body.new_password == body.current_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Pick a new password that's different from the current one.",
        )
    if member is None and (
        asked := await _mail_code_step(db, "password", body.email_code, "change the password")
    ):
        return asked
    new_hash = hash_password(body.new_password)
    if member is not None:
        member.password_hash = new_hash
        await db.commit()
    else:
        await _save_admin_hash(db, new_hash)
        await _alert_admin(db, request, "The password was changed")
    await record(db, request, username, "Changed their password")
    # Every other device is now signed out; keep this one signed in with the new password.
    _set_session_cookie(response, username, str(user["role"]), uid, new_hash)
    return {"status": "ok"}


# ---- the phone code at sign-in ----

SETUP_SECONDS = 15 * 60


class PasswordCheck(BaseModel):
    password: str = Field(min_length=1, max_length=1024)


class CodeCheck(BaseModel):
    code: str = Field(min_length=6, max_length=32)


class SetUp(PasswordCheck):
    email_code: str = Field(default="", max_length=16)


class TurnOff(PasswordCheck, CodeCheck):
    pass


async def _check_own_password(
    db: AsyncSession, request: Request, user: dict[str, Any], password: str
) -> None:
    username, ip = str(user["sub"]), client_ip(request)
    await _check_lockout(username, ip)
    uid = user.get("uid")
    if uid is None:
        ok = await _admin_password_ok(db, password)
    else:
        member = await db.get(TeamUser, uid)
        ok = member is not None and verify_password(password, member.password_hash)
    if not ok:
        await _record_failure(username, ip)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Your password isn't right."
        )


def _setup_key(user: dict[str, Any]) -> str:
    return f"instaflow:2fa:setup:{user['uid'] if user.get('uid') is not None else 'admin'}"


@router.get("/api/auth/two-factor")
async def two_factor_state(
    user: dict[str, Any] = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    tf = await two_factor.load(db, user.get("uid"))
    return {"enabled": tf.enabled, "backup_left": len(tf.backup) if tf.enabled else 0}


@router.post("/api/auth/two-factor/setup")
async def two_factor_setup(
    body: SetUp,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """The key to add to the phone app. Nothing changes until a first code proves it works."""
    await _check_own_password(db, request, user, body.password)
    if (await two_factor.load(db, user.get("uid"))).enabled:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="It's already on.")
    if user.get("uid") is None and (
        asked := await _mail_code_step(db, "phone", body.email_code, "set up the phone code")
    ):
        return asked
    secret = two_factor.new_secret()
    await get_redis().set(_setup_key(user), encrypt(secret), ex=SETUP_SECONDS)
    return {"secret": secret, "uri": two_factor.setup_uri(str(user["sub"]), secret)}


@router.post("/api/auth/two-factor/enable")
async def two_factor_enable(
    body: CodeCheck,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, list[str]]:
    """The phone's first code: turns it on and gives the backup codes, shown only now."""
    uid, username = user.get("uid"), str(user["sub"])
    saved = await get_redis().get(_setup_key(user))
    secret = decrypt(saved) if saved else None
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="That took too long. Start again."
        )
    if (await two_factor.load(db, uid)).enabled:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="It's already on.")
    await _phone_code_ok(db, request, username, uid, TwoFactor(secret), body.code)
    codes, prints = two_factor.make_backup_codes()
    await two_factor.save(db, uid, TwoFactor(secret, True, prints))
    await get_redis().delete(_setup_key(user))
    await record(db, request, username, "Turned on the phone code")
    if uid is None:
        await _alert_admin(db, request, "The phone code at sign-in was turned on")
    return {"backup_codes": codes}


@router.post("/api/auth/two-factor/backup-codes")
async def two_factor_new_backup_codes(
    body: CodeCheck,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, list[str]]:
    """Eight new backup codes; the old ones stop working."""
    uid, username = user.get("uid"), str(user["sub"])
    tf = await two_factor.load(db, uid)
    if not tf.enabled:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="It's not on.")
    await _phone_code_ok(db, request, username, uid, tf, body.code)
    codes, tf.backup = two_factor.make_backup_codes()
    await two_factor.save(db, uid, tf)
    await record(db, request, username, "Made new backup codes")
    return {"backup_codes": codes}


@router.post("/api/auth/two-factor/disable")
async def two_factor_disable(
    body: TurnOff,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Needs the password and a code, so a borrowed computer isn't enough to turn it off."""
    uid, username = user.get("uid"), str(user["sub"])
    await _check_own_password(db, request, user, body.password)
    tf = await two_factor.load(db, uid)
    if tf.enabled:
        await _phone_code_ok(db, request, username, uid, tf, body.code)
        await two_factor.save(db, uid, TwoFactor())
        await record(db, request, username, "Turned off the phone code")
        if uid is None:
            await _alert_admin(db, request, "The phone code at sign-in was turned off")
    return {"status": "ok"}


FORGOT_LIMIT_PER_IP = 10
FORGOT_LIMIT_PER_ACCOUNT = 3
LINK_INVALID = "This link has expired or was already used. Ask for a new one."


class ForgotRequest(BaseModel):
    login: str = Field(min_length=1, max_length=254)


async def _under_limit(key: str, limit: int) -> bool:
    r = get_redis()
    count = int(await r.incr(key))
    if count == 1:
        await r.expire(key, LOCKOUT_SECONDS)
    return count <= limit


async def _send_reset_quietly(user: TeamUser) -> None:
    try:
        if await domain_accepts_mail(user.email or ""):
            await send_reset(user)
    except Exception:
        logger.exception("Password reset email to teammate %s failed", user.id)


async def _send_admin_reset_quietly(email: str, password_hash: str) -> None:
    try:
        await send_admin_reset(email, password_hash)
    except Exception:
        logger.exception("Password reset email to the main admin failed")


@router.post("/api/auth/forgot")
async def forgot_password(
    body: ForgotRequest,
    request: Request,
    background: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Email a reset link. Always answers the same way, so it can't reveal who has an account."""
    if not email_configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Password reset by email isn't set up. Ask your admin to reset it.",
        )
    login = body.login.strip()
    if not await _under_limit(f"instaflow:forgot:ip:{client_ip(request)}", FORGOT_LIMIT_PER_IP):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many requests. Try again in 15 minutes.",
        )
    admin_email = await recovery.get_email(db)
    if admin_email and (
        login == get_settings().ADMIN_USERNAME or login.lower() == admin_email
    ):
        saved = await db.scalar(select(AppSetting.value).where(AppSetting.key == ADMIN_HASH_KEY))
        if saved and await _under_limit("instaflow:forgot:user:admin", FORGOT_LIMIT_PER_ACCOUNT):
            background.add_task(_send_admin_reset_quietly, admin_email, saved)
    user = await db.scalar(
        select(TeamUser).where(
            TeamUser.is_active.is_(True),
            or_(TeamUser.username == login, TeamUser.email == login.lower()),
        )
    )
    if (
        user is not None
        and user.email
        and await _under_limit(f"instaflow:forgot:user:{user.id}", FORGOT_LIMIT_PER_ACCOUNT)
    ):
        background.add_task(_send_reset_quietly, user)
    return {"status": "ok"}


class LinkCheck(BaseModel):
    token: str = Field(min_length=1, max_length=1024)


class SetPassword(LinkCheck):
    new_password: str = Field(min_length=8, max_length=128)


async def _user_for_link(db: AsyncSession, token: str) -> tuple[TeamUser | None, str]:
    """The teammate a link belongs to; None is the main admin."""
    parsed = read_password_link_token(token)
    user = None
    if parsed is not None:
        uid, fingerprint, purpose = parsed
        if uid == MAIN_ADMIN_ID:
            saved = await db.scalar(
                select(AppSetting.value).where(AppSetting.key == ADMIN_HASH_KEY)
            )
            email = await recovery.get_email(db)
            if saved and email and password_link_matches(
                fingerprint, admin_link_secret(saved, email)
            ):
                return None, purpose
        user = await db.scalar(
            select(TeamUser).where(TeamUser.id == uid, TeamUser.is_active.is_(True))
        )
        if user is not None and password_link_matches(fingerprint, user.password_hash):
            return user, purpose
    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=LINK_INVALID)


@router.post("/api/auth/password-link")
async def check_password_link(
    body: LinkCheck, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """Tell the set-password page whose link this is, before they type anything."""
    user, purpose = await _user_for_link(db, body.token)
    if user is None:
        name = get_settings().ADMIN_USERNAME
        return {"username": name, "display_name": name, "purpose": purpose}
    return {"username": user.username, "display_name": user.display_name, "purpose": purpose}


@router.post("/api/auth/set-password")
async def set_password_from_link(
    body: SetPassword, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """Set a password from an invite or reset link. The link stops working afterwards."""
    user, _purpose = await _user_for_link(db, body.token)
    if user is None:
        username = get_settings().ADMIN_USERNAME
        await _save_admin_hash(db, hash_password(body.new_password))
        await _alert_admin(db, request, "The password was reset from an email link")
    else:
        username = user.username
        user.password_hash = hash_password(body.new_password)
        user.invite_pending = False
        await db.commit()
    await get_redis().delete(f"instaflow:login-fail:user:{username.lower()}")
    await record(db, request, username, "Set a password from an email link")
    return {"status": "ok", "username": username}


class AvatarUpdate(BaseModel):
    avatar_url: str | None = Field(default=None, max_length=1024)


@router.get("/api/auth/session")
async def session(request: Request, db: AsyncSession = Depends(get_db)) -> dict[str, Any] | None:
    """Who is signed in, or null. The page asks this first, so signed out isn't an error."""
    try:
        user = await get_current_user(request.cookies.get(SESSION_COOKIE_NAME), db)
    except HTTPException:
        return None
    return await me(user, db)


@router.get("/api/auth/me")
async def me(
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Return currently authenticated user."""
    username = str(user["sub"])
    role = str(user["role"])
    display_name = str(user.get("name") or username)
    avatar_url: str | None = None
    if role == "agent" or user.get("uid") is not None:
        uid = user.get("uid")
        member = await db.scalar(
            select(TeamUser).where(TeamUser.id == uid)
            if uid
            else select(TeamUser).where(TeamUser.username == username)
        )
        if member is not None:
            display_name = member.display_name
            avatar_url = member.avatar_url
    else:
        setting = await db.scalar(
            select(AppSetting).where(AppSetting.key == f"user_avatar:{username}")
        )
        if setting is not None and setting.value:
            avatar_url = setting.value
    return {
        "username": username,
        "role": role,
        "display_name": display_name,
        "avatar_url": avatar_url,
        "main_admin": user.get("uid") is None,
    }


@router.patch("/api/auth/me/avatar")
async def update_my_avatar(
    body: AvatarUpdate,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Update the current user's profile avatar URL."""
    username = str(user["sub"])
    role = str(user["role"])
    url = clean_avatar_url(body.avatar_url)
    if role == "agent" or user.get("uid") is not None:
        uid = user.get("uid")
        member = await db.scalar(
            select(TeamUser).where(TeamUser.id == uid)
            if uid
            else select(TeamUser).where(TeamUser.username == username)
        )
        if member is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
        member.avatar_url = url
    else:
        key = f"user_avatar:{username}"
        setting = await db.scalar(select(AppSetting).where(AppSetting.key == key))
        if setting is None:
            db.add(AppSetting(key=key, value=url or ""))
        else:
            setting.value = url or ""
    await db.commit()
    return {"avatar_url": url}


_THEME_ID = re.compile(r"^[a-z0-9-]{1,40}$")
# A picture the person uploads is shrunk and compressed in the browser first (about 1600 px,
# JPEG/WebP), so this only guards against abuse.
_WALLPAPER = re.compile(r"^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$")
_WALLPAPER_MAX = 1_500_000


_MAX_CHAT_THEMES = 1000


class ChatLook(BaseModel):
    """A theme picked for one chat only."""

    theme: str = Field(default="default", max_length=40)
    dim: float = Field(default=0.0, ge=0.0, le=0.85)


class ChatThemeBody(BaseModel):
    # The look for all chats ...
    theme: str = Field(default="default", max_length=40)
    dim: float = Field(default=0.0, ge=0.0, le=0.85)
    image: str | None = Field(default=None, max_length=_WALLPAPER_MAX)
    # ... and chats that have their own (key = the chat's subscriber id).
    chats: dict[str, ChatLook] = Field(default_factory=dict)


def _chat_theme_key(user: dict[str, Any]) -> str:
    """Each person's Inbox chat theme (teammates by id, the admin by username)."""
    uid = user.get("uid")
    return f"chat_theme:uid:{uid}" if uid is not None else f"chat_theme:{user['sub']}"


_DEFAULT_THEME: dict[str, Any] = {"theme": "default", "dim": 0.0, "image": None, "chats": {}}


@router.get("/api/auth/me/chat-theme")
async def my_chat_theme(
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """This person's Inbox chat wallpaper and bubble colours (same on every device)."""
    row = await db.scalar(select(AppSetting).where(AppSetting.key == _chat_theme_key(user)))
    if row is None or not row.value:
        return {**_DEFAULT_THEME, "chats": {}}
    try:
        data = json.loads(row.value)
    except ValueError:
        return {**_DEFAULT_THEME, "chats": {}}
    if not isinstance(data, dict):
        return {**_DEFAULT_THEME, "chats": {}}
    try:
        return ChatThemeBody(**data).model_dump()
    except ValueError:
        return {**_DEFAULT_THEME, "chats": {}}


@router.put("/api/auth/me/chat-theme")
async def save_my_chat_theme(
    body: ChatThemeBody,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Save this person's chat theme. Only they see it; customers never do."""
    if not _THEME_ID.match(body.theme):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown theme")
    if len(body.chats) > _MAX_CHAT_THEMES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Too many chat themes")
    for chat_id, look in body.chats.items():
        if not chat_id or len(chat_id) > 200 or not _THEME_ID.match(look.theme):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown theme")
    if body.image is not None and not _WALLPAPER.match(body.image):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The wallpaper must be a JPEG, PNG or WebP picture",
        )
    key = _chat_theme_key(user)
    value = json.dumps(body.model_dump())
    row = await db.scalar(select(AppSetting).where(AppSetting.key == key))
    if row is None:
        db.add(AppSetting(key=key, value=value))
    else:
        row.value = value
    await db.commit()
    return body.model_dump()


_TOUR_ID = re.compile(r"^[a-z0-9-]{1,40}$")
_MAX_TOURS = 60


def _tours_key(user: dict[str, Any]) -> str:
    """Seen guided tours are kept per person (teammates by id, the admin by username)."""
    uid = user.get("uid")
    return f"tours_seen:uid:{uid}" if uid is not None else f"tours_seen:{user['sub']}"


async def _seen_tours(db: AsyncSession, key: str) -> tuple[AppSetting | None, list[str]]:
    row = await db.scalar(select(AppSetting).where(AppSetting.key == key))
    if row is None or not row.value:
        return row, []
    try:
        data = json.loads(row.value)
    except ValueError:
        return row, []
    return row, [t for t in data if isinstance(t, str)] if isinstance(data, list) else []


@router.get("/api/auth/me/tours")
async def my_seen_tours(
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, list[str]]:
    """Which guided tours this person has already finished or closed (on any device)."""
    _, seen = await _seen_tours(db, _tours_key(user))
    return {"seen": seen}


@router.post("/api/auth/me/tours/{tour_id}")
async def mark_tour_seen(
    tour_id: str,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, list[str]]:
    """Remember that this person has seen a tour, so it doesn't open by itself again."""
    if not _TOUR_ID.match(tour_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown tour")
    key = _tours_key(user)
    row, seen = await _seen_tours(db, key)
    if tour_id not in seen:
        seen = [*seen, tour_id][-_MAX_TOURS:]
        if row is None:
            db.add(AppSetting(key=key, value=json.dumps(seen)))
        else:
            row.value = json.dumps(seen)
        await db.commit()
    return {"seen": seen}


@router.get("/auth/meta/start")
async def meta_oauth_start(
    project_id: int = Query(...),
    via: str = Query(default="", pattern="^(|instagram)$"),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> RedirectResponse:
    """Redirect to Meta's consent screen to connect Instagram to one project."""
    settings = get_settings()
    app_id = (settings.INSTAGRAM_APP_ID if via == "instagram" else "") or settings.META_APP_ID
    if not app_id:
        # A readable note on the Settings page instead of a bare error.
        return _back_to_settings(
            meta_error=(
                "Instagram connections aren't set up on this server yet. Ask your admin to add "
                "the Meta app details (META_APP_ID, or INSTAGRAM_APP_ID for Connect with "
                "Instagram)."
            )
        )
    project = await load_project(db, project_id)
    state = create_oauth_state(project.id, via)
    redirect_uri = f"{settings.BASE_URL.rstrip('/')}/auth/meta/callback"
    # "Connect with Instagram" always uses Instagram Login (accounts without a Facebook Page).
    if settings.META_LOGIN_CONFIG_ID and via != "instagram":
        params = urlencode(
            {
                "client_id": settings.META_APP_ID,
                "redirect_uri": redirect_uri,
                "config_id": settings.META_LOGIN_CONFIG_ID,
                "response_type": "code",
                "state": state,
            }
        )
        return RedirectResponse(
            f"https://www.facebook.com/{settings.META_GRAPH_VERSION}/dialog/oauth?{params}"
        )

    params = urlencode(
        {
            "client_id": settings.INSTAGRAM_APP_ID or settings.META_APP_ID,
            "redirect_uri": redirect_uri,
            "scope": (
                "instagram_business_basic,"
                "instagram_business_manage_messages,"
                "instagram_business_manage_comments"
            ),
            "response_type": "code",
            "state": state,
        }
    )
    return RedirectResponse(f"https://www.instagram.com/oauth/authorize?{params}")


def _back_to_settings(**params: str) -> RedirectResponse:
    # Back to Settings > Channels, where Instagram is connected; the page shows the ?notice.
    return RedirectResponse(
        url=f"/settings/channels?{urlencode(params)}", status_code=status.HTTP_302_FOUND
    )


@router.get("/auth/meta/callback")
async def meta_oauth_callback(
    request: Request,
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error_description: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> RedirectResponse:
    """Exchange Meta's authorization code and save the Instagram account on the project."""
    project_id = verify_oauth_state(state or "")
    if project_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Login link expired or invalid. Start again from the project's settings.",
        )
    project = await load_project(db, project_id)
    if not code:
        return _back_to_settings(meta_error=error_description or "Meta login was cancelled")

    settings = get_settings()
    redirect_uri = f"{settings.BASE_URL.rstrip('/')}/auth/meta/callback"

    async with httpx.AsyncClient(timeout=15.0) as client:
        if settings.META_LOGIN_CONFIG_ID and oauth_state_via(state or "") != "instagram":
            account = await _connect_via_facebook_login(client, code, redirect_uri, db, project.id)
        else:
            account = await _connect_via_instagram_login(client, code, redirect_uri)

    clash = await db.scalar(
        select(Project).where(Project.ig_user_id == account.ig_user_id, Project.id != project.id)
    )
    if clash is not None:
        return _back_to_settings(
            meta_error=f"This Instagram account is already connected to project {clash.name}"
        )

    project.ig_token = account.token
    project.ig_user_id = account.ig_user_id
    project.ig_page_id = account.page_id
    project.ig_handle = account.handle or None
    await db.commit()
    await record(
        db, request, str(_admin["sub"]), "Connected Instagram", account.handle, project.name
    )
    return _back_to_settings(connected="1")


@dataclass(frozen=True)
class ConnectedAccount:
    token: str
    ig_user_id: str
    handle: str
    page_id: str | None = None


def _oauth_error(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=detail)


async def _connect_via_facebook_login(
    client: httpx.AsyncClient, code: str, redirect_uri: str, db: AsyncSession, project_id: int
) -> ConnectedAccount:
    """Unified (Facebook) Login: return the Page token, Instagram account ID and handle."""
    settings = get_settings()
    graph = f"https://graph.facebook.com/{settings.META_GRAPH_VERSION}"

    token_data = (
        await client.get(
            f"{graph}/oauth/access_token",
            params={
                "client_id": settings.META_APP_ID,
                "client_secret": settings.META_APP_SECRET,
                "redirect_uri": redirect_uri,
                "code": code,
            },
        )
    ).json()
    user_token = str(token_data.get("access_token") or "")
    if not user_token:
        raise _oauth_error(f"OAuth token exchange failed: {token_data}")

    # A Page token derived from a long-lived user token never expires.
    long_data = (
        await client.get(
            f"{graph}/oauth/access_token",
            params={
                "grant_type": "fb_exchange_token",
                "client_id": settings.META_APP_ID,
                "client_secret": settings.META_APP_SECRET,
                "fb_exchange_token": user_token,
            },
        )
    ).json()
    user_token = str(long_data.get("access_token") or user_token)

    pages = (
        await client.get(
            f"{graph}/me/accounts",
            params={
                "fields": "id,name,access_token,instagram_business_account{id,username}",
                "access_token": user_token,
            },
        )
    ).json()
    page = next((p for p in pages.get("data", []) if p.get("instagram_business_account")), None)
    if page is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "No Facebook Page with a linked Instagram professional account was shared. "
                "Log in with Meta again and select the Page that is connected to Instagram."
            ),
        )

    page_token = str(page["access_token"])
    ig_account = page["instagram_business_account"]

    # Instagram DMs only reach the webhook once the app is subscribed to the Page.
    sub = await client.post(
        f"{graph}/{page['id']}/subscribed_apps",
        params={
            "subscribed_fields": "messages,messaging_postbacks,messaging_seen",
            "access_token": page_token,
        },
    )
    if sub.status_code >= 400:
        db.add(
            ErrorLog(
                project_id=project_id,
                kind="meta_subscribe",
                ref=str(page["id"]),
                detail=sub.text[:500],
                created_at_ms=int(time.time() * 1000),
            )
        )

    return ConnectedAccount(
        token=page_token,
        ig_user_id=str(ig_account["id"]),
        handle=str(ig_account.get("username") or ""),
        page_id=str(page["id"]),
    )


async def _connect_via_instagram_login(
    client: httpx.AsyncClient, code: str, redirect_uri: str
) -> ConnectedAccount:
    """Instagram Login: return a long-lived Instagram token, account ID and handle."""
    settings = get_settings()
    token_data = (
        await client.post(
            "https://api.instagram.com/oauth/access_token",
            data={
                "client_id": settings.INSTAGRAM_APP_ID or settings.META_APP_ID,
                "client_secret": settings.INSTAGRAM_APP_SECRET or settings.META_APP_SECRET,
                "grant_type": "authorization_code",
                "redirect_uri": redirect_uri,
                "code": code,
            },
        )
    ).json()
    short_token = str(token_data.get("access_token") or "")
    if not short_token:
        raise _oauth_error(f"OAuth token exchange failed: {token_data}")

    long_data = (
        await client.get(
            "https://graph.instagram.com/access_token",
            params={
                "grant_type": "ig_exchange_token",
                "client_secret": settings.INSTAGRAM_APP_SECRET or settings.META_APP_SECRET,
                "access_token": short_token,
            },
        )
    ).json()
    access_token = str(long_data.get("access_token") or short_token)

    me_data = (
        await client.get(
            f"https://graph.instagram.com/{settings.META_GRAPH_VERSION}/me",
            params={"fields": "user_id,username", "access_token": access_token},
        )
    ).json()
    ig_user_id = str(me_data.get("user_id") or me_data.get("id") or "")
    if not ig_user_id:
        raise _oauth_error(f"Could not read the Instagram account: {me_data}")
    return ConnectedAccount(
        token=access_token, ig_user_id=ig_user_id, handle=str(me_data.get("username") or "")
    )
