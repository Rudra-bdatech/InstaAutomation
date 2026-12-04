"""Admin authentication and Meta OAuth login routes."""

import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SESSION_COOKIE_NAME, get_current_admin, get_current_user, load_project
from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import (
    create_oauth_state,
    create_session_token,
    verify_oauth_state,
    verify_password,
)
from app.models.project import Project
from app.models.setting import AppSetting, ErrorLog
from app.models.team import TeamUser

router = APIRouter(tags=["auth"])


class LoginRequest(BaseModel):
    """Admin console login credentials."""

    username: str
    password: str


@router.post("/api/auth/login")
async def login(
    body: LoginRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Authenticate admin or teammate and issue HTTP-only signed session cookie."""
    settings = get_settings()
    uname = body.username.strip()
    role = "admin"
    user_id: int | None = None

    if uname == settings.ADMIN_USERNAME and verify_password(body.password, settings.ADMIN_PASSWORD):
        pass
    else:
        member = await db.scalar(
            select(TeamUser).where(TeamUser.username == uname, TeamUser.is_active.is_(True))
        )
        if member is None or not verify_password(body.password, member.password_hash):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid username or password",
            )
        role = "agent"
        user_id = member.id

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
    if role == "agent":
        uid = user.get("uid")
        member = await db.scalar(
            select(TeamUser).where(TeamUser.id == uid) if uid else select(TeamUser).where(TeamUser.username == username)
        )
        if member is not None:
            display_name = member.display_name
            avatar_url = member.avatar_url
    else:
        setting = await db.scalar(select(AppSetting).where(AppSetting.key == f"user_avatar:{username}"))
        if setting is not None and setting.value:
            avatar_url = setting.value
    return {
        "username": username,
        "role": role,
        "display_name": display_name,
        "avatar_url": avatar_url,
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
    if role == "agent":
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
