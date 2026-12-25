"""Updates: the team writes posts, the chatbot shows the live ones, visitors react."""

import time
from typing import Any

import fakeredis.aioredis
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.project import Project
from app.services import updates as svc

SITE = "https://shop.example.com"
HDR = {"Origin": SITE}
ME, OTHER = "visitor-one", "visitor-two"


async def _setup(client: AsyncClient, db: AsyncSession, name: str = "Shop") -> Project:
    project = Project(name=name, widget_key=f"{name.lower()}-key", widget_origins=[SITE])
    db.add(project)
    await db.commit()
    s = get_settings()
    resp = await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert resp.status_code == 200
    client.headers["X-Project-Id"] = str(project.id)
    return project


async def _new(client: AsyncClient, **body: Any) -> dict[str, Any]:
    resp = await client.post("/api/updates", json={"title": "News", **body})
    assert resp.status_code == 201, resp.text
    return dict(resp.json())


def test_settings_are_cleaned() -> None:
    s = svc.clean_settings(
        {
            "name": "  What’s   new with us today ",
            "icon": "x",
            "layout": "huge",
            "emojis": ["👍", "<b>"],
        }
    )
    assert s["name"] == "What’s new wit" and s["icon"] == "megaphone" and s["layout"] == "large"
    assert s["emojis"] == ["👍"] and s["enabled"] is False
    assert svc.clean_web_url("example.com/sale") == "https://example.com/sale"
    assert svc.clean_web_url("javascript:alert(1)") == svc.clean_web_url("//evil.com") == ""


async def test_only_live_posts_reach_the_chatbot(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    await _setup(api_client, db_session)
    cfg_url, feed_url = "/api/widget/shop-key/config", "/api/widget/shop-key/updates"
    now = int(time.time() * 1000)
    old = await _new(api_client, title="Old", published=True, published_at_ms=now - 9000)
    new = await _new(
        api_client,
        title="  New   thing ",
        body_html="<p>Hello <b>you</b></p><script>alert(1)</script>",
        button_url="shop.example.com/new",
        published=True,
    )
    draft = await _new(api_client, title="Draft")
    later = await _new(api_client, title="Later", published=True, published_at_ms=now + 9_000_000)
    assert [x["status"] for x in (old, new, draft, later)] == ["live", "live", "draft", "scheduled"]
    assert new["title"] == "New thing" and "script" not in new["body_html"]
    # The list stays light: the full text only comes with the one that is opened.
    rows = (await api_client.get("/api/updates")).json()["updates"]
    assert len(rows) == 4 and all("body_html" not in r for r in rows)
    one = await api_client.get(f"/api/updates/{new['id']}")
    assert one.json()["body_html"] == new["body_html"]

    # Off until switched on.
    assert (await api_client.get(cfg_url, headers=HDR)).json()["updates"] is None
    assert (await api_client.get(feed_url, headers=HDR)).status_code == 404
    on = await api_client.put("/api/updates/settings", json={"enabled": True, "name": "News"})
    assert on.json()["enabled"] is True and on.json()["emojis"] == list(svc.EMOJIS[:5])
    cfg = (await api_client.get(cfg_url, headers=HDR)).json()["updates"]
    assert cfg["name"] == "News" and cfg["latest"]["title"] == "New thing"

    feed = (await api_client.get(feed_url, headers=HDR)).json()
    assert [u["title"] for u in feed["updates"]] == ["New thing", "Old"] and feed["more"] is False
    assert feed["updates"][0]["summary"] == "Hello you"
    await api_client.patch(f"/api/updates/{old['id']}", json={"pinned": True})
    feed = (await api_client.get(feed_url, headers=HDR)).json()
    assert [u["title"] for u in feed["updates"]] == ["Old", "New thing"]

    one = (await api_client.get(f"{feed_url}/{new['id']}", headers=HDR)).json()
    assert one["button_url"] == "https://shop.example.com/new"
    for hidden in (draft, later):
        assert (await api_client.get(f"{feed_url}/{hidden['id']}", headers=HDR)).status_code == 404
    evil = await api_client.get(feed_url, headers={"Origin": "https://evil.example"})
    assert evil.status_code == 403

    for kind in ("view", "click"):
        res = await api_client.post(f"{feed_url}/{new['id']}/{kind}", headers=HDR)
        assert res.status_code == 204
    mine = (await api_client.get("/api/updates")).json()["updates"]
    assert [u["status"] for u in mine] == ["scheduled", "draft", "live", "live"]
    assert next((u["views"], u["clicks"]) for u in mine if u["id"] == new["id"]) == (1, 1)


async def test_reactions_count_each_visitor_once(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    await _setup(api_client, db_session)
    await api_client.put("/api/updates/settings", json={"enabled": True, "emojis": ["👍", "🎉"]})
    post = await _new(api_client, published=True)
    url = f"/api/widget/shop-key/updates/{post['id']}/react"

    async def react(visitor: str, emoji: str = "👍", on: bool = True) -> Any:
        body = {"visitor": visitor, "emoji": emoji, "on": on}
        return await api_client.post(url, json=body, headers=HDR)

    await react(ME)
    again = await react(ME)
    assert again.status_code == 200 and again.json() == {"reactions": {"👍": 1}, "mine": ["👍"]}
    assert (await react(OTHER)).json()["reactions"] == {"👍": 2}
    assert (await react(ME, on=False)).json() == {"reactions": {"👍": 1}, "mine": []}
    assert (await react(ME, "🚀")).status_code == 400  # not one of the emojis offered
    assert (await react("no")).status_code == 422

    await api_client.put("/api/updates/settings", json={"reactions": False})
    assert (await react(ME)).status_code == 400
    assert (await api_client.delete(f"/api/updates/{post['id']}")).status_code == 204
    assert (await api_client.get("/api/updates")).json()["updates"] == []


async def test_projects_are_separate_and_other_saves_keep_the_settings(
    api_client: AsyncClient, db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    first = await _setup(api_client, db_session)
    post = await _new(api_client)
    await api_client.put("/api/updates/settings", json={"enabled": True})
    # The settings page sends back everything it loaded earlier, with Updates still off.
    stale = {"widget_settings": {"title": "Hi", "updates": {"enabled": False}}}
    saved = (await api_client.patch(f"/api/projects/{first.id}", json=stale)).json()
    assert saved["widget_settings"]["title"] == "Hi"
    assert saved["widget_settings"]["updates"]["enabled"] is True

    await _setup(api_client, db_session, "Other")
    assert (await api_client.get("/api/updates")).json()["updates"] == []
    patch = await api_client.patch(f"/api/updates/{post['id']}", json={"title": "Mine"})
    assert patch.status_code == 404
    empty = await api_client.post("/api/updates", json={"title": "   "})
    assert empty.status_code == 400
