"""Web Push (VAPID) key management and notification delivery for PWA clients."""

import asyncio
import base64
import json
import logging
import os
from typing import Any
from urllib.parse import urlencode, urlsplit

from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid
from pywebpush import WebPushException, webpush
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal
from app.models.lead import Lead
from app.models.project import Project
from app.models.push import PushSubscription
from app.models.setting import AppSetting
from app.models.team import ProjectMember, TeamUser
from app.services.chat_access import who_can_see

logger = logging.getLogger(__name__)

VAPID_PRIV_KEY = "vapid_private_pem"
VAPID_PUB_KEY = "vapid_public_key"


# The browsers' own notification services. We never send to any other address: a made-up one
# could point at a private machine next to our server.
_PUSH_HOSTS = (
    "fcm.googleapis.com", "android.googleapis.com", "jmt17.google.com",
    "push.services.mozilla.com", "notify.windows.com", "push.apple.com",
)


def is_push_service(endpoint: str) -> bool:
    try:
        parts = urlsplit(endpoint)
        host, port = parts.hostname or "", parts.port
    except ValueError:
        return False
    return (
        parts.scheme == "https"
        and port in (None, 443)
        and any(host == h or host.endswith("." + h) for h in _PUSH_HOSTS)
    )


async def ensure_vapid_keys(db: AsyncSession) -> tuple[str, str]:
    """Return (private_pem, public_b64) VAPID pair, generating and storing once if absent."""
    priv_row = await db.scalar(select(AppSetting).where(AppSetting.key == VAPID_PRIV_KEY))
    pub_row = await db.scalar(select(AppSetting).where(AppSetting.key == VAPID_PUB_KEY))
    if priv_row and priv_row.value and pub_row and pub_row.value:
        return priv_row.value, pub_row.value

    vapid = Vapid()
    vapid.generate_keys()
    raw_pub = vapid.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    pub_b64 = base64.urlsafe_b64encode(raw_pub).rstrip(b"=").decode("ascii")
    priv_pem = vapid.private_pem().decode("ascii")

    if priv_row is None:
        db.add(AppSetting(key=VAPID_PRIV_KEY, value=priv_pem))
    else:
        priv_row.value = priv_pem
    if pub_row is None:
        db.add(AppSetting(key=VAPID_PUB_KEY, value=pub_b64))
    else:
        pub_row.value = pub_b64
    await db.commit()
    return priv_pem, pub_b64


def _send_one(sub: PushSubscription, payload: str, priv_pem: str, sub_claim: str) -> int | None:
    """Send a single Web Push synchronously; return HTTP status on failure (e.g. 410), else None."""
    try:
        vapid = Vapid.from_pem(priv_pem.encode("ascii"))
        webpush(
            subscription_info={
                "endpoint": sub.endpoint,
                "keys": {"p256dh": sub.p256dh, "auth": sub.auth},
            },
            data=payload,
            vapid_private_key=vapid,
            vapid_claims={"sub": sub_claim},
            timeout=8,
        )
        return None
    except WebPushException as exc:
        code = exc.response.status_code if exc.response is not None else None
        logger.warning("WebPush failed for sub %s (status=%s): %s", sub.id, code, exc)
        return code
    except Exception as exc:
        logger.warning("WebPush error for sub %s: %s", sub.id, exc)
        return None


async def deliver_to_subs(
    db: AsyncSession, subs: list[PushSubscription], title: str, body: str, tag: str, url: str
) -> int:
    """Deliver a Web Push notification to the given subscriptions and prune expired ones."""
    subs = [s for s in subs if is_push_service(s.endpoint)]  # also those saved before the check
    if not subs:
        return 0
    priv_pem, _ = await ensure_vapid_keys(db)
    settings = get_settings()
    sub_claim = f"mailto:{settings.ADMIN_USERNAME}@localhost"
    payload = json.dumps({"title": title, "body": body, "tag": tag, "url": url})

    results = await asyncio.gather(
        *(asyncio.to_thread(_send_one, s, payload, priv_pem, sub_claim) for s in subs)
    )
    stale_ids = [s.id for s, code in zip(subs, results, strict=True) if code in (404, 410)]
    if stale_ids:
        await db.execute(delete(PushSubscription).where(PushSubscription.id.in_(stale_ids)))
        await db.commit()
    return sum(1 for code in results if code is None)


