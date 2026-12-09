"""The visitor's real IP address, for rate limits and login lockouts."""

from fastapi import Request

from app.core.config import get_settings


def client_ip(request: Request) -> str:
    """Read the IP our own proxy saw, never one the visitor wrote themselves.

    Each proxy appends the address it received the request from to X-Forwarded-For, so
    anything the client sends ends up on the left. Counting TRUSTED_PROXY_HOPS entries from
    the right lands on the address our first trusted proxy saw (1 = Coolify's Traefik only;
    2 if another proxy such as Cloudflare sits in front of it).
    """
    hops = get_settings().TRUSTED_PROXY_HOPS
    forwarded = [p.strip() for p in request.headers.get("x-forwarded-for", "").split(",")]
    forwarded = [p for p in forwarded if p]
    if hops > 0 and len(forwarded) >= hops:
        return forwarded[-hops]
    return request.client.host if request.client else "?"
