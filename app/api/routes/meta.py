"""Meta Webhook ingress endpoints (`GET /meta` verification, `POST /meta` event ingestion)."""

import hmac
import json
import time
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query, Request, Response, status
from fastapi.responses import PlainTextResponse

from app.core.config import DEFAULT_VERIFY_TOKEN, get_settings
from app.core.security import verify_meta_signature

router = APIRouter(tags=["meta-webhook"])


@router.get("/meta", response_class=PlainTextResponse)
async def verify_webhook(
    hub_mode: str | None = Query(default=None, alias="hub.mode"),
    hub_verify_token: str | None = Query(default=None, alias="hub.verify_token"),
    hub_challenge: str | None = Query(default=None, alias="hub.challenge"),
) -> Response:
    """Meta Webhook subscription handshake."""
    settings = get_settings()
    # The example word is public, so a live site needs its own.
    usable = not (settings.is_public and settings.META_VERIFY_TOKEN == DEFAULT_VERIFY_TOKEN)
    right = hmac.compare_digest((hub_verify_token or "").encode(), settings.META_VERIFY_TOKEN.encode())
    if hub_mode == "subscribe" and usable and settings.META_VERIFY_TOKEN and right:
        return PlainTextResponse(content=hub_challenge or "", status_code=200)
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid verify token")


@router.post("/meta")
async def receive_webhook(
    request: Request,
    x_hub_signature_256: str | None = Header(default=None, alias="X-Hub-Signature-256"),
) -> dict[str, str]:
    """Verify HMAC-SHA256 signature and enqueue Meta webhook payload to Redis ARQ."""
    settings = get_settings()
    raw_body = await request.body()

    # Accounts linked with "Connect with Instagram" get webhooks signed with the Instagram
    # app secret; Facebook-connected ones with the Meta app secret.
    secrets_ok = [s for s in (settings.META_APP_SECRET, settings.INSTAGRAM_APP_SECRET) if s]
    if not secrets_ok or not any(
        verify_meta_signature(raw_body, x_hub_signature_256, secret) for secret in secrets_ok
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid signature")

    try:
        payload: dict[str, Any] = json.loads(raw_body)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Malformed JSON"
        ) from exc

    now_ms = int(time.time() * 1000)
    arq_pool = getattr(request.app.state, "arq", None)
    if arq_pool is not None:
        await arq_pool.enqueue_job("process_webhook_payload", payload, now_ms)

    return {"status": "ok"}