async def visible_subs(
    db: AsyncSession, project_id: int, subscriber_id: str, subs: list[PushSubscription]
) -> list[PushSubscription]:
    """Drop the devices of team-only teammates who can't open this chat."""
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project_id, Lead.subscriber_id == subscriber_id)
    )
    allowed = set(await who_can_see(db, project_id, lead, [s.username for s in subs]))
    return [s for s in subs if s.username in allowed]


async def project_recipients(db: AsyncSession, project_id: int) -> list[PushSubscription]:
    """Return all active push subscriptions for admin + teammates assigned to project_id."""
    admin_uname = get_settings().ADMIN_USERNAME
    teammates = list(
        (
            await db.scalars(
                select(TeamUser.username)
                .join(ProjectMember, ProjectMember.user_id == TeamUser.id)
                .where(ProjectMember.project_id == project_id, TeamUser.is_active.is_(True))
            )
        ).all()
    )
    usernames = list(dict.fromkeys([admin_uname, *teammates]))
    return list(
        (
            await db.scalars(
                select(PushSubscription).where(PushSubscription.username.in_(usernames))
            )
        ).all()
    )


def _format_event(
    project_name: str,
    lead: Lead | None,
    subscriber_id: str,
    event_type: str,
    data: dict[str, Any],
) -> tuple[str, str, str] | None:
    who = (
        (lead.first_name if lead else None)
        or (f"@{lead.username}" if lead and lead.username else None)
        or (lead.email if lead else None)
        or ("Instagram user" if lead and lead.channel == "instagram" else "Website visitor")
    )
    if event_type == "message.created" and data.get("role") == "lead":
        text = str(data.get("text") or "").strip()
        if not text:
            sources = data.get("sources") or []
            text = "Sent a photo or file" if sources else "Sent a message"
        body = text[:140] + ("…" if len(text) > 140 else "")
        return f"{who} · {project_name}", body, f"ha-{subscriber_id}"
    if event_type == "ticket.updated" and data.get("status") == "open":
        num = data.get("number") or data.get("id")
        subj = str(data.get("subject") or "New support ticket")
        return f"New Ticket #{num} · {project_name}", f"{who}: {subj[:120]}", f"ha-tkt-{num}"
    return None


async def send_mention_push(
    project_id: int, subscriber_id: str, usernames: list[str], author: str, text: str
) -> None:
    """Background task: alert teammates who were @mentioned in an internal note."""
    if os.getenv("PYTEST_CURRENT_TEST") or not usernames:
        return
    try:
        async with AsyncSessionLocal() as db:
            subs = list(
                (
                    await db.scalars(
                        select(PushSubscription).where(PushSubscription.username.in_(usernames))
                    )
                ).all()
            )
            subs = await visible_subs(db, project_id, subscriber_id, subs)
            if not subs:
                return
            project = await db.scalar(select(Project).where(Project.id == project_id))
            title = f"{author} mentioned you · {project.name if project else 'HelpAssist'}"
            body = text[:140] + ("…" if len(text) > 140 else "")
            url = "/inbox?" + urlencode({"project_id": str(project_id), "sub": subscriber_id})
            await deliver_to_subs(db, subs, title, body, f"ha-mention-{subscriber_id}", url)
    except Exception as exc:
        logger.debug("Mention push skipped: %s", exc)


async def send_project_push(
    project_id: int, subscriber_id: str, event_type: str, data: dict[str, Any]
) -> None:
    """Background task: push a mobile/desktop alert for new visitor messages or open tickets."""
    if os.getenv("PYTEST_CURRENT_TEST"):
        return
    try:
        async with AsyncSessionLocal() as db:
            subs = await visible_subs(
                db, project_id, subscriber_id, await project_recipients(db, project_id)
            )
            if not subs:
                return
            project = await db.scalar(select(Project).where(Project.id == project_id))
            lead = await db.scalar(
                select(Lead).where(
                    Lead.project_id == project_id, Lead.subscriber_id == subscriber_id
                )
            )
            formatted = _format_event(
                project.name if project else "HelpAssist",
                lead,
                subscriber_id,
                event_type,
                data,
            )
            if formatted is None:
                return
            title, body, tag = formatted
            url = "/inbox?" + urlencode({"project_id": str(project_id), "sub": subscriber_id})
            await deliver_to_subs(db, subs, title, body, tag, url)
    except Exception as exc:
        logger.debug("Push dispatch skipped: %s", exc)
