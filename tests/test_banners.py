"""Website banners: admin set-up, what the website receives, stats and collected emails."""

import asyncio
import time

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.project import Project
from app.services import banners as svc

SITE = "https://shop.example.com"


async def _setup(client: AsyncClient, db: AsyncSession) -> Project:
    project = Project(
        name="Shop", widget_key="shop-key", widget_origins=[SITE],
        widget_settings={"banners_enabled": True},
    )
    db.add(project)
    await db.commit()
    s = get_settings()
    resp = await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert resp.status_code == 200
    client.headers["X-Project-Id"] = str(project.id)
    return project


def test_design_is_cleaned() -> None:
    d = svc.clean_design({
        "text": "  Sale   ends Sunday  ", "placement": "middle", "bg_color": "red",
        "text_color": "#FFFFFF", "link_url": "javascript:alert(1)", "delay_seconds": 999,
        "pages_only": ["/shop", "/shop", ""], "unknown": 1,
    })
    assert d["text"] == "Sale ends Sunday"
    assert d["placement"] == "top" and d["bg_color"] == "#111827" and d["text_color"] == "#FFFFFF"
    assert d["link_url"] == "" and d["delay_seconds"] == 120 and d["pages_only"] == ["/shop"]
    # Links typed without https:// get it added; anything that isn't a web address is dropped.
    for typed, saved in [("example.com/sale", "https://example.com/sale"), ("/sale", "/sale"),
                         ("mailto:a@b.co", ""), ("hello there", "")]:
        assert svc.clean_design({"text": "t", "link_url": typed})["link_url"] == saved
    assert "unknown" not in d
    with pytest.raises(svc.BannerError, match="message"):
        svc.clean_design({"text": " "})
    with pytest.raises(svc.BannerError, match="link"):
        svc.clean_design({"text": "Hi", "action": "link"})


