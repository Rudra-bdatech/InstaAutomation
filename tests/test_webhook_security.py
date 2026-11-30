"""Tests for Meta Webhook signature verification and handshake."""

import hashlib
import hmac
import json

from httpx import AsyncClient

from app.core.config import get_settings
from app.core.security import verify_meta_signature


def test_verify_meta_signature_valid() -> None:
    secret = "test_secret_123"
    body = b'{"object":"instagram","entry":[]}'
    sig = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    assert verify_meta_signature(body, sig, secret) is True


def test_verify_meta_signature_invalid() -> None:
    assert verify_meta_signature(b"{}", "sha256=deadbeef", "test_secret_123") is False
    assert verify_meta_signature(b"{}", None, "test_secret_123") is False


async def test_meta_webhook_handshake(api_client: AsyncClient) -> None:
    settings = get_settings()
    resp = await api_client.get(
        "/meta",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": settings.META_VERIFY_TOKEN,
            "hub.challenge": "challenge_999",
        },
    )
    assert resp.status_code == 200
    assert resp.text == "challenge_999"


async def test_meta_webhook_rejects_bad_signature(api_client: AsyncClient) -> None:
    payload = json.dumps({"entry": []}).encode()
    resp = await api_client.post(
        "/meta",
        content=payload,
        headers={"X-Hub-Signature-256": "sha256=invalid"},
    )
    assert resp.status_code == 401
