"""Importing articles from another help website into the Help Center."""

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.help import HelpArticle
from app.models.project import Project
from app.services import help_import
from app.services.bot.ingest import IngestError

ZENDESK = """<!doctype html><html><head><title>Refund policy &ndash; Acme Help</title>
<meta name="description" content="When and how we refund orders."></head><body>
<header><nav><a href="/">Home</a><a href="/hc/en-us">Help</a></nav></header>
<ol class="breadcrumbs"><li><a href="/hc">Acme</a></li><li>Billing</li></ol>
<article class="article">
  <h1 class="article-title">Refund policy</h1>
  <div class="article-author">Written by Sam, updated 2 days ago</div>
  <div class="article-body">
    <p>We refund <b>unused</b> orders within 5&ndash;7 days of the return reaching us.</p>
    <h2>How to ask</h2>
    <ol><li>Open <a href="/hc/en-us/articles/2-orders">your orders</a>.</li>
        <li>Pick the order and press Refund.</li></ol>
    <img data-src="/img/refund.png" src="data:image/gif;base64,R0l" alt="Refund button">
    <script>track()</script>
    <div class="share"><a href="https://twitter.com">Tweet</a></div>
  </div>
  <div class="article-votes">Was this article helpful? <button>Yes</button></div>
</article>
<footer>&copy; Acme</footer></body></html>"""

PLAIN = """<html><head><title>Delivery | Acme</title></head><body>
<main><h1>Delivery times</h1><p>Metro cities get orders in 2 days and everywhere else in
5 days. We ship from Monday to Saturday, except public holidays.</p>
<table><tr><th>Zone</th><th>Days</th></tr><tr><td>Metro</td><td>2</td></tr></table></main>
<aside>Popular articles: lots of links here</aside></body></html>"""


def test_extract_keeps_article_and_drops_page_chrome() -> None:
    page = help_import.extract_article("https://help.acme.example/hc/en-us/articles/1", ZENDESK)
    assert page is not None
    assert page.title == "Refund policy"
    assert page.description == "When and how we refund orders."
    body = page.body_html
    assert "<strong>unused</strong>" in body and "5–7 days" in body
    assert "<h2>How to ask</h2>" in body and "<ol>" in body
    assert 'href="https://help.acme.example/hc/en-us/articles/2-orders"' in body
    assert '<img src="https://help.acme.example/img/refund.png" alt="Refund button">' in body
    for gone in ("Written by Sam", "Tweet", "helpful", "track()", "Home", "Billing", "<h1"):
        assert gone not in body, gone

    page = help_import.extract_article("https://acme.example/delivery", PLAIN)
    assert page is not None and page.title == "Delivery times"
    assert "<table>" in page.body_html and "<th>Zone</th>" in page.body_html
    assert "Popular articles" not in page.body_html

    assert help_import.extract_article("https://x.example", "<html><body>Hi</body></html>") is None


async def _login(api_client: AsyncClient, project: Project) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)


async def test_import_pages(db_session: AsyncSession, fake_redis: Any) -> None:
    shop = Project(name="Acme")
    db_session.add(shop)
    await db_session.commit()
    db_session.add(
        HelpArticle(
            project_id=shop.id, slug="delivery", title="Delivery times", created_at_ms=1,
            updated_at_ms=1,
        )
    )
    await db_session.commit()

    pages = {
        "https://acme.example/refunds": ("text/html", ZENDESK),
        "https://acme.example/delivery": ("text/html", PLAIN),  # already exists
        "https://acme.example/guide.pdf": ("application/pdf", "%PDF"),
        "https://acme.example/empty": ("text/html", "<html><body>Hi</body></html>"),
    }

    async def fetch(url: str) -> tuple[str, str, bytes]:
        if url == "https://acme.example/down":
            raise IngestError("URL returned HTTP 500.")
        ct, html = pages[url]
        return url, ct, html.encode()

    synced: list[int] = []

    async def on_published(article_id: int) -> None:
        synced.append(article_id)

    status = await help_import.import_pages(
        db_session, shop.id, [*pages, "https://acme.example/down"], None, True, "admin",
        fetch=fetch, on_published=on_published,
    )
    assert status["running"] is False and status["done"] == 5 and status["created"] == 1
    reasons = {s["url"]: s["reason"] for s in status["skipped"]}
    assert "already exists" in reasons["https://acme.example/delivery"]
    assert reasons["https://acme.example/guide.pdf"] == "Not a web page"
    assert "No article text" in reasons["https://acme.example/empty"]
    assert reasons["https://acme.example/down"] == "URL returned HTTP 500."
    assert await help_import.get_status(shop.id) == status

    made = await db_session.scalar(select(HelpArticle).where(HelpArticle.title == "Refund policy"))
    assert made is not None and made.published_body_html == made.body_html
    assert synced == [made.id]


async def test_import_endpoints(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    shop = Project(name="Acme")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)

    async def discover(start: str, limit: int = 100) -> list[str]:
        return [f"{start}/articles/1-refunds", f"{start}/articles/2-delivery"]

    monkeypatch.setattr(help_import.crawler, "discover_pages", discover)
    r = await api_client.post("/api/help/import/scan", json={"url": "https://help.acme.example/hc"})
    assert r.status_code == 200, r.text
    assert [p["label"] for p in r.json()["pages"]] == [
        "This page (the link itself)", "Refunds", "Delivery"
    ]
    r = await api_client.post("/api/help/import/scan", json={"url": "http://localhost/x"})
    assert r.status_code == 400

    # No background worker in tests: the import is refused, not lost silently.
    r = await api_client.post("/api/help/import", json={"urls": ["https://help.acme.example/a"]})
    assert r.status_code == 503
    r = await api_client.post("/api/help/import", json={"urls": ["http://10.0.0.1/a"]})
    assert r.status_code == 400
    assert (await api_client.get("/api/help/import")).json()["running"] is False
