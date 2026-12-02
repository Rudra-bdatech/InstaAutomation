"""Tests for Redis rate limiter and Flow Engine 24h window & variable rendering."""

import time

import fakeredis.aioredis

from app.core.redis import acquire_dm_rate_slot
from app.models.lead import Lead
from app.services.flow.engine import WINDOW_24H_MS, is_within_24h_window, render_variables


def test_render_variables() -> None:
    lead = Lead(subscriber_id="123", username="johndoe", first_name="John")
    out = render_variables("Hey {{first_name}} ({{username}})!", lead)
    assert out == "Hey John (@johndoe)!"


def test_24h_window_check() -> None:
    now = int(time.time() * 1000)
    open_lead = Lead(subscriber_id="1", last_inbound_at=now - 1000)
    closed_lead = Lead(subscriber_id="2", last_inbound_at=now - WINDOW_24H_MS - 1000)
    assert is_within_24h_window(open_lead, now) is True
    assert is_within_24h_window(closed_lead, now) is False


async def test_redis_rate_limiter(fake_redis: fakeredis.aioredis.FakeRedis) -> None:
    assert await acquire_dm_rate_slot(1, hourly_limit=2) is True
    assert await acquire_dm_rate_slot(1, hourly_limit=2) is True
    assert await acquire_dm_rate_slot(1, hourly_limit=2) is False
    # Each project (Instagram account) has its own hourly budget.
    assert await acquire_dm_rate_slot(2, hourly_limit=2) is True
