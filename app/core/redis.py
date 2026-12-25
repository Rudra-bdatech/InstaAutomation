"""Async Redis client, Pub/Sub broadcaster, and sliding-window rate limiter."""

import asyncio
import hashlib
import json
import logging
import time
import uuid
from typing import Any

import redis.asyncio as aioredis

from app.core.config import get_settings

logger = logging.getLogger(__name__)


def inbox_project_channel(project_id: int) -> str:
    """Pub/Sub channel carrying every inbox event of one project."""
    return f"instaflow:{project_id}:inbox:all"


def inbox_lead_channel(project_id: int, subscriber_id: str) -> str:
    """Pub/Sub channel carrying one conversation's events (used by the website widget)."""
    return f"instaflow:{project_id}:inbox:lead:{subscriber_id}"


def _rate_limit_key(project_id: int) -> str:
    return f"instaflow:{project_id}:rate:dm_window"


def _meta_hold_key(token: str) -> str:
    # Meta rate limits are per Instagram account, and the account's token identifies it.
    return f"instaflow:meta:hold_until:{hashlib.sha256(token.encode()).hexdigest()[:16]}"

_redis_pool: aioredis.Redis | None = None


def get_redis() -> aioredis.Redis:
    """Return shared async Redis client."""
    global _redis_pool
    if _redis_pool is None:
        settings = get_settings()
        _redis_pool = aioredis.from_url(  # type: ignore[no-untyped-call]
            settings.REDIS_URL,
            encoding="utf-8",
            decode_responses=True,
        )
    return _redis_pool


def _signed_out_key(token: str) -> str:
    # Without its last part, the signature: that one can be spelled in more than one way.
    signed = token.rsplit(".", 1)[0]
    return f"instaflow:signed-out:{hashlib.sha256(signed.encode()).hexdigest()[:40]}"


async def end_session(token: str, seconds: int) -> None:
    """Signing out: this cookie stops working everywhere, also a stolen copy of it."""
    await get_redis().set(_signed_out_key(token), "1", ex=seconds)


async def session_ended(token: str) -> bool:
    try:
        return bool(await get_redis().exists(_signed_out_key(token)))
    except aioredis.RedisError:
        logger.exception("Could not check whether a session was signed out")
        return False  # the signature, account and password are still checked


def set_redis_client(client: aioredis.Redis) -> None:
    """Override Redis client (primarily for testing with fakeredis)."""
    global _redis_pool
    _redis_pool = client


async def close_redis() -> None:
    """Close Redis connection pool on shutdown."""
    global _redis_pool
    if _redis_pool is not None:
        await _redis_pool.aclose()
        _redis_pool = None


async def publish_inbox_event(
    project_id: int, subscriber_id: str, event_type: str, data: dict[str, Any]
) -> None:
    """Broadcast a real-time inbox event to connected WebSocket clients via Redis Pub/Sub."""
    r = get_redis()
    payload = json.dumps({"type": event_type, "subscriber_id": subscriber_id, "data": data})
    await r.publish(inbox_lead_channel(project_id, subscriber_id), payload)
    await r.publish(inbox_project_channel(project_id), payload)
    if (event_type == "message.created" and data.get("role") == "lead") or (
        event_type == "ticket.updated" and data.get("status") == "open"
    ):
        from app.services.push import send_project_push

        task = asyncio.create_task(send_project_push(project_id, subscriber_id, event_type, data))
        task.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)
    if event_type == "message.created" and data.get("role") == "lead":
        from app.services.notifications import notify_new_message

        bell = asyncio.create_task(
            notify_new_message(project_id, subscriber_id, str(data.get("text") or ""))
        )
        bell.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)


async def acquire_dm_rate_slot(project_id: int, hourly_limit: int = 250) -> bool:
    """Sliding-window rate limiter in Redis for Meta hourly new-conversation DMs.

    Returns True if a slot was acquired under the hourly limit, False if throttled.
    """
    r = get_redis()
    now_ms = int(time.time() * 1000)
    window_start_ms = now_ms - (3600 * 1000)
    member = f"{now_ms}:{uuid.uuid4().hex[:8]}"
    key = _rate_limit_key(project_id)

    async with r.pipeline(transaction=True) as pipe:
        pipe.zremrangebyscore(key, 0, window_start_ms)
        pipe.zcard(key)
        results = await pipe.execute()

    current_count = int(results[1])
    if current_count >= hourly_limit:
        return False

    await r.zadd(key, {member: now_ms})
    await r.expire(key, 3700)
    return True


async def set_meta_hold(token: str, seconds: int) -> None:
    """Pause this account's outbound Meta API calls for `seconds` after a rate-limit response."""
    r = get_redis()
    until = int(time.time()) + seconds
    await r.set(_meta_hold_key(token), str(until), ex=seconds)


async def is_meta_held(token: str) -> bool:
    """Check whether this account's Meta outbound calls are currently on hold."""
    r = get_redis()
    val = await r.get(_meta_hold_key(token))
    if val is None:
        return False
    return int(val) > int(time.time())
