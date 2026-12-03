"""Tests for inbox entry_source, teammate assignment, and normalized message attachments."""

from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.flow import Flow
from app.models.lead import Lead
from app.models.message import MediaCache, Message
from app.models.project import Project
from app.services.comments import handle_comment
from app.services.meta.parser import ParsedComment
from app.workers.tasks import _process_entry


async def _login_admin(client: AsyncClient) -> None:
    s = get_settings()
    resp = await client.post(
        "/api/auth/login",
        json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD},
    )
    assert resp.status_code == 200


async def test_widget_entry_source_captured_and_returned(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    p = Project(
        name="Shop",
        widget_origins=["https://shop.example"],
    )
    db_session.add(p)
    await db_session.commit()

    sess = await api_client.post(
        f"/api/widget/{p.widget_key}/session",
        json={},
        headers={"Origin": "https://shop.example"},
    )
    assert sess.status_code == 200
    token = sess.json()["token"]
    subscriber_id = f"web:{sess.json()['visitor_id']}"

    m1 = await api_client.post(
        "/api/widget/messages",
        json={
            "token": token,
            "text": "Hi there!",
            "page": "https://shop.example/pricing?utm_source=google&utm_medium=cpc&utm_campaign=launch",
            "referrer": "https://www.google.com/",
        },
        headers={"Origin": "https://shop.example"},
    )
    assert m1.status_code == 200

    # Second message from a different page must NOT overwrite initial entry_source
    m2 = await api_client.post(
        "/api/widget/messages",
        json={
            "token": token,
            "text": "Still here",
            "page": "https://shop.example/contact",
        },
        headers={"Origin": "https://shop.example"},
    )
    assert m2.status_code == 200

    await _login_admin(api_client)
    threads = (
        await api_client.get("/api/inbox/threads", headers={"X-Project-Id": str(p.id)})
    ).json()
    assert len(threads) == 1
    assert threads[0]["entry_source"] == {
        "type": "web_widget",
        "label": "Web · google",
        "utm_source": "google",
        "utm_medium": "cpc",
        "utm_campaign": "launch",
        "referrer": "https://www.google.com/",
        "page": "https://shop.example/pricing?utm_source=google&utm_medium=cpc&utm_campaign=launch",
    }

    thread = (
        await api_client.get(
            f"/api/inbox/threads/{subscriber_id}", headers={"X-Project-Id": str(p.id)}
        )
    ).json()
    assert thread["lead"]["entry_source"] == threads[0]["entry_source"]


async def test_comment_and_dm_entry_sources(
    db_session: AsyncSession, fake_redis: object
) -> None:
    p = Project(name="IG Brand", ig_token="tok", ig_user_id="ig_1")
    db_session.add(p)
    await db_session.flush()

    comment_flow = Flow(
        project_id=p.id,
        name="Reel Guide",
        trigger_type="comment",
        keyword="guide",
        media_id="media_99",
        enabled=True,
        status="published",
        published_graph={"nodes": [], "edges": []},
    )
    dm_flow = Flow(
        project_id=p.id,
        name="Pricing DM",
        trigger_type="dm_keyword",
        keyword="price",
        enabled=True,
        status="published",
        published_graph={"nodes": [], "edges": []},
    )
    db_session.add_all([comment_flow, dm_flow])
    await db_session.commit()

    with patch("app.services.comments.start_flow_for_lead", AsyncMock(return_value=True)):
        status = await handle_comment(
            db_session,
            ParsedComment(
                comment_id="c_1",
                subscriber_id="ig_user_1",
                username="alice",
                media_id="media_99",
                text="send guide",
                created_at_ms=1000,
            ),
            project=p,
            flows=[comment_flow, dm_flow],
            hourly_dm_limit=100,
            now_ms=1000,
        )
    assert status == "sent"
    lead1 = await db_session.scalar(
        select(Lead).where(Lead.project_id == p.id, Lead.subscriber_id == "ig_user_1")
    )
    assert lead1 is not None
    assert lead1.metadata_json["entry_source"] == {
        "type": "ig_comment",
        "label": "IG Reel/Post Comment",
        "flow_name": "Reel Guide",
        "media_id": "media_99",
        "keyword": "guide",
    }

    # Inbound DM keyword trigger + Story reply
    payload = {
        "object": "instagram",
        "entry": [
            {
                "id": "ig_1",
                "messaging": [
                    {
                        "sender": {"id": "ig_user_2"},
                        "recipient": {"id": "ig_1"},
                        "timestamp": 2000,
                        "message": {"mid": "m_kw", "text": "What is the price?"},
                    },
                    {
                        "sender": {"id": "ig_user_3"},
                        "recipient": {"id": "ig_1"},
                        "timestamp": 3000,
                        "message": {
                            "mid": "m_story",
                            "text": "Love this!",
                            "reply_to": {"story": {"url": "https://cdn.example/story.jpg"}},
                        },
                    },
                ],
            }
        ],
    }
    with (
        patch("app.workers.tasks.fetch_profile", AsyncMock(return_value=None)),
        patch("app.workers.tasks.start_flow_for_lead", AsyncMock(return_value=True)),
        patch("app.workers.tasks.run_bot", AsyncMock()),
    ):
        await _process_entry(db_session, p, payload, 3000, AsyncMock())

    lead2 = await db_session.scalar(
        select(Lead).where(Lead.project_id == p.id, Lead.subscriber_id == "ig_user_2")
    )
    assert lead2 is not None
    assert lead2.metadata_json["entry_source"] == {
        "type": "ig_dm_keyword",
        "label": "DM Keyword Trigger",
        "flow_name": "Pricing DM",
        "keyword": "price",
    }

    lead3 = await db_session.scalar(
        select(Lead).where(Lead.project_id == p.id, Lead.subscriber_id == "ig_user_3")
    )
    assert lead3 is not None
    assert lead3.metadata_json["entry_source"] == {
        "type": "ig_story_reply",
        "label": "IG Story Reply",
        "story_url": "https://cdn.example/story.jpg",
    }


async def test_teammate_assignment_and_current_user(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    p = Project(name="Agency")
    db_session.add(p)
    await db_session.flush()
    db_session.add(
        Lead(
            project_id=p.id,
            subscriber_id="web:l1",
            channel="web",
            first_name="Bob",
            last_inbound_at=5000,
        )
    )
    await db_session.commit()

    await _login_admin(api_client)
    created = await api_client.post(
        "/api/team",
        json={
            "username": "priya",
            "display_name": "Priya",
            "password": "secret-password",
            "project_ids": [p.id],
        },
    )
    assert created.status_code == 201

    team = (await api_client.get("/api/inbox/team", headers={"X-Project-Id": str(p.id)})).json()
    assert [u["username"] for u in team] == [get_settings().ADMIN_USERNAME, "priya"]

    # Invalid teammate rejected
    bad = await api_client.patch(
        "/api/inbox/threads/web:l1",
        json={"assigned_to": "nonexistent"},
        headers={"X-Project-Id": str(p.id)},
    )
    assert bad.status_code == 400

    # Assign to priya
    assigned = await api_client.patch(
        "/api/inbox/threads/web:l1",
        json={"assigned_to": "priya"},
        headers={"X-Project-Id": str(p.id)},
    )
    assert assigned.status_code == 200
    assert assigned.json()["assigned_to"] == "priya"

    # Updating stage without assigned_to preserves assignment
    stage_only = await api_client.patch(
        "/api/inbox/threads/web:l1",
        json={"stage": "qualified"},
        headers={"X-Project-Id": str(p.id)},
    )
    assert stage_only.status_code == 200
    assert stage_only.json()["assigned_to"] == "priya"

    # Log in as priya and verify current_user & assigned_to
    await api_client.post("/api/auth/logout")
    await api_client.post(
        "/api/auth/login",
        json={"username": "priya", "password": "secret-password"},
    )
    threads = (
        await api_client.get("/api/inbox/threads", headers={"X-Project-Id": str(p.id)})
    ).json()
    assert threads[0]["assigned_to"] == "priya"
    assert threads[0]["current_user"] == "priya"

    thread = (
        await api_client.get("/api/inbox/threads/web:l1", headers={"X-Project-Id": str(p.id)})
    ).json()
    assert thread["current_user"] == "priya"
    assert thread["lead"]["assigned_to"] == "priya"
    assert thread["lead"]["current_user"] == "priya"

    # Unassign
    unassigned = await api_client.patch(
        "/api/inbox/threads/web:l1",
        json={"assigned_to": None},
        headers={"X-Project-Id": str(p.id)},
    )
    assert unassigned.status_code == 200
    assert unassigned.json()["assigned_to"] is None


async def test_get_thread_normalizes_attachments_and_media_cache(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    p = Project(name="Media Brand")
    db_session.add(p)
    await db_session.flush()
    db_session.add(
        Lead(
            project_id=p.id,
            subscriber_id="ig:m1",
            channel="instagram",
            last_inbound_at=5000,
        )
    )
    db_session.add_all(
        [
            Message(
                project_id=p.id,
                subscriber_id="ig:m1",
                role="lead",
                text="",
                mid="mid_meta",
                attachments=[{"type": "image", "payload": {"url": "https://lookaside.fb/img.jpg"}}],
                created_at_ms=1000,
            ),
            Message(
                project_id=p.id,
                subscriber_id="ig:m1",
                role="lead",
                text="",
                mid="mid_cached",
                attachments=[{"type": "video"}],
                created_at_ms=2000,
            ),
            MediaCache(
                mid="mid_cached",
                cloudinary_url="https://res.cloudinary.com/demo/video/upload/v1/clip.mp4",
                media_type="video",
            ),
        ]
    )
    await db_session.commit()

    await _login_admin(api_client)
    thread = (
        await api_client.get("/api/inbox/threads/ig:m1", headers={"X-Project-Id": str(p.id)})
    ).json()
    assert len(thread["messages"]) == 2
    assert thread["messages"][0]["attachments"][0]["url"] == "https://lookaside.fb/img.jpg"
    assert thread["messages"][0]["attachments"][0]["type"] == "image"
    assert (
        thread["messages"][1]["attachments"][0]["url"]
        == "https://res.cloudinary.com/demo/video/upload/v1/clip.mp4"
    )
    assert thread["messages"][1]["attachments"][0]["type"] == "video"
