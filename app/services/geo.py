"""Rough visitor location (city, country, time zone) from an IP address.

Uses two free, keyless services (ipapi.co, then ipwho.is if the first fails) and caches each
answer in Redis, so one IP is looked up at most once a week.
"""

import ipaddress
import json
import logging
from typing import Any

import httpx

from app.core.redis import get_redis

logger = logging.getLogger(__name__)

CACHE_SECONDS = 7 * 24 * 3600
MISS_CACHE_SECONDS = 6 * 3600  # an IP the services couldn't place is retried later
TIMEOUT_SECONDS = 3.0


def _public_ip(ip: str | None) -> str | None:
    try:
        addr = ipaddress.ip_address((ip or "").strip())
    except ValueError:
        return None
    return str(addr) if addr.is_global else None


def _clean(city: Any, region: Any, country: Any, code: Any, tz: Any) -> dict[str, str] | None:
    place = {
        "city": str(city or "")[:80],
        "region": str(region or "")[:80],
        "country": str(country or "")[:80],
        "country_code": str(code or "")[:2].upper(),
        "timezone": str(tz or "")[:64],
    }
    return place if place["country"] else None


async def _ipapi_co(client: httpx.AsyncClient, ip: str) -> dict[str, str] | None:
    res = await client.get(f"https://ipapi.co/{ip}/json/")
    data = res.json() if res.status_code == 200 else {}
    if not isinstance(data, dict) or data.get("error"):
        return None
    return _clean(
        data.get("city"), data.get("region"), data.get("country_name"),
        data.get("country_code"), data.get("timezone"),
    )


async def _ipwho_is(client: httpx.AsyncClient, ip: str) -> dict[str, str] | None:
    res = await client.get(f"https://ipwho.is/{ip}")
    data = res.json() if res.status_code == 200 else {}
    if not isinstance(data, dict) or not data.get("success"):
        return None
    tz = data.get("timezone")
    return _clean(
        data.get("city"), data.get("region"), data.get("country"),
        data.get("country_code"), tz.get("id") if isinstance(tz, dict) else None,
    )


async def locate_ip(ip: str | None) -> dict[str, str] | None:
    """City, region, country, two-letter country code and time zone, or None if unknown."""
    public = _public_ip(ip)
    if public is None:
        return None
    redis = get_redis()
    key = f"instaflow:geo:{public}"
    cached = await redis.get(key)
    if cached is not None:
        return json.loads(cached) or None
    place = None
    async with httpx.AsyncClient(
        timeout=TIMEOUT_SECONDS, headers={"User-Agent": "HelpAssist/1.0"}
    ) as client:
        for lookup in (_ipapi_co, _ipwho_is):
            try:
                place = await lookup(client, public)
            except (httpx.HTTPError, ValueError) as exc:
                logger.info("geo lookup via %s failed: %s", lookup.__name__, exc)
            if place:
                break
    await redis.set(key, json.dumps(place or {}), ex=CACHE_SECONDS if place else MISS_CACHE_SECONDS)
    return place
