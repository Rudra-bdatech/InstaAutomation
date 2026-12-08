"""Admin authentication and Meta OAuth login routes."""

import logging
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import pyotp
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
from app.core.config import get_settings
from app.core.database import get_db
from app.core.redis import get_redis
from app.core.security import (
    create_oauth_state,
    create_session_token,
    hash_password,
    password_link_matches,
    read_password_link_token,
    verify_oauth_state,
    verify_password,
    verify_pending_totp_token,
)
from app.models.project import Project
from app.models.setting import AppSetting, ErrorLog
from app.models.team import TeamUser
from app.services.account_email import send_reset
from app.services.email import domain_accepts_mail, email_configured

logger = logging.getLogger(__name__)

router = APIRouter(tags=["auth"])


class LoginRequest(BaseModel):
    """Admin console login credentials."""

    username: str
    password: str


ADMIN_HASH_KEY = "admin_password_hash"  # same key app/cli.py resets
MAX_FAILED_LOGINS = 5  # per username, before it's locked for LOCKOUT_SECONDS
MAX_FAILED_LOGINS_PER_IP = 30  # stops one machine guessing across many usernames
LOCKOUT_SECONDS = 15 * 60


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    return forwarded.split(",")[0].strip() or (request.client.host if request.client else "?")


def _fail_keys(uname: str, ip: str) -> tuple[str, str]:
    return (f"instaflow:login-fail:user:{uname.lower()}", f"instaflow:login-fail:ip:{ip}")


async def _check_lockout(uname: str, ip: str) -> None:
    r = get_redis()
    user_key, ip_key = _fail_keys(uname, ip)
    for key, limit in ((user_key, MAX_FAILED_LOGINS), (ip_key, MAX_FAILED_LOGINS_PER_IP)):
        if int(await r.get(key) or 0) >= limit:
            wait = max(int(await r.ttl(key)), 60)
            minutes = (wait + 59) // 60
            unit = "minute" if minutes == 1 else "minutes"
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Too many attempts. Try again in {minutes} {unit}.",
            )


async def _record_failure(uname: str, ip: str) -> None:
    r = get_redis()
    for key in _fail_keys(uname, ip):
        if int(await r.incr(key)) == 1:
            await r.expire(key, LOCKOUT_SECONDS)


async def _admin_password_ok(db: AsyncSession, password: str) -> bool:
    """Check the main admin's password, kept hashed in the database.

    The first successful sign-in with the password from the environment saves its hash; from
    then on only the database copy counts, so the environment variable can be removed.
    """
    row = await db.scalar(select(AppSetting).where(AppSetting.key == ADMIN_HASH_KEY))
    if row is not None and row.value:
        return verify_password(password, row.value)
    env_password = get_settings().ADMIN_PASSWORD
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
    ip = _client_ip(request)
    await _check_lockout(uname, ip)
    role = "admin"
    user_id: int | None = None

    totp_enabled = False
    if uname == settings.ADMIN_USERNAME and await _admin_password_ok(db, body.password):
        pass
    else:
        member = await db.scalar(
            select(TeamUser).where(TeamUser.username == uname, TeamUser.is_active.is_(True))
        )
        if member is None or not verify_password(body.password, member.password_hash):
            await _record_failure(uname, ip)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid username or password",
            )
        role = "admin" if member.is_admin else "agent"
        user_id = member.id
        totp_enabled = bool(member.totp_enabled and member.totp_secret)

    await get_redis().delete(_fail_keys(uname, ip)[0])

    if totp_enabled:
        # Password ok but 2FA required — issue a short-lived pending token (not a session).
        pending = create_session_token(uname, role=role, user_id=user_id, pending_totp=True)
        return {"status": "totp_required", "pending_token": pending}

    token = create_session_token(uname, role=role, user_id=user_id)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=settings.BASE_URL.startswith("https://"),
        max_age=60 * 60 * 24 * 7,
    )
    return {"status": "ok", "username": uname, "role": role}


@router.post("/api/auth/logout")
async def logout(response: Response) -> dict[str, str]:
    """Clear session cookie."""
    response.delete_cookie(key=SESSION_COOKIE_NAME)
    return {"status": "ok"}


