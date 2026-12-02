"""Free phone alerts via ntfy.sh (or a self-hosted ntfy server).

Install the ntfy app, subscribe to the topic in NTFY_TOPIC, and InstaFlow pushes a notification
when something needs attention. Each kind of alert goes out at most once per cooldown, so a
burst of failures is one buzz, not fifty. Alerts never raise: a broken alert must not break
the work that triggered it. Alert text never includes lead messages or usernames, because
anyone who knows the topic name can read it.
"""

import logging
import time
import uuid

import httpx

from app.core.config import get_settings
from app.core.redis import get_redis

logger = logging.getLogger(__name__)

ALERT_KEY_PREFIX = "instaflow:alert_cooldown:"
SEND_FAILURES_KEY = "instaflow:send_failures"
SEND_FAILURE_WINDOW_SECONDS = 3600


async def send_alert(kind: str, title: str, body: str) -> bool:
    """Push an alert to the owner's phone. Returns True if one was sent."""
    settings = get_settings()
    if not settings.NTFY_TOPIC:
        return False
    try:
        # SET NX doubles as the cooldown: only the first alert of this kind per window wins.
        claimed = await get_redis().set(
            f"{ALERT_KEY_PREFIX}{kind}", "1", ex=settings.ALERT_COOLDOWN_SECONDS, nx=True
        )
        if not claimed:
            return False
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{settings.NTFY_SERVER.rstrip('/')}/{settings.NTFY_TOPIC}",
                content=body[:900].encode("utf-8"),
                headers={
                    "Title": f"{settings.APP_NAME}: {title}",
                    "Tags": "warning",
                    "Click": settings.BASE_URL,
                },
            )
        return resp.is_success
    except Exception:  # noqa: BLE001 - alerts must never break the caller
        logger.exception("ntfy alert %s failed", kind)
        return False


async def record_send_failure(detail: str, project_name: str | None = None) -> bool:
    """Count a failed automated send; alert once failures pile up within an hour."""
    settings = get_settings()
    try:
        r = get_redis()
        now = time.time()
        async with r.pipeline(transaction=True) as pipe:
            pipe.zremrangebyscore(SEND_FAILURES_KEY, 0, now - SEND_FAILURE_WINDOW_SECONDS)
            pipe.zadd(SEND_FAILURES_KEY, {f"{now}:{uuid.uuid4().hex[:8]}": now})
            pipe.zcard(SEND_FAILURES_KEY)
            pipe.expire(SEND_FAILURES_KEY, SEND_FAILURE_WINDOW_SECONDS + 60)
            results = await pipe.execute()
        failures = int(results[2])
    except Exception:  # noqa: BLE001
        logger.exception("could not record send failure")
        return False

    if failures < settings.SEND_FAILURE_ALERT_THRESHOLD:
        return False
    return await send_alert(
        "send_failures",
        "DMs are failing",
        f"{failures} automated messages failed in the last hour. Latest error"
        f"{f' (project {project_name})' if project_name else ''}: {detail[:300]}",
    )
