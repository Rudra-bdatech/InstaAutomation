"""Async Redis client, Pub/Sub broadcaster, and sliding-window rate limiter."""

import json
import time
import uuid
from typing import Any

import redis.asyncio as aioredis

from app.core.config import get_settings

INBOX_CHANNEL_PREFIX = "instaflow:inbox:"
INBOX_GLOBAL_CHANNEL = "instaflow:inbox:global"
RATE_LIMIT_KEY = "instaflow:rate:comment_dm_window"
META_HOLD_KEY = "instaflow:meta:hold_until"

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


async def publish_inbox_event(subscriber_id: str, event_type: str, data: dict[str, Any]) -> None:
    """Broadcast a real-time inbox event to connected WebSocket clients via Redis Pub/Sub."""
    r = get_redis()
    payload = json.dumps({"type": event_type, "subscriber_id": subscriber_id, "data": data})
    await r.publish(f"{INBOX_CHANNEL_PREFIX}{subscriber_id}", payload)
    await r.publish(INBOX_GLOBAL_CHANNEL, payload)


async def acquire_dm_rate_slot(hourly_limit: int = 250) -> bool:
    """Sliding-window rate limiter in Redis for Meta hourly new-conversation DMs.

    Returns True if a slot was acquired under the hourly limit, False if throttled.
    """
    r = get_redis()
    now_ms = int(time.time() * 1000)
    window_start_ms = now_ms - (3600 * 1000)
    member = f"{now_ms}:{uuid.uuid4().hex[:8]}"

    async with r.pipeline(transaction=True) as pipe:
        pipe.zremrangebyscore(RATE_LIMIT_KEY, 0, window_start_ms)
        pipe.zcard(RATE_LIMIT_KEY)
        results = await pipe.execute()

    current_count = int(results[1])
    if current_count >= hourly_limit:
        return False

    await r.zadd(RATE_LIMIT_KEY, {member: now_ms})
    await r.expire(RATE_LIMIT_KEY, 3700)
    return True


async def set_meta_hold(seconds: int) -> None:
    """Pause outbound Meta API calls for `seconds` after a rate-limit response."""
    r = get_redis()
    until = int(time.time()) + seconds
    await r.set(META_HOLD_KEY, str(until), ex=seconds)


async def is_meta_held() -> bool:
    """Check whether Meta outbound calls are currently on hold."""
    r = get_redis()
    val = await r.get(META_HOLD_KEY)
    if val is None:
        return False
    return int(val) > int(time.time())