class PasswordChange(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


@router.post("/api/auth/password")
async def change_password(
    body: PasswordChange,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Change your own password (the main admin's is kept hashed in the database)."""
    username = str(user["sub"])
    ip = _client_ip(request)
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
    new_hash = hash_password(body.new_password)
    if member is not None:
        member.password_hash = new_hash
    else:
        row = await db.scalar(select(AppSetting).where(AppSetting.key == ADMIN_HASH_KEY))
        if row is None:
            db.add(AppSetting(key=ADMIN_HASH_KEY, value=new_hash))
        else:
            row.value = new_hash
    await db.commit()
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
    if not await _under_limit(f"instaflow:forgot:ip:{_client_ip(request)}", FORGOT_LIMIT_PER_IP):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many requests. Try again in 15 minutes.",
        )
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


async def _user_for_link(db: AsyncSession, token: str) -> tuple[TeamUser, str]:
    parsed = read_password_link_token(token)
    user = None
    if parsed is not None:
        uid, fingerprint, purpose = parsed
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
    return {"username": user.username, "display_name": user.display_name, "purpose": purpose}


@router.post("/api/auth/set-password")
async def set_password_from_link(
    body: SetPassword, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """Set a password from an invite or reset link. The link stops working afterwards."""
    user, _purpose = await _user_for_link(db, body.token)
    user.password_hash = hash_password(body.new_password)
    user.invite_pending = False
    await db.commit()
    await get_redis().delete(f"instaflow:login-fail:user:{user.username.lower()}")
    return {"status": "ok", "username": user.username}


class AvatarUpdate(BaseModel):
    avatar_url: str | None = Field(default=None, max_length=1024)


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
    totp_enabled = False
    if role == "agent" or user.get("uid") is not None:
        uid = user.get("uid")
        member = await db.scalar(
            select(TeamUser).where(TeamUser.id == uid) if uid else select(TeamUser).where(TeamUser.username == username)
        )
        if member is not None:
            display_name = member.display_name
            avatar_url = member.avatar_url
            totp_enabled = bool(member.totp_enabled)
    else:
        setting = await db.scalar(select(AppSetting).where(AppSetting.key == f"user_avatar:{username}"))
        if setting is not None and setting.value:
            avatar_url = setting.value
    return {
        "username": username,
        "role": role,
        "display_name": display_name,
        "avatar_url": avatar_url,
        "totp_enabled": totp_enabled,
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
    url = (body.avatar_url or "").strip() or None
    if role == "agent" or user.get("uid") is not None:
        uid = user.get("uid")
        member = await db.scalar(
            select(TeamUser).where(TeamUser.id == uid) if uid else select(TeamUser).where(TeamUser.username == username)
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


@router.post("/api/auth/totp/verify")
async def totp_verify(
    body: dict[str, str],
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Complete login when 2FA is on: exchange a pending token + 6-digit code for a real session."""
    pending_token = (body.get("pending_token") or "").strip()
    code = (body.get("code") or "").strip()
    payload = verify_pending_totp_token(pending_token)
    if payload is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Link expired or invalid")
    uname = payload["sub"]
    uid = payload.get("uid")
    member = await db.scalar(
        select(TeamUser).where(TeamUser.id == uid) if uid else select(TeamUser).where(TeamUser.username == uname)
    )
    if member is None or not member.totp_enabled or not member.totp_secret:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="2FA not configured")
    totp = pyotp.TOTP(member.totp_secret)
    if not totp.verify(code, valid_window=1):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Wrong code")
    settings = get_settings()
    token = create_session_token(uname, role=payload["role"], user_id=uid)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=settings.BASE_URL.startswith("https://"),
        max_age=60 * 60 * 24 * 7,
    )
    return {"status": "ok", "username": uname, "role": payload["role"]}


@router.post("/api/auth/totp/setup")
async def totp_setup(
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Generate a new TOTP secret and return the provisioning URI (for a QR code).
    The secret is saved but 2FA stays disabled until /totp/confirm succeeds."""
    uname = str(user["sub"])
    uid = user.get("uid")
    if uid is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="2FA is not supported for the main admin account")
    member = await db.scalar(select(TeamUser).where(TeamUser.id == uid))
    if member is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    secret = pyotp.random_base32()
    member.totp_secret = secret
    member.totp_enabled = False  # stays off until confirmed
    await db.commit()
    totp = pyotp.TOTP(secret)
    uri = totp.provisioning_uri(name=uname, issuer_name="HelpAssist")
    return {"uri": uri, "secret": secret}


@router.post("/api/auth/totp/confirm")
async def totp_confirm(
    body: dict[str, str],
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Verify the first code from the authenticator app and enable 2FA."""
    code = (body.get("code") or "").strip()
    uid = user.get("uid")
    if uid is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="2FA is not supported for the main admin account")
    member = await db.scalar(select(TeamUser).where(TeamUser.id == uid))
    if member is None or not member.totp_secret:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Run /totp/setup first")
    totp = pyotp.TOTP(member.totp_secret)
    if not totp.verify(code, valid_window=1):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Wrong code — try again")
    member.totp_enabled = True
    await db.commit()
    return {"status": "enabled"}


@router.post("/api/auth/totp/disable")
async def totp_disable(
    body: dict[str, str],
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Disable 2FA after verifying the current password."""
    uid = user.get("uid")
    if uid is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="2FA is not supported for the main admin account")
    member = await db.scalar(select(TeamUser).where(TeamUser.id == uid))
    if member is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    password = (body.get("password") or "").strip()
    if not password or not verify_password(password, member.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Wrong password")
    member.totp_enabled = False
    member.totp_secret = None
    await db.commit()
    return {"status": "disabled"}


@router.get("/auth/meta/start")
async def meta_oauth_start(
    project_id: int = Query(...),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> RedirectResponse:
    """Redirect to Meta's consent screen to connect Instagram to one project."""
    settings = get_settings()
    if not settings.META_APP_ID:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="META_APP_ID is not configured",
        )
    project = await load_project(db, project_id)
    state = create_oauth_state(project.id)
    redirect_uri = f"{settings.BASE_URL.rstrip('/')}/auth/meta/callback"
    if settings.META_LOGIN_CONFIG_ID:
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
            "client_id": settings.META_APP_ID,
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
    return RedirectResponse(url=f"/settings?{urlencode(params)}", status_code=status.HTTP_302_FOUND)


@router.get("/auth/meta/callback")
async def meta_oauth_callback(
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
        if settings.META_LOGIN_CONFIG_ID:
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
    page = next(
        (p for p in pages.get("data", []) if p.get("instagram_business_account")), None
    )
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
            "subscribed_fields": "messages,messaging_postbacks",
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
                "client_id": settings.META_APP_ID,
                "client_secret": settings.META_APP_SECRET,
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
                "client_secret": settings.META_APP_SECRET,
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
