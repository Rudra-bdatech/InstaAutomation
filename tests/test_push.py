"""Tests for PWA Web Push VAPID keys, subscriptions, recipient scoping, and pruning."""

import json
from typing import Any
from unittest.mock import MagicMock, patch

from httpx import AsyncClient
from pywebpush import WebPushException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.project import Project
from app.models.push import PushSubscription
from app.models.team import ProjectMember, TeamUser
from app.services.push import deliver_to_subs, project_recipients


async def _login_admin(client: AsyncClient) -> None:
    s = get_settings()
    r = await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert r.status_code == 200


async def test_push_subscribe_and_project_scoping(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    p1 = Project(name="Brand A")
    p2 = Project(name="Brand B")
    db_session.add_all([p1, p2])
    await db_session.commit()

    await _login_admin(api_client)
    # Create teammate 1 on p1, teammate 2 on p2
    r1 = await api_client.post(
        "/api/team",
        json={
            "username": "alice",
            "display_name": "Alice",
            "password": "secret-password",
            "project_ids": [p1.id],
        },
    )
    r2 = await api_client.post(
        "/api/team",
        json={
            "username": "bob",
            "display_name": "Bob",
            "password": "secret-password",
            "project_ids": [p2.id],
        },
    )
    assert r1.status_code == 201 and r2.status_code == 201

    # Admin gets VAPID key & subscribes
    vk = await api_client.get("/api/push/vapid-key")
    assert vk.status_code == 200
    assert len(vk.json()["public_key"]) >= 40
    assert vk.json()["subscribed"] is False

    sub_admin = await api_client.post(
        "/api/push/subscribe",
        json={
            "endpoint": "https://fcm.googleapis.com/admin-1",
            "keys": {"p256dh": "BAdminKey12345678", "auth": "auth1234"},
        },
    )
    assert sub_admin.status_code == 200
    assert (await api_client.get("/api/push/vapid-key")).json()["subscribed"] is True

    # Alice & Bob subscribe
    for uname, ep in [("alice", "https://fcm.googleapis.com/alice-1"), ("bob", "https://fcm.googleapis.com/bob-1")]:
        await api_client.post("/api/auth/logout")
        assert (
            await api_client.post(
                "/api/auth/login", json={"username": uname, "password": "secret-password"}
            )
        ).status_code == 200
        assert (
            await api_client.post(
                "/api/push/subscribe",
                json={
                    "endpoint": ep,
                    "keys": {"p256dh": f"Key-{uname}-123456", "auth": "auth1234"},
                },
            )
        ).status_code == 200

    # p1 recipients should be admin + alice (NOT bob)
    p1_subs = await project_recipients(db_session, p1.id)
    assert sorted(s.username for s in p1_subs) == ["admin", "alice"]

    # Unsubscribe bob
    unsub = await api_client.post(
        "/api/push/unsubscribe", json={"endpoint": "https://fcm.googleapis.com/bob-1"}
    )
    assert unsub.status_code == 200
    remaining = list((await db_session.scalars(select(PushSubscription))).all())
    assert sorted(s.username for s in remaining) == ["admin", "alice"]


async def test_deliver_and_prune_expired_subscription(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _login_admin(api_client)
    for ep in ("https://fcm.googleapis.com/ok-1", "https://fcm.googleapis.com/gone-2"):
        assert (
            await api_client.post(
                "/api/push/subscribe",
                json={"endpoint": ep, "keys": {"p256dh": "BKey1234567890", "auth": "auth1234"}},
            )
        ).status_code == 200

    subs = list((await db_session.scalars(select(PushSubscription).order_by(PushSubscription.id))).all())
    assert len(subs) == 2

    def fake_webpush(subscription_info: dict[str, Any], data: str, **kwargs: Any) -> None:
        if subscription_info["endpoint"].endswith("gone-2"):
            resp = MagicMock()
            resp.status_code = 410
            raise WebPushException("Gone", response=resp)

    with patch("app.services.push.webpush", side_effect=fake_webpush) as mocked:
        sent = await deliver_to_subs(
            db_session, subs, "Visitor", "Hello!", "ha-1", "/inbox?sub=web:1"
        )
    assert sent == 1
    assert mocked.call_count == 2
    payload = json.loads(mocked.call_args_list[0].kwargs["data"])
    assert payload == {
        "title": "Visitor",
        "body": "Hello!",
        "tag": "ha-1",
        "url": "/inbox?sub=web:1",
    }

    # 410 Gone subscription must be pruned automatically
    after = list((await db_session.scalars(select(PushSubscription))).all())
    assert [s.endpoint for s in after] == ["https://fcm.googleapis.com/ok-1"]