async def test_admin_makes_banners_and_the_website_gets_live_ones(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _setup(api_client, db_session)
    now = int(time.time() * 1000)
    live = await api_client.post("/api/banners", json={
        "name": "Sale", "enabled": True,
        "design": {"text": "Sale ends Sunday", "action": "link", "link_url": "https://x.com/sale"},
    })
    assert live.status_code == 201 and live.json()["status"] == "live"
    off = await api_client.post("/api/banners", json={"name": "Draft", "design": {"text": "Soon"}})
    later = await api_client.post("/api/banners", json={
        "name": "Later", "enabled": True, "design": {"text": "Next week"},
        "starts_at_ms": now + 86_400_000,
    })
    ended = await api_client.post("/api/banners", json={
        "name": "Old", "enabled": True, "design": {"text": "Old"},
        "starts_at_ms": now - 2 * 86_400_000, "ends_at_ms": now - 86_400_000,
    })
    assert [b.json()["status"] for b in (off, later, ended)] == ["off", "scheduled", "ended"]
    bad_dates = await api_client.post("/api/banners", json={
        "name": "X", "design": {"text": "x"}, "starts_at_ms": now, "ends_at_ms": now - 1,
    })
    assert bad_dates.status_code == 400
    no_text = await api_client.post("/api/banners", json={"name": "X", "design": {}})
    assert no_text.status_code == 400

    config = (await api_client.get(
        "/api/widget/shop-key/config", headers={"Origin": SITE}
    )).json()
    assert [b["text"] for b in config["banners"]] == ["Sale ends Sunday"]
    sent = config["banners"][0]
    assert sent["id"] == live.json()["id"] and sent["link_url"] == "https://x.com/sale"
    assert "views" not in sent and "name" not in sent  # the website only gets what it shows

    # Editing the design makes a new version (so visitors who closed it see the change).
    version = sent["version"]
    await asyncio.sleep(0.01)
    edited = await api_client.patch(f"/api/banners/{sent['id']}", json={
        "design": {**live.json()["design"], "text": "Sale ends Monday"},
    })
    assert edited.status_code == 200
    again = (await api_client.get("/api/widget/shop-key/config", headers={"Origin": SITE}))
    assert again.json()["banners"][0]["version"] > version

    # Order decides which banner wins.
    ids = [b["id"] for b in (await api_client.get("/api/banners")).json()]
    await api_client.put("/api/banners/order", json={"ids": list(reversed(ids))})
    assert [b["id"] for b in (await api_client.get("/api/banners")).json()] == ids[::-1]

    assert (await api_client.delete(f"/api/banners/{sent['id']}")).status_code == 204
    config = (await api_client.get("/api/widget/shop-key/config", headers={"Origin": SITE}))
    assert config.json()["banners"] == []


async def test_stats_and_emails(api_client: AsyncClient, db_session: AsyncSession) -> None:
    await _setup(api_client, db_session)
    banner = (await api_client.post("/api/banners", json={
        "name": "Newsletter", "enabled": True,
        "design": {"text": "Get 10% off", "action": "email", "button_label": "Subscribe"},
    })).json()
    plain = (await api_client.post("/api/banners", json={
        "name": "Plain", "enabled": True, "design": {"text": "Hello", "placement": "bottom"},
    })).json()
    url = "/api/widget/shop-key"
    site = {"Origin": SITE}
    for kind in ("view", "view", "click", "close"):
        r = await api_client.post(f"{url}/banner-event", json={"banner_id": banner["id"],
                                  "kind": kind}, headers=site)
        assert r.status_code == 204
    other_site = await api_client.post(f"{url}/banner-event", json={
        "banner_id": banner["id"], "kind": "view"}, headers={"Origin": "https://evil.example"})
    assert other_site.status_code == 403

    for email in ("Asha@Example.com", "asha@example.com", "ravi@example.com"):
        r = await api_client.post(f"{url}/banner-email", json={
            "banner_id": banner["id"], "email": email, "page": SITE + "/shop",
        }, headers=site)
        assert r.status_code == 200
    bad = await api_client.post(f"{url}/banner-email", json={
        "banner_id": banner["id"], "email": "nope"}, headers=site)
    assert bad.status_code == 400
    not_asked = await api_client.post(f"{url}/banner-email", json={
        "banner_id": plain["id"], "email": "a@b.co"}, headers=site)
    assert not_asked.status_code == 400

    row = next(b for b in (await api_client.get("/api/banners")).json() if b["id"] == banner["id"])
    assert (row["views"], row["clicks"], row["closes"], row["signups"]) == (2, 3, 1, 2)
    emails = (await api_client.get(f"/api/banners/{banner['id']}/signups")).json()
    assert [e["email"] for e in emails] == ["ravi@example.com", "asha@example.com"]
    csv = (await api_client.get(f"/api/banners/{banner['id']}/signups.csv")).text
    assert "asha@example.com" in csv and csv.splitlines()[0].endswith("Email,Page,Date (UTC)")

    reset = (await api_client.post(f"/api/banners/{banner['id']}/reset-stats")).json()
    assert (reset["views"], reset["clicks"], reset["signups"]) == (0, 0, 2)

    # A switched-off banner no longer counts anything.
    await api_client.patch(f"/api/banners/{banner['id']}", json={"enabled": False})
    gone = await api_client.post(f"{url}/banner-event", json={
        "banner_id": banner["id"], "kind": "view"}, headers=site)
    assert gone.status_code == 404


async def test_only_admins(api_client: AsyncClient, db_session: AsyncSession) -> None:
    project = await _setup(api_client, db_session)
    await api_client.post("/api/team", json={
        "username": "priya", "display_name": "Priya", "password": "secret-password",
        "project_ids": [project.id],
    })
    await api_client.post("/api/auth/logout")
    await api_client.post(
        "/api/auth/login", json={"username": "priya", "password": "secret-password"}
    )
    assert (await api_client.get("/api/banners")).status_code == 403


async def test_banners_switched_off_in_settings(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Off in Settings: the website gets no banners and their buttons stop counting."""
    project = await _setup(api_client, db_session)
    made = await api_client.post("/api/banners", json={
        "name": "Sale", "enabled": True, "design": {"text": "Sale", "action": "chat"},
    })
    banner_id = made.json()["id"]
    resp = await api_client.patch(
        f"/api/projects/{project.id}",
        json={"widget_settings": {**(project.widget_settings or {}), "banners_enabled": False}},
    )
    assert resp.status_code == 200
    listed = (await api_client.get("/api/projects")).json()
    assert next(p for p in listed if p["id"] == project.id)["banners_enabled"] is False
    config = (await api_client.get(
        "/api/widget/shop-key/config", headers={"Origin": SITE}
    )).json()
    assert config["banners"] == []
    event = await api_client.post(
        "/api/widget/shop-key/banner-event",
        json={"banner_id": banner_id, "kind": "click"}, headers={"Origin": SITE},
    )
    assert event.status_code == 404
    # The banner itself is kept, ready for when banners are switched back on.
    assert [b["id"] for b in (await api_client.get("/api/banners")).json()] == [banner_id]


async def test_max_banners_limit_and_partial_date_validation(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _setup(api_client, db_session)
    now = int(time.time() * 1000)
    first = await api_client.post(
        "/api/banners",
        json={
            "name": "Scheduled",
            "enabled": True,
            "design": {"text": "Sale", "action": "email"},
            "starts_at_ms": now + 10_000,
        },
    )
    assert first.status_code == 201
    bid = first.json()["id"]

    # Updating only ends_at_ms to be <= existing starts_at_ms is rejected.
    bad_patch = await api_client.patch(f"/api/banners/{bid}", json={"ends_at_ms": now + 5_000})
    assert bad_patch.status_code == 400

    # Non-http(s) page URLs on banner-email are dropped rather than stored.
    sub = await api_client.post(
        "/api/widget/shop-key/banner-email",
        json={"banner_id": bid, "email": "test@example.com", "page": "javascript:alert(1)"},
        headers={"Origin": SITE},
    )
    assert sub.status_code == 404  # scheduled in future -> not live yet
    await api_client.patch(f"/api/banners/{bid}", json={"starts_at_ms": None})
    sub_live = await api_client.post(
        "/api/widget/shop-key/banner-email",
        json={"banner_id": bid, "email": "test@example.com", "page": "javascript:alert(1)"},
        headers={"Origin": SITE},
    )
    assert sub_live.status_code == 200
    signups = (await api_client.get(f"/api/banners/{bid}/signups")).json()
    assert signups[0]["page_url"] is None

    for i in range(svc.MAX_BANNERS - 1):
        r = await api_client.post(
            "/api/banners", json={"name": f"B{i}", "design": {"text": f"Banner {i}"}}
        )
        assert r.status_code == 201
    over = await api_client.post(
        "/api/banners", json={"name": "TooMany", "design": {"text": "Overflow"}}
    )
    assert over.status_code == 400
