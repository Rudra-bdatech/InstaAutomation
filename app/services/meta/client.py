"""Async Meta Instagram Graph API v21.0 client."""

from dataclasses import dataclass
from typing import Any

import httpx

from app.core.config import get_settings
from app.core.redis import is_meta_held, set_meta_hold

RATE_LIMIT_ERROR_CODES = {4, 17, 32, 613}


class MetaAPIError(Exception):
    """Raised when Meta Graph API returns a non-retryable or structured error."""

    def __init__(self, status_code: int, message: str, code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code


@dataclass(frozen=True)
class MetaButton:
    """Interactive button attached to a DM template."""

    title: str
    url: str | None = None
    payload: str | None = None


@dataclass(frozen=True)
class MetaQuickReply:
    """Quick-reply pill attached to a DM."""

    title: str
    payload: str


@dataclass(frozen=True)
class MetaProfile:
    """Instagram user profile fields."""

    username: str | None
    name: str | None
    profile_pic: str | None


def _is_instagram_login_token(token: str) -> bool:
    # Instagram Login tokens start with "IG"; Facebook Page tokens (Unified Login) with "EAA".
    return token.startswith("IG")


def _base_url(token: str) -> str:
    version = get_settings().META_GRAPH_VERSION
    host = (
        "https://graph.instagram.com"
        if _is_instagram_login_token(token)
        else "https://graph.facebook.com"
    )
    return f"{host}/{version}"


def _messages_path(token: str, ig_user_id: str) -> str:
    # With a Page token the Send API lives on the Page ("me"), not the Instagram account.
    return f"{ig_user_id}/messages" if _is_instagram_login_token(token) else "me/messages"


async def _request(
    method: str,
    path: str,
    token: str,
    *,
    json_body: dict[str, Any] | None = None,
    params: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Execute an authenticated Meta Graph API request with rate-limit detection."""
    if await is_meta_held(token):
        raise MetaAPIError(429, "Meta API temporarily held due to previous rate limit", code=613)

    url = f"{_base_url(token)}/{path.lstrip('/')}"
    query = dict(params or {})
    headers = {"Authorization": f"Bearer {token}"}

    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.request(method, url, headers=headers, params=query, json=json_body)

    try:
        data: dict[str, Any] = resp.json()
    except ValueError:
        data = {"raw": resp.text}

    if resp.status_code >= 400:
        err = data.get("error") or {}
        code = err.get("code")
        msg = err.get("message") or resp.text or f"HTTP {resp.status_code}"
        if resp.status_code == 429 or code in RATE_LIMIT_ERROR_CODES:
            await set_meta_hold(token, 300)  # 5-minute safety backoff
        raise MetaAPIError(resp.status_code, str(msg), code=int(code) if code is not None else None)

    return data


async def send_private_reply(
    token: str,
    ig_user_id: str,
    comment_id: str,
    text: str,
    *,
    buttons: list[MetaButton] | None = None,
) -> str | None:
    """Send a private DM reply to an Instagram comment (1 per comment within 7 days)."""
    message_obj: dict[str, Any] = (
        _build_button_template(text, buttons) if buttons else {"text": text}
    )

    payload = {
        "recipient": {"comment_id": comment_id},
        "message": message_obj,
    }
    data = await _request("POST", _messages_path(token, ig_user_id), token, json_body=payload)
    return str(data["message_id"]) if data.get("message_id") else None


async def send_public_reply(token: str, comment_id: str, text: str) -> str | None:
    """Post a public reply directly under an Instagram comment."""
    data = await _request(
        "POST",
        f"{comment_id}/replies",
        token,
        params={"message": text},
    )
    return str(data["id"]) if data.get("id") else None


def _build_button_template(text: str, buttons: list[MetaButton]) -> dict[str, Any]:
    """Build an Instagram generic/button template payload."""
    formatted_buttons: list[dict[str, Any]] = []
    for btn in buttons[:3]:
        if btn.url:
            formatted_buttons.append(
                {
                    "type": "web_url",
                    "url": btn.url,
                    "title": btn.title[:20],
                }
            )
        elif btn.payload:
            formatted_buttons.append(
                {
                    "type": "postback",
                    "title": btn.title[:20],
                    "payload": btn.payload,
                }
            )
    return {
        "attachment": {
            "type": "template",
            "payload": {
                "template_type": "button",
                "text": text[:640],
                "buttons": formatted_buttons,
            },
        }
    }


async def send_dm(
    token: str,
    ig_user_id: str,
    recipient_id: str,
    text: str,
    *,
    buttons: list[MetaButton] | None = None,
    quick_replies: list[MetaQuickReply] | None = None,
    attachment_url: str | None = None,
    attachment_type: str = "image",
) -> str | None:
    """Send a Direct Message (text, buttons, quick replies, or Cloudinary media)."""
    if attachment_url:
        media_payload = {
            "recipient": {"id": recipient_id},
            "message": {
                "attachment": {
                    "type": attachment_type,
                    "payload": {"url": attachment_url},
                }
            },
        }
        res = await _request(
            "POST", _messages_path(token, ig_user_id), token, json_body=media_payload
        )
        if not text and not buttons:
            return str(res["message_id"]) if res.get("message_id") else None

    message_obj: dict[str, Any] = (
        _build_button_template(text, buttons) if buttons else {"text": text}
    )

    if quick_replies:
        message_obj["quick_replies"] = [
            {
                "content_type": "text",
                "title": qr.title[:20],
                "payload": qr.payload,
            }
            for qr in quick_replies[:13]
        ]

    payload = {
        "recipient": {"id": recipient_id},
        "message": message_obj,
    }
    data = await _request("POST", _messages_path(token, ig_user_id), token, json_body=payload)
    return str(data["message_id"]) if data.get("message_id") else None


@dataclass(frozen=True)
class MetaComment:
    """A comment as returned by the Graph API comments edge (used by the backfill)."""

    comment_id: str
    text: str
    timestamp: str | None
    from_id: str | None
    from_username: str | None


async def list_recent_media_ids(token: str, ig_user_id: str, limit: int = 10) -> list[str]:
    """Return the IDs of the account's newest posts and reels, newest first."""
    data = await _request(
        "GET", f"{ig_user_id}/media", token, params={"fields": "id", "limit": str(limit)}
    )
    return [str(m["id"]) for m in data.get("data", []) if m.get("id")]


async def list_media_comments(
    token: str,
    media_id: str,
    *,
    limit: int = 50,
    after: str | None = None,
) -> tuple[list[MetaComment], str | None]:
    """Return one page of a post's comments (newest first) and the cursor for the next page."""
    params = {"fields": "id,text,timestamp,from", "limit": str(limit)}
    if after:
        params["after"] = after
    data = await _request("GET", f"{media_id}/comments", token, params=params)

    comments: list[MetaComment] = []
    for raw in data.get("data", []):
        if not raw.get("id"):
            continue
        from_obj = raw.get("from") or {}
        comments.append(
            MetaComment(
                comment_id=str(raw["id"]),
                text=str(raw.get("text") or "").strip(),
                timestamp=str(raw["timestamp"]) if raw.get("timestamp") else None,
                from_id=str(from_obj["id"]) if from_obj.get("id") else None,
                from_username=str(from_obj["username"]) if from_obj.get("username") else None,
            )
        )

    paging = data.get("paging") or {}
    next_cursor = (paging.get("cursors") or {}).get("after") if paging.get("next") else None
    return comments, str(next_cursor) if next_cursor else None


async def fetch_profile(token: str, user_id: str) -> MetaProfile:
    """Fetch Instagram user profile (username, name, profile_pic)."""
    try:
        data = await _request(
            "GET",
            user_id,
            token,
            params={"fields": "username,name,profile_pic"},
        )
        return MetaProfile(
            username=data.get("username"),
            name=data.get("name"),
            profile_pic=data.get("profile_pic"),
        )
    except MetaAPIError:
        return MetaProfile(username=None, name=None, profile_pic=None)


async def refresh_long_lived_token(token: str) -> str | None:
    """Refresh an Instagram long-lived access token (valid for 60 days)."""
    if not _is_instagram_login_token(token):
        return token  # Page tokens from a long-lived user token never expire.
    try:
        data = await _request(
            "GET",
            "refresh_access_token",
            token,
            params={"grant_type": "ig_refresh_token", "access_token": token},
        )
        new_token = data.get("access_token")
        return str(new_token) if new_token else None
    except MetaAPIError:
        return None
