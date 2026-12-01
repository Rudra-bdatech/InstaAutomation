"""Admin authentication and Meta OAuth login routes."""

import time
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SESSION_COOKIE_NAME, get_current_admin
from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import create_session_token, verify_password
from app.models.setting import AppSetting, ErrorLog

router = APIRouter(tags=["auth"])


class LoginRequest(BaseModel):
    """Admin console login credentials."""

    username: str
    password: str


@router.post("/api/auth/login")
async def login(body: LoginRequest, response: Response) -> dict[str, str]:
    """Authenticate admin and issue HTTP-only signed session cookie."""
    settings = get_settings()
    if body.username != settings.ADMIN_USERNAME or not verify_password(
        body.password, settings.ADMIN_PASSWORD
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password",
        )

    token = create_session_token(body.username, role="admin")
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=settings.BASE_URL.startswith("https://"),
        max_age=60 * 60 * 24 * 7,
    )
    return {"status": "ok", "username": body.username}


@router.post("/api/auth/logout")
async def logout(response: Response) -> dict[str, str]:
    """Clear admin session cookie."""
    response.delete_cookie(key=SESSION_COOKIE_NAME)
    return {"status": "ok"}


@router.get("/api/auth/me")
async def me(admin: dict[str, str] = Depends(get_current_admin)) -> dict[str, str]:
    """Return currently authenticated admin user."""
    return {"username": admin["sub"], "role": admin["role"]}


@router.get("/auth/meta/start")
async def meta_oauth_start(
    _admin: dict[str, str] = Depends(get_current_admin),
) -> RedirectResponse:
    """Redirect to Meta OAuth consent screen (Unified Login or Instagram Login)."""
    settings = get_settings()
    if not settings.META_APP_ID:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="META_APP_ID is not configured",
        )
    redirect_uri = f"{settings.BASE_URL.rstrip('/')}/auth/meta/callback"
    if settings.META_LOGIN_CONFIG_ID:
        params = urlencode(
            {
                "client_id": settings.META_APP_ID,
                "redirect_uri": redirect_uri,
                "config_id": settings.META_LOGIN_CONFIG_ID,
                "response_type": "code",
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
        }
    )
    return RedirectResponse(f"https://www.instagram.com/oauth/authorize?{params}")


@router.get("/auth/meta/callback")
async def meta_oauth_callback(
    code: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    _admin: dict[str, str] = Depends(get_current_admin),
) -> RedirectResponse:
    """Exchange Meta OAuth authorization code for an Instagram access token and account ID."""
    if not code:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing OAuth code")

    settings = get_settings()
    redirect_uri = f"{settings.BASE_URL.rstrip('/')}/auth/meta/callback"

    async with httpx.AsyncClient(timeout=15.0) as client:
        if settings.META_LOGIN_CONFIG_ID:
            access_token, ig_user_id, ig_handle = await _connect_via_facebook_login(
                client, code, redirect_uri, db
            )
        else:
            access_token, ig_user_id, ig_handle = await _connect_via_instagram_login(
                client, code, redirect_uri
            )

    for k, v in [("ig_token", access_token), ("ig_user_id", ig_user_id), ("ig_handle", ig_handle)]:
        if v:
            row = await db.scalar(select(AppSetting).where(AppSetting.key == k))
            if row:
                row.value = v
            else:
                db.add(AppSetting(key=k, value=v))
    await db.commit()
    return RedirectResponse(url="/?connected=1", status_code=status.HTTP_302_FOUND)


def _oauth_error(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=detail)


async def _connect_via_facebook_login(
    client: httpx.AsyncClient, code: str, redirect_uri: str, db: AsyncSession
) -> tuple[str, str, str]:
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
                kind="meta_subscribe",
                ref=str(page["id"]),
                detail=sub.text[:500],
                created_at_ms=int(time.time() * 1000),
            )
        )

    return page_token, str(ig_account["id"]), str(ig_account.get("username") or "")


async def _connect_via_instagram_login(
    client: httpx.AsyncClient, code: str, redirect_uri: str
) -> tuple[str, str, str]:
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
    return access_token, ig_user_id, str(me_data.get("username") or "")
