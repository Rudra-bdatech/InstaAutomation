"""PWA Web Push subscription and test alert endpoints."""

from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.push import PushSubscription
from app.services.push import deliver_to_subs, ensure_vapid_keys, is_push_service

router = APIRouter(prefix="/api/push", tags=["push"])


class PushKeys(BaseModel):
    p256dh: str = Field(min_length=8, max_length=256)
    auth: str = Field(min_length=4, max_length=128)


class SubscribeIn(BaseModel):
    endpoint: str = Field(min_length=12, max_length=1024)
    keys: PushKeys

    @field_validator("endpoint")
    @classmethod
    def _real_push_service(cls, v: str) -> str:
        if not is_push_service(v):
            raise ValueError("This browser's notification service isn't supported")
        return v


class UnsubscribeIn(BaseModel):
    endpoint: str = Field(min_length=12, max_length=1024)


@router.get("/vapid-key")
async def get_vapid_key(
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Return the public VAPID key and whether this user has any push devices."""
    _, pub_b64 = await ensure_vapid_keys(db)
    username = str(user["sub"])
    has_sub = (
        await db.scalar(
            select(PushSubscription.id).where(PushSubscription.username == username).limit(1)
        )
        is not None
    )
    return {"public_key": pub_b64, "subscribed": has_sub}


@router.post("/subscribe")
async def subscribe_push(
    body: SubscribeIn,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Register or refresh a browser/PWA push subscription for the logged-in user."""
    username = str(user["sub"])
    role = str(user.get("role") or "admin")
    ua = (request.headers.get("user-agent") or "")[:256] or None

    existing = await db.scalar(
        select(PushSubscription).where(PushSubscription.endpoint == body.endpoint)
    )
    if existing is None:
        db.add(
            PushSubscription(
                username=username,
                role=role,
                endpoint=body.endpoint,
                p256dh=body.keys.p256dh,
                auth=body.keys.auth,
                user_agent=ua,
            )
        )
    else:
        existing.username = username
        existing.role = role
        existing.p256dh = body.keys.p256dh
        existing.auth = body.keys.auth
        existing.user_agent = ua
    await db.commit()
    return {"status": "subscribed"}


@router.post("/unsubscribe")
async def unsubscribe_push(
    body: UnsubscribeIn,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Remove a push subscription for the current user."""
    username = str(user["sub"])
    await db.execute(
        delete(PushSubscription).where(
            PushSubscription.endpoint == body.endpoint,
            PushSubscription.username == username,
        )
    )
    await db.commit()
    return {"status": "unsubscribed"}


@router.post("/test")
async def test_push(
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Send a test push notification to all devices registered by the current user."""
    username = str(user["sub"])
    subs = list(
        (
            await db.scalars(
                select(PushSubscription).where(PushSubscription.username == username)
            )
        ).all()
    )
    sent = await deliver_to_subs(
        db,
        subs,
        "HelpAssist · Test alert",
        "Phone push notifications are working!",
        "ha-test",
        "/inbox",
    )
    return {"sent": sent, "devices": len(subs)}
