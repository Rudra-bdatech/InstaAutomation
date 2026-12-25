"""Help Center: safe HTML, drafts vs published, versions, and the chatbot's copy."""

from typing import Any

import numpy as np
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.help import HelpArticle, HelpFeedback
from app.models.knowledge import KnowledgeDoc, KnowledgeItem
from app.models.project import Project
from app.services import help_center as hc
from app.services.bot import embedder as embedder_mod


class OnesEmbedder:
    def embed(self, texts: list[str], kind: str) -> np.ndarray:
        return np.ones((len(texts), 4), dtype=np.float32)


@pytest.fixture(autouse=True)
def fake_embedder() -> Any:
    embedder_mod.set_embedder(OnesEmbedder())
    yield
    embedder_mod.set_embedder(None)


async def _login(api_client: AsyncClient, project: Project) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)


def test_clean_html_keeps_formatting_and_drops_danger() -> None:
    dirty = (
        '<h2>Returns</h2><p onclick="steal()">Hi <strong>there</strong>'
        '<script>alert(1)</script></p><a href="javascript:alert(1)">x</a>'
        '<img src="http://insecure/x.png"><img src="https://cdn.x/y.png" alt="ok">'
        '<iframe src="https://evil.com/x"></iframe>'
        '<iframe src="https://www.youtube.com/embed/abc"></iframe>'
        '<div data-callout="tip">Tip</div><div data-callout="evil">x</div>'
    )
    out = hc.clean_html(dirty)
    assert "<h2>Returns</h2>" in out and "<strong>there</strong>" in out
    assert "script" not in out and "onclick" not in out and "javascript" not in out
    assert "insecure" not in out and 'src="https://cdn.x/y.png"' in out
    assert "evil.com" not in out and "youtube.com/embed/abc" in out
    assert 'data-callout="tip"' in out and 'data-callout="evil"' not in out


def test_text_and_slugs() -> None:
    assert hc.html_to_text("<h2>A</h2><p>b c</p><ul><li>d</li></ul>") == "A\n\nb c\n- d"
    assert hc.slugify("How do I return an order?") == "how-do-i-return-an-order"
    assert hc.slugify("रिफंड") == "article"


async def test_article_lifecycle(api_client: AsyncClient, db_session: AsyncSession) -> None:
    shop = Project(name="Acme Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)

    col = (await api_client.post("/api/help/collections", json={"title": "Returns"})).json()
    assert col["slug"] == "returns"
    art = (
        await api_client.post(
            "/api/help/articles", json={"title": "How to return", "collection_id": col["id"]}
        )
    ).json()
    assert art["status"] == "draft" and art["slug"] == "how-to-return"

    # Publishing an empty article is refused.
    assert (await api_client.post(f"/api/help/articles/{art['id']}/publish")).status_code == 400

    r = await api_client.patch(
        f"/api/help/articles/{art['id']}",
        json={"body_html": "<p>Send it back within 30 days.<script>x</script></p>"},
    )
    assert r.json()["body_html"] == "<p>Send it back within 30 days.</p>"

    r = await api_client.post(f"/api/help/articles/{art['id']}/publish")
    pub = r.json()
    assert pub["status"] == "published" and not pub["has_unpublished_changes"]
    assert pub["url"].endswith(f"/help/acme-shop/articles/{art['id']}-how-to-return")

    # The worker gives the bot a copy whose source link is the public article.
    assert await hc.sync_article_to_bot(db_session, art["id"])
    article = await db_session.scalar(select(HelpArticle).where(HelpArticle.id == art["id"]))
    assert article is not None
    doc = await db_session.scalar(
        select(KnowledgeDoc).where(KnowledgeDoc.id == article.knowledge_doc_id)
    )
    assert doc is not None and doc.source_url == pub["url"] and doc.filename == "How to return"
    chunks = (
        await db_session.scalars(select(KnowledgeItem.text).where(KnowledgeItem.doc_id == doc.id))
    ).all()
    assert any("30 days" in c for c in chunks)
    assert doc.id in await hc.help_doc_ids(db_session)

    # Edits stay private until published again; the slug of a live article doesn't move.
    r = await api_client.patch(
        f"/api/help/articles/{art['id']}", json={"title": "Returning an order"}
    )
    assert r.json()["has_unpublished_changes"] and r.json()["slug"] == "how-to-return"
    r = await api_client.post(f"/api/help/articles/{art['id']}/discard")
    assert r.json()["title"] == "How to return" and not r.json()["has_unpublished_changes"]

    # Versions: one per publish, and restoring puts it back in the editor.
    await api_client.patch(f"/api/help/articles/{art['id']}", json={"body_html": "<p>v2</p>"})
    await api_client.post(f"/api/help/articles/{art['id']}/publish")
    versions = (await api_client.get(f"/api/help/articles/{art['id']}/versions")).json()
    assert [v["body_html"] for v in versions] == [
        "<p>v2</p>",
        "<p>Send it back within 30 days.</p>",
    ]
    r = await api_client.post(
        f"/api/help/articles/{art['id']}/versions/{versions[1]['id']}/restore"
    )
    assert "30 days" in r.json()["body_html"] and r.json()["has_unpublished_changes"]

    # Unpublishing removes the bot's copy.
    r = await api_client.post(f"/api/help/articles/{art['id']}/unpublish")
    assert r.json()["status"] == "draft" and not r.json()["in_bot"]
    assert await db_session.scalar(select(KnowledgeDoc).where(KnowledgeDoc.id == doc.id)) is None

    # Deleting a collection keeps its articles.
    assert (await api_client.delete(f"/api/help/collections/{col['id']}")).status_code == 204
    overview = (await api_client.get("/api/help")).json()
    assert overview["collections"] == [] and overview["articles"][0]["collection_id"] is None


async def test_projects_are_separate(api_client: AsyncClient, db_session: AsyncSession) -> None:
    a, b = Project(name="A"), Project(name="B")
    db_session.add_all([a, b])
    await db_session.commit()
    await _login(api_client, a)
    art = (await api_client.post("/api/help/articles", json={"title": "Secret"})).json()
    api_client.headers["X-Project-Id"] = str(b.id)
    assert (await api_client.get(f"/api/help/articles/{art['id']}")).status_code == 404
    assert (await api_client.get("/api/help")).json()["articles"] == []


# --- public help site --------------------------------------------------------------------


def test_search_ranks_titles_and_forgives_typos() -> None:
    from app.services.help_site import search

    def art(i: int, title: str, body: str) -> HelpArticle:
        return HelpArticle(
            id=i,
            project_id=1,
            slug=f"a{i}",
            position=i,
            published_title=title,
            published_description="",
            published_body_html=f"<p>{body}</p>",
        )

    arts = [
        art(1, "Payment methods", "We accept UPI, cards and net banking."),
        art(2, "How long does delivery take?", "Orders arrive in 3 to 5 days."),
        art(3, "Returns", "Returns are free. Delivery partner collects the parcel."),
    ]
    assert [h.article.id for h in search(arts, "delivery")][:2] == [2, 3]
    assert search(arts, "delivry time")[0].article.id == 2  # typo
    assert search(arts, "upi")[0].article.id == 1
    assert "UPI" in search(arts, "upi")[0].snippet
    assert search(arts, "zzzz") == []


def test_heading_ids_for_table_of_contents() -> None:
    from app.services.help_site import with_heading_ids

    body, toc = with_heading_ids("<h2>Steps</h2><p>x</p><h3>Step <b>one</b></h3><h2>Steps</h2>")
    assert '<h2 id="steps">' in body and '<h3 id="step-one">' in body and 'id="steps-2"' in body
    assert [t["id"] for t in toc] == ["steps", "step-one", "steps-2"]


async def test_public_site(api_client: AsyncClient, db_session: AsyncSession) -> None:
    shop = Project(name="Acme Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    col = (
        await api_client.post("/api/help/collections", json={"title": "Shipping", "icon": "truck"})
    ).json()
    art = (
        await api_client.post(
            "/api/help/articles", json={"title": "Delivery times", "collection_id": col["id"]}
        )
    ).json()
    draft = (await api_client.post("/api/help/articles", json={"title": "Secret draft"})).json()
    await api_client.patch(
        f"/api/help/articles/{art['id']}",
        json={
            "body_html": "<h2>Metro</h2><p>2 days</p><h2>Rest</h2><p>5 days</p>",
            "description": "How long it takes",
        },
    )
    await api_client.post(f"/api/help/articles/{art['id']}/publish")
    await api_client.patch(f"/api/help/articles/{draft['id']}", json={"body_html": "<p>x</p>"})

    home = await api_client.get("/help/acme-shop")
    assert home.status_code == 200 and "Acme Shop Help Center" in home.text
    assert "Shipping" in home.text and "Secret draft" not in home.text

    url = f"/help/acme-shop/articles/{art['id']}-delivery-times"
    page = await api_client.get(url)
    assert page.status_code == 200
    assert '<h2 id="metro">' in page.text and "On this page" in page.text
    assert '"@type": "Article"' in page.text and 'rel="canonical"' in page.text
    # Old or shortened links redirect to the current address.
    r = await api_client.get(f"/help/acme-shop/articles/{art['id']}")
    assert r.status_code == 301 and r.headers["location"].endswith(url)
    assert (await api_client.get(f"/help/acme-shop/articles/{draft['id']}")).status_code == 404
    assert (await api_client.get("/help/nope")).status_code == 404

    found = (await api_client.get("/api/help-site/acme-shop/search?q=metro")).json()
    assert [f["title"] for f in found] == ["Delivery times"]
    assert (await api_client.get("/help/acme-shop/search?q=metro")).status_code == 200
    # Found nothing: the page offers the chat, and loads it so the link works.
    empty = (await api_client.get("/help/acme-shop/search?q=zzzz")).text
    assert "ask us in the chat" in empty and "/widget.js" in empty
    sitemap = (await api_client.get("/help/acme-shop/sitemap.xml")).text
    assert url in sitemap and "Secret" not in sitemap
    robots = (await api_client.get("/robots.txt")).text
    assert "Sitemap:" in robots and "Disallow: /\n" in robots and "Allow: /$\n" in robots
    llms = (await api_client.get("/llms.txt")).text
    assert llms.startswith("# HelpAssist") and "/help/acme-shop)" in llms

    # Views count once per visitor; votes can be changed.
    api_client.cookies.clear()
    base = f"/api/help-site/acme-shop/articles/{art['id']}"
    for _ in range(2):
        assert (await api_client.post(f"{base}/view")).status_code == 204
    await api_client.post(f"{base}/feedback", json={"helpful": False})
    await api_client.post(f"{base}/feedback", json={"helpful": True, "previous": False})
    article = await db_session.scalar(select(HelpArticle).where(HelpArticle.id == art["id"]))
    assert article is not None
    await db_session.refresh(article)
    assert (article.views, article.helpful, article.not_helpful) == (1, 1, 0)

    # The page can't fake what the visitor voted before: repeats don't add up.
    for _ in range(3):
        await api_client.post(f"{base}/feedback", json={"helpful": True, "previous": False})
        await api_client.post(f"{base}/feedback", json={"helpful": False, "previous": None})
    await db_session.refresh(article)
    assert (article.helpful, article.not_helpful) == (0, 1)

    # Drafts don't collect views or votes, even if someone guesses the number.
    dbase = f"/api/help-site/acme-shop/articles/{draft['id']}"
    await api_client.post(f"{dbase}/view")
    await api_client.post(f"{dbase}/feedback", json={"helpful": False})
    hidden = await db_session.scalar(select(HelpArticle).where(HelpArticle.id == draft["id"]))
    assert hidden is not None
    await db_session.refresh(hidden)
    assert (hidden.views, hidden.helpful, hidden.not_helpful) == (0, 0, 0)

    # One visitor can't hammer search.
    codes = [
        (await api_client.get("/api/help-site/acme-shop/search?q=metro")).status_code
        for _ in range(60)
    ]
    assert codes[-1] == 429 and codes[0] == 200

    # Turning the site off hides it.
    await _login(api_client, shop)
    s = (await api_client.get("/api/help/settings")).json()
    r = await api_client.put(
        "/api/help/settings", json={"settings": {**s, "enabled": False}, "slug": "acme"}
    )
    assert r.status_code == 200 and r.json()["slug"] == "acme"
    assert (await api_client.get("/help/acme")).status_code == 404


async def test_search_stats(api_client: AsyncClient, db_session: AsyncSession) -> None:
    shop = Project(name="Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    art = (await api_client.post("/api/help/articles", json={"title": "Refunds"})).json()
    await api_client.patch(f"/api/help/articles/{art['id']}", json={"body_html": "<p>5 days</p>"})
    await api_client.post(f"/api/help/articles/{art['id']}/publish")

    for q in ["refund", "Refund ", "gift card", "refunds"]:
        await api_client.get(f"/api/help-site/shop/search?q={q}&log=1")
    await api_client.get("/api/help-site/shop/search?q=nothing")  # typing, not logged

    stats = (await api_client.get("/api/help/stats?days=7")).json()
    assert stats["searches"] == 4 and stats["no_result_searches"] == 1
    assert stats["top_searches"][0]["count"] == 2
    assert [m["query"] for m in stats["missing"]] == ["gift card"]
    assert stats["top_articles"][0]["title"] == "Refunds"


async def test_preview_shows_unpublished_copy_to_team_only(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    shop = Project(name="Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    art = (await api_client.post("/api/help/articles", json={"title": "Draft one"})).json()
    await api_client.patch(
        f"/api/help/articles/{art['id']}", json={"body_html": "<p>Not live yet</p>"}
    )
    page = await api_client.get(f"/help-preview/{art['id']}")
    assert page.status_code == 200 and "Not live yet" in page.text
    assert "Preview" in page.text and 'content="noindex"' in page.text
    assert page.headers["cache-control"] == "no-store"
    article = await db_session.scalar(select(HelpArticle).where(HelpArticle.id == art["id"]))
    assert article is not None
    await db_session.refresh(article)
    assert article.published_body_html is None  # previewing never publishes
    api_client.cookies.clear()
    assert (await api_client.get(f"/help-preview/{art['id']}")).status_code == 401


async def test_internal_articles_stay_with_the_team(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    from app.services.bot.embedder import DIM
    from app.services.bot.knowledge import clear_cache, embed_query, get_index, search

    class FullEmbedder:
        def embed(self, texts: list[str], kind: str) -> np.ndarray:
            return np.full((len(texts), DIM), DIM**-0.5, dtype=np.float32)

    embedder_mod.set_embedder(FullEmbedder())
    shop = Project(name="Acme Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    art = (await api_client.post("/api/help/articles", json={"title": "Refund rules"})).json()
    await api_client.patch(
        f"/api/help/articles/{art['id']}", json={"body_html": "<p>Manager approves refunds</p>"}
    )
    await api_client.post(f"/api/help/articles/{art['id']}/publish")
    await hc.sync_article_to_bot(db_session, art["id"])
    url = f"/help/acme-shop/articles/{art['id']}-refund-rules"
    assert (await api_client.get(url)).status_code == 200

    # Marking it internal hides it at once: no page, no search, no sitemap, no public link.
    r = await api_client.patch(f"/api/help/articles/{art['id']}", json={"internal": True})
    assert r.json()["internal"] and r.json()["url"] is None and r.json()["status"] == "published"
    assert (await api_client.get(url)).status_code == 404
    assert (await api_client.get("/api/help-site/acme-shop/search?q=refund")).json() == []
    assert url not in (await api_client.get("/help/acme-shop/sitemap.xml")).text
    assert "Refund rules" not in (await api_client.get("/help/acme-shop")).text

    # The customer chatbot can't use it; team suggestions can.
    project = await db_session.scalar(select(Project).where(Project.id == shop.id))
    assert project is not None
    await db_session.refresh(project)
    clear_cache()
    index = await get_index(db_session, project)
    query = await embed_query("refund")
    assert search(index, query) == []
    assert search(index, query, include_internal=True)
    # A full re-sync keeps it internal and gives it no public link.
    await hc.sync_article_to_bot(db_session, art["id"])
    doc = await db_session.scalar(select(KnowledgeDoc).where(KnowledgeDoc.project_id == shop.id))
    assert doc is not None and doc.internal and doc.source_url is None

    # Views and votes on a hidden article aren't counted.
    api_client.cookies.clear()
    base = f"/api/help-site/acme-shop/articles/{art['id']}"
    await api_client.post(f"{base}/view")
    await api_client.post(f"{base}/feedback", json={"helpful": True})
    article = await db_session.scalar(select(HelpArticle).where(HelpArticle.id == art["id"]))
    assert article is not None
    await db_session.refresh(article)
    assert (article.views, article.helpful) == (0, 0)

    # Switching back makes it public again.
    await _login(api_client, shop)
    r = await api_client.patch(f"/api/help/articles/{art['id']}", json={"internal": False})
    assert r.json()["url"] and (await api_client.get(url)).status_code == 200


async def test_weekly_views(api_client: AsyncClient, db_session: AsyncSession) -> None:
    from app.models.help import HelpArticleView

    shop = Project(name="Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    art = (await api_client.post("/api/help/articles", json={"title": "Refunds"})).json()
    await api_client.patch(f"/api/help/articles/{art['id']}", json={"body_html": "<p>5 days</p>"})
    await api_client.post(f"/api/help/articles/{art['id']}/publish")

    api_client.cookies.clear()
    assert (
        await api_client.post(f"/api/help-site/shop/articles/{art['id']}/view")
    ).status_code == 204
    today = hc.epoch_day(hc.now_ms())
    db_session.add(
        HelpArticleView(project_id=shop.id, article_id=art["id"], day=today - 20, views=7)
    )
    db_session.add(
        HelpArticleView(project_id=shop.id, article_id=art["id"], day=today - 200, views=99)
    )
    await db_session.commit()

    await _login(api_client, shop)
    stats = (await api_client.get("/api/help/stats?days=7")).json()
    weekly = [w["views"] for w in stats["weekly_views"]]
    assert len(weekly) == 12 and weekly[-1] == 1 and weekly[-3] == 7 and sum(weekly) == 8
    assert stats["period_views"] == 1 and stats["top_articles"][0]["period_views"] == 1
    month = (await api_client.get("/api/help/stats?days=30")).json()
    assert month["period_views"] == 8


async def test_widget_help_tab(api_client: AsyncClient, db_session: AsyncSession) -> None:
    site_origin = "https://shop.example"
    shop = Project(name="Tab Shop", widget_key="tabkey", widget_origins=[site_origin])
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    hdr = {"Origin": site_origin}

    # Off until switched on, and hidden while nothing is published.
    cfg = (await api_client.get("/api/widget/tabkey/config", headers=hdr)).json()
    assert cfg["help_tab"] is False
    r = await api_client.patch(
        f"/api/projects/{shop.id}/chat-editor", json={"widget_settings": {"help_tab": 1}}
    )
    assert r.status_code == 200 and r.json()["widget_settings"]["help_tab"] is True
    cfg = (await api_client.get("/api/widget/tabkey/config", headers=hdr)).json()
    assert cfg["help_tab"] is False and cfg["help_articles"] is False  # nothing published yet
    count = await api_client.get(f"/api/projects/{shop.id}/chat-editor/help-articles")
    assert count.json()["published"] == 0

    col = (await api_client.post("/api/help/collections", json={"title": "Orders"})).json()
    art = (
        await api_client.post(
            "/api/help/articles", json={"title": "Track my order", "collection_id": col["id"]}
        )
    ).json()
    await api_client.patch(
        f"/api/help/articles/{art['id']}",
        json={"body_html": '<p>Use the <a href="/help/tab-shop">tracking page</a>.</p>'},
    )
    await api_client.post(f"/api/help/articles/{art['id']}/publish")
    secret = (await api_client.post("/api/help/articles", json={"title": "Team notes"})).json()
    await api_client.patch(
        f"/api/help/articles/{secret['id']}", json={"body_html": "<p>x</p>", "internal": True}
    )
    await api_client.post(f"/api/help/articles/{secret['id']}/publish")

    cfg = (await api_client.get("/api/widget/tabkey/config", headers=hdr)).json()
    assert cfg["help_tab"] is True
    count = await api_client.get(f"/api/projects/{shop.id}/chat-editor/help-articles")
    assert count.json()["published"] == 1  # the team-only article does not count
    home = (await api_client.get("/api/widget/tabkey/help", headers=hdr)).json()
    assert all(c["icon_svg"].startswith("<svg") for c in home["collections"])
    assert [c["title"] for c in home["collections"]] == ["Orders"]
    assert [a["title"] for a in home["collections"][0]["articles"]] == ["Track my order"]
    assert home["total"] == 1 and home["other"] == []
    assert home["help_url"].endswith("/help/tab-shop")

    hits = (await api_client.get("/api/widget/tabkey/help/search?q=tracking", headers=hdr)).json()
    assert [h["title"] for h in hits] == ["Track my order"]
    none = await api_client.get("/api/widget/tabkey/help/search?q=notes", headers=hdr)
    assert none.json() == []

    path = f"/api/widget/tabkey/help/articles/{art['id']}"
    body = (await api_client.get(path, headers=hdr)).json()
    base = get_settings().BASE_URL.rstrip("/")
    assert f'href="{base}/help/tab-shop"' in body["body_html"]
    assert body["collection"] == "Orders" and body["url"].startswith(base)
    hidden = await api_client.get(f"/api/widget/tabkey/help/articles/{secret['id']}", headers=hdr)
    assert hidden.status_code == 404

    # Reads and votes count, like on the help site.
    api_client.cookies.clear()
    assert (await api_client.post(f"{path}/view", headers=hdr)).status_code == 204
    assert (
        await api_client.post(f"{path}/feedback", json={"helpful": True}, headers=hdr)
    ).status_code == 204
    article = await db_session.scalar(select(HelpArticle).where(HelpArticle.id == art["id"]))
    assert article is not None
    await db_session.refresh(article)
    assert (article.views, article.helpful) == (1, 1)

    # Other websites can't read it.
    evil = await api_client.get(
        "/api/widget/tabkey/help", headers={"Origin": "https://evil.example"}
    )
    assert evil.status_code == 403


async def test_widget_gradient_height(api_client: AsyncClient, db_session: AsyncSession) -> None:
    site_origin = "https://grad.example"
    p = Project(name="Grad", widget_key="gradkey", widget_origins=[site_origin])
    db_session.add(p)
    await db_session.commit()
    await _login(api_client, p)
    hdr = {"Origin": site_origin}
    cfg = (await api_client.get("/api/widget/gradkey/config", headers=hdr)).json()
    assert cfg["header_gradient_height"] == 80  # the old look stays the default
    assert cfg["header_solid_height"] == 50
    for sent, kept in ((30, 30), (500, 100), (2, 10)):
        await api_client.patch(
            f"/api/projects/{p.id}/chat-editor",
            json={"widget_settings": {"header_gradient_height": sent}},
        )
        cfg = (await api_client.get("/api/widget/gradkey/config", headers=hdr)).json()
        assert cfg["header_gradient_height"] == kept
    page = await api_client.get("/widget/test?key=gradkey&header_gradient_height=40")
    assert "data-header-gradient-height='40'" in page.text


async def test_send_article_from_inbox(api_client: AsyncClient, db_session: AsyncSession) -> None:
    from unittest.mock import AsyncMock, patch

    from app.models.lead import Lead
    from app.models.message import Message

    shop = Project(name="Card Shop", ig_token="tok", ig_user_id="ig1")
    db_session.add(shop)
    await db_session.commit()
    now = hc.now_ms()
    db_session.add_all(
        [
            Lead(project_id=shop.id, subscriber_id="web:v9", channel="web"),
            Lead(project_id=shop.id, subscriber_id="ig9", channel="instagram",
                 last_inbound_at=now),
        ]
    )
    await db_session.commit()
    await _login(api_client, shop)
    art = (await api_client.post("/api/help/articles", json={"title": "Returns"})).json()
    await api_client.patch(
        f"/api/help/articles/{art['id']}",
        json={"body_html": "<p>30 days</p>", "description": "How to return"},
    )
    draft = (await api_client.post("/api/help/articles", json={"title": "Draft"})).json()

    # Only published articles can be picked.
    picks = (await api_client.get("/api/inbox/help-articles")).json()
    assert picks == []
    await api_client.post(f"/api/help/articles/{art['id']}/publish")
    picks = (await api_client.get("/api/inbox/help-articles?q=return")).json()
    assert [p["title"] for p in picks] == ["Returns"]
    bad = await api_client.post(
        "/api/inbox/threads/web:v9/reply", json={"text": "", "article_id": draft["id"]}
    )
    assert bad.status_code == 400

    # Website chat: a card the visitor opens in the chat.
    r = await api_client.post(
        "/api/inbox/threads/web:v9/reply",
        json={"text": "This should help", "article_id": art["id"]},
    )
    assert r.status_code == 200
    msg = await db_session.scalar(select(Message).where(Message.subscriber_id == "web:v9"))
    assert msg is not None and msg.text == "This should help"
    card = msg.attachments[0]
    assert (card["type"], card["id"], card["title"]) == ("article", art["id"], "Returns")
    assert card["url"].endswith(f"/articles/{art['id']}-returns")

    # Instagram can't show cards: it gets the title and link.
    with patch("app.api.routes.inbox.send_dm", new=AsyncMock(return_value="m1")) as send_dm:
        r = await api_client.post(
            "/api/inbox/threads/ig9/reply", json={"text": "", "article_id": art["id"]}
        )
    assert r.status_code == 200
    sent = send_dm.call_args.args[3]
    assert sent.startswith("Returns: ") and f"/articles/{art['id']}-returns" in sent


async def test_suggested_articles_on_home(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    site_origin = "https://sugg.example"
    shop = Project(name="Sugg", widget_key="suggkey", widget_origins=[site_origin])
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    ids = []
    for title in ("Shipping", "Billing", "Draft only"):
        a = (await api_client.post("/api/help/articles", json={"title": title})).json()
        await api_client.patch(f"/api/help/articles/{a['id']}", json={"body_html": "<p>x</p>"})
        if title != "Draft only":
            await api_client.post(f"/api/help/articles/{a['id']}/publish")
        ids.append(a["id"])
    choices = (await api_client.get(f"/api/projects/{shop.id}/chat-editor/help-articles")).json()
    assert [c["title"] for c in choices["articles"]] == ["Shipping", "Billing"]

    r = await api_client.patch(
        f"/api/projects/{shop.id}/chat-editor",
        json={
            "widget_settings": {
                "suggested_articles": {
                    "article_ids": [ids[0], ids[2], ids[0], "x"],
                    "rules": [
                        {"page": "/pricing", "article_ids": [ids[1]]},
                        {"page": "", "article_ids": [ids[1]]},
                    ],
                }
            }
        },
    )
    saved = r.json()["widget_settings"]["suggested_articles"]
    assert saved == {
        "article_ids": [ids[0], ids[2]],
        "rules": [{"page": "/pricing", "article_ids": [ids[1]]}],
    }
    cfg = (await api_client.get("/api/widget/suggkey/config", headers={"Origin": site_origin}))
    sugg = cfg.json()["suggested_articles"]
    # The unpublished draft is left out; titles come with the ids.
    assert sugg["articles"] == [{"id": ids[0], "title": "Shipping"}]
    assert sugg["rules"] == [{"page": "/pricing", "articles": [{"id": ids[1], "title": "Billing"}]}]


async def test_sections_inside_collections(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    shop = Project(name="Section Shop", widget_key="seckey", widget_origins=["https://sec.example"])
    other = Project(name="Elsewhere")
    db_session.add_all([shop, other])
    await db_session.commit()
    await _login(api_client, shop)
    col = (await api_client.post("/api/help/collections", json={"title": "Shipping"})).json()
    col2 = (await api_client.post("/api/help/collections", json={"title": "Billing"})).json()
    tracking = (
        await api_client.post(
            "/api/help/sections", json={"collection_id": col["id"], "title": "Tracking"}
        )
    ).json()
    delays = (
        await api_client.post(
            "/api/help/sections", json={"collection_id": col["id"], "title": "Delays"}
        )
    ).json()

    async def article(title: str, section: int | None) -> int:
        a = (
            await api_client.post(
                "/api/help/articles",
                json={"title": title, "collection_id": col["id"], "section_id": section},
            )
        ).json()
        await api_client.patch(f"/api/help/articles/{a['id']}", json={"body_html": "<p>x</p>"})
        await api_client.post(f"/api/help/articles/{a['id']}/publish")
        return int(a["id"])

    loose = await article("Shipping costs", None)
    track = await article("Where is my order", tracking["id"])
    late = await article("My order is late", None)
    # Move into a section; a section from another collection is refused.
    r = await api_client.patch(
        f"/api/help/articles/{late}",
        json={"collection_id": col["id"], "section_id": delays["id"], "move": True},
    )
    assert r.json()["section_id"] == delays["id"]
    bad = await api_client.patch(
        f"/api/help/articles/{late}",
        json={"collection_id": col2["id"], "section_id": delays["id"], "move": True},
    )
    assert bad.status_code == 400
    # Delays first, then Tracking.
    await api_client.put(
        "/api/help/sections/order",
        json={"collection_id": col["id"], "ids": [delays["id"], tracking["id"]]},
    )
    overview = (await api_client.get("/api/help")).json()
    assert [s["title"] for s in overview["sections"]] == ["Delays", "Tracking"]

    # Widget: articles under no heading first, then each heading.
    w = (await api_client.get("/api/widget/seckey/help", headers={"Origin": "https://sec.example"}))
    c = w.json()["collections"][0]
    assert [a["id"] for a in c["loose"]] == [loose]
    assert [(s["title"], [a["id"] for a in s["articles"]]) for s in c["sections"]] == [
        ("Delays", [late]),
        ("Tracking", [track]),
    ]
    assert len(c["articles"]) == 3

    # Public help site shows the headings.
    page = (await api_client.get(f"/help/section-shop/collections/{col['id']}-shipping")).text
    assert page.index("Shipping costs") < page.index("Delays") < page.index("Tracking")
    assert "3 articles" in page

    # Deleting a section keeps its articles in the collection.
    await api_client.delete(f"/api/help/sections/{tracking['id']}")
    a = (await api_client.get(f"/api/help/articles/{track}")).json()
    assert (a["collection_id"], a["section_id"]) == (col["id"], None)

    # Another project can't touch these sections.
    await _login(api_client, other)
    r = await api_client.patch(f"/api/help/sections/{delays['id']}", json={"title": "Mine"})
    assert r.status_code == 404


async def test_ai_writing_help(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import AsyncMock

    from app.services import help_ai

    shop = Project(name="AI Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "test-key")
    fake = AsyncMock(
        return_value="```html\n<p>Returns take <b>5 days</b>.</p><script>x</script>\n```"
    )
    monkeypatch.setattr(help_ai, "generate_ai_reply", fake)

    r = await api_client.post(
        "/api/help/ai",
        json={"action": "shorter", "html": "<p>Our returns usually take 5 days.</p>"},
    )
    assert r.status_code == 200
    # Code fences and unsafe tags are removed; the instruction reached the model.
    assert r.json()["html"] == "<p>Returns take <b>5 days</b>.</p>"
    sent = fake.call_args.kwargs["conversation_history"][0]["text"]
    assert "shorter" in sent and "Our returns usually take 5 days." in sent

    fake.return_value = '"How long refunds take and how to track them."'
    r = await api_client.post(
        "/api/help/ai", json={"action": "describe", "html": "<p>Refunds...</p>", "title": "Refunds"}
    )
    assert r.json() == {"text": "How long refunds take and how to track them."}

    # Unknown action, empty article, and the AI failing.
    for bad in ({"action": "poem", "html": "<p>x</p>"}, {"action": "improve", "html": "<p> </p>"}):
        assert (await api_client.post("/api/help/ai", json=bad)).status_code == 400
    fake.return_value = None
    r = await api_client.post("/api/help/ai", json={"action": "improve", "html": "<p>x</p>"})
    assert r.status_code == 503 and "busy" in r.json()["detail"]


async def test_help_site_look(api_client: AsyncClient, db_session: AsyncSession) -> None:
    shop = Project(name="Sunny Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    s = (await api_client.get("/api/help/settings")).json()
    assert s["font"] == "system" and s["footer_links"] == [] and s["header_text"] == "#ffffff"

    look = {
        **s,
        "brand_color": "#ffd60a",  # yellow: white text would be hard to read
        "logo_url": "https://res.cloudinary.com/x/logo.png",
        "show_title": False,
        "favicon_url": "https://res.cloudinary.com/x/icon.png",
        "font": "poppins",
        "footer_text": "© 2026 Sunny Shop Pvt Ltd",
        "footer_links": [
            {"label": "Privacy", "url": "https://sunny.example/privacy"},
            {"label": "", "url": ""},  # an empty row is skipped
        ],
    }
    r = await api_client.put("/api/help/settings", json={"settings": look})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["header_text"] == "#17181c" and out["on_brand"] == "#17181c"
    assert out["footer_links"] == [{"label": "Privacy", "url": "https://sunny.example/privacy"}]

    page = (await api_client.get(f"/help/{out['slug']}")).text
    assert '<link rel="icon" href="https://res.cloudinary.com/x/icon.png">' in page
    assert "family=Poppins" in page and '"Poppins"' in page
    assert "--on-hero:#17181c" in page
    assert 'alt="Sunny Shop Help Center"' in page
    assert "<span>Sunny Shop Help Center</span>" not in page
    assert "© 2026 Sunny Shop Pvt Ltd" in page and 'href="https://sunny.example/privacy"' in page
    assert 'class="hero has-img' not in page

    # A header image turns the header text white and darkens the photo.
    look.update(header_image_url="https://res.cloudinary.com/x/hero.jpg", header_overlay=55)
    out = (await api_client.put("/api/help/settings", json={"settings": look})).json()
    assert out["header_text"] == "#ffffff"
    page = (await api_client.get(f"/help/{out['slug']}")).text
    assert "background-image:url('https://res.cloudinary.com/x/hero.jpg')" in page
    assert "--shade:0.55" in page and 'class="hero has-img' in page

    # Bad values are refused.
    for bad in (
        {"header_image_url": "http://plain.example/a.jpg"},
        {"header_image_url": "https://x.example/a.jpg')"},
        {"font": "comic-sans"},
        {"footer_links": [{"label": "", "url": "https://x.example"}]},
        {"footer_links": [{"label": "Ok", "url": "https://x.example"}] * 7},
    ):
        r = await api_client.put("/api/help/settings", json={"settings": {**look, **bad}})
        assert r.status_code == 400, bad


async def test_bulk_article_actions(api_client: AsyncClient, db_session: AsyncSession) -> None:
    shop = Project(name="Bulk Shop")
    other = Project(name="Someone else")
    db_session.add_all([shop, other])
    await db_session.commit()
    await _login(api_client, shop)
    col = (await api_client.post("/api/help/collections", json={"title": "Billing"})).json()
    ids = []
    for title, body in (("Refunds", "<p>5 days</p>"), ("Invoices", "<p>Monthly</p>"), ("", "")):
        art = (await api_client.post("/api/help/articles", json={"title": title})).json()
        if body:
            await api_client.patch(f"/api/help/articles/{art['id']}", json={"body_html": body})
        ids.append(art["id"])
    db_session.add(
        HelpArticle(project_id=other.id, slug="x", title="Not yours", created_at_ms=1,
                    updated_at_ms=1)
    )
    await db_session.commit()
    theirs = await db_session.scalar(select(HelpArticle.id).where(HelpArticle.title == "Not yours"))

    async def bulk(**body: Any) -> dict[str, Any]:
        r = await api_client.post("/api/help/articles/bulk", json=body)
        assert r.status_code == 200, r.text
        return dict(r.json())

    def states() -> Any:
        return api_client.get("/api/help")

    out = await bulk(ids=[*ids, theirs], action="publish")
    assert out["done"] == 2 and [s["reason"] for s in out["skipped"]] == ["It has no title"]
    arts = {a["id"]: a for a in (await states()).json()["articles"]}
    assert arts[ids[0]]["status"] == arts[ids[1]]["status"] == "published"
    assert theirs not in arts  # another project's article is never touched

    await bulk(ids=ids[:2], action="move", collection_id=col["id"])
    await bulk(ids=ids[:2], action="audience", audience="signed_in")
    arts = {a["id"]: a for a in (await states()).json()["articles"]}
    assert {arts[i]["collection_id"] for i in ids[:2]} == {col["id"]}
    assert {arts[i]["audience"] for i in ids[:2]} == {"signed_in"}

    await bulk(ids=[ids[0]], action="unpublish")
    await bulk(ids=[ids[1], ids[2]], action="delete")
    arts = {a["id"]: a for a in (await states()).json()["articles"]}
    assert list(arts) == [ids[0]] and arts[ids[0]]["status"] == "draft"
    assert await db_session.scalar(select(HelpArticle.id).where(HelpArticle.id == theirs))

    bad = await api_client.post("/api/help/articles/bulk", json={"ids": ids, "action": "explode"})
    assert bad.status_code == 422
    r = await api_client.post(
        "/api/help/articles/bulk", json={"ids": ids, "action": "move", "collection_id": 99999}
    )
    assert r.status_code in (400, 404)


async def test_article_from_chat(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import AsyncMock

    from app.models.lead import Lead
    from app.models.message import Message
    from app.services import help_ai

    shop = Project(name="Chat Shop")
    other = Project(name="Other Shop")
    db_session.add_all([shop, other])
    await db_session.commit()
    db_session.add_all(
        Lead(project_id=shop.id, subscriber_id=sid, channel="web") for sid in ("web:a", "web:q")
    )
    await db_session.commit()
    db_session.add_all(
        Message(project_id=shop.id, subscriber_id="web:a", role=role, text=t, created_at_ms=at)
        for role, t, at in [
            ("lead", "Hi, I'm Priya. Can I change my delivery address for order #4521?", 1),
            ("agent", "Yes! Open My orders, pick the order and tap Change address.", 2),
            ("agent", "It works until the order ships.", 3),
        ]
    )
    db_session.add(
        Message(project_id=shop.id, subscriber_id="web:q", role="lead", text="Hello?",
                created_at_ms=1)
    )
    await db_session.commit()
    await _login(api_client, shop)
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "test-key")
    fake = AsyncMock(
        return_value=(
            "TITLE: How to change your delivery address\n"
            "DESCRIPTION: Change where your order goes before it ships.\n"
            "BODY:\n```html\n<ol><li>Open <strong>My orders</strong>.</li>"
            "<li>Tap <strong>Change address</strong>.</li></ol><script>x</script>\n```"
        )
    )
    monkeypatch.setattr(help_ai, "generate_ai_reply", fake)

    r = await api_client.post("/api/help/articles/from-chat", json={"subscriber_id": "web:a"})
    assert r.status_code == 201, r.text
    a = r.json()
    assert a["title"] == "How to change your delivery address"
    assert a["description"] == "Change where your order goes before it ships."
    assert a["status"] == "draft" and "<script>" not in a["body_html"]
    assert "<strong>Change address</strong>" in a["body_html"]
    # The chat reached the AI, labelled by who said what.
    sent = fake.call_args.kwargs["conversation_history"][0]["text"]
    assert "Customer: Hi, I'm Priya." in sent
    assert "Company (support team): It works until the order ships." in sent
    assert "personal" not in sent  # the rules live in the system prompt, not the chat
    assert "Never include anything about this particular customer" in (
        fake.call_args.kwargs["system_prompt"]
    )

    # No reply yet, unknown chat, nothing to answer, and the AI failing.
    r = await api_client.post("/api/help/articles/from-chat", json={"subscriber_id": "web:q"})
    assert r.status_code == 400
    r = await api_client.post("/api/help/articles/from-chat", json={"subscriber_id": "web:zz"})
    assert r.status_code == 404
    fake.return_value = "NO_ANSWER"
    r = await api_client.post("/api/help/articles/from-chat", json={"subscriber_id": "web:a"})
    assert r.status_code == 400 and "couldn't find an answer" in r.json()["detail"]
    fake.return_value = None
    r = await api_client.post("/api/help/articles/from-chat", json={"subscriber_id": "web:a"})
    assert r.status_code == 503

    # Another project can't read this chat.
    await _login(api_client, other)
    r = await api_client.post("/api/help/articles/from-chat", json={"subscriber_id": "web:a"})
    assert r.status_code == 404
    titles = (await db_session.execute(select(HelpArticle.title))).scalars().all()
    assert titles == ["How to change your delivery address"]


async def test_not_helpful_reasons(api_client: AsyncClient, db_session: AsyncSession) -> None:
    site_origin = "https://why.example"
    shop = Project(name="Why Shop", widget_key="whykey", widget_origins=[site_origin])
    other = Project(name="Nosy Shop")
    db_session.add_all([shop, other])
    await db_session.commit()
    await _login(api_client, shop)
    art = (await api_client.post("/api/help/articles", json={"title": "Refunds"})).json()
    await api_client.patch(f"/api/help/articles/{art['id']}", json={"body_html": "<p>5 days.</p>"})
    await api_client.post(f"/api/help/articles/{art['id']}/publish")
    team = (await api_client.post("/api/help/articles", json={"title": "Team only"})).json()
    await api_client.patch(f"/api/help/articles/{team['id']}", json={"audience": "team"})

    site = f"/api/help-site/why-shop/articles/{art['id']}/feedback/reason"
    r = await api_client.post(
        site, json={"reason": "outdated", "comment": "  It takes 7 days\n now  "}
    )
    assert r.status_code == 204
    r = await api_client.post(
        f"/api/widget/whykey/help/articles/{art['id']}/feedback/reason",
        json={"reason": "unclear"},
        headers={"Origin": site_origin},
    )
    assert r.status_code == 204
    # Unknown reasons and over-long comments are refused; team-only articles are ignored.
    assert (await api_client.post(site, json={"reason": "rude"})).status_code == 422
    assert (
        await api_client.post(site, json={"reason": "other", "comment": "x" * 501})
    ).status_code == 422
    r = await api_client.post(
        f"/api/help-site/why-shop/articles/{team['id']}/feedback/reason", json={"reason": "other"}
    )
    assert r.status_code == 204

    got = (await api_client.get(f"/api/help/articles/{art['id']}/feedback")).json()["feedback"]
    assert [(f["reason"], f["comment"], f["source"]) for f in got] == [
        ("unclear", "", "chat"),
        ("outdated", "It takes 7 days now", "site"),
    ]
    none = (await api_client.get(f"/api/help/articles/{team['id']}/feedback")).json()
    assert none["feedback"] == []

    # Another project can't read or dismiss them.
    await _login(api_client, other)
    assert (await api_client.get(f"/api/help/articles/{art['id']}/feedback")).status_code == 404
    assert (await api_client.delete(f"/api/help/feedback/{got[0]['id']}")).status_code == 404

    await _login(api_client, shop)
    assert (await api_client.delete(f"/api/help/feedback/{got[0]['id']}")).status_code == 200
    left = (await api_client.get(f"/api/help/articles/{art['id']}/feedback")).json()["feedback"]
    assert [f["reason"] for f in left] == ["outdated"]
    # Deleting the article removes its feedback too.
    await api_client.delete(f"/api/help/articles/{art['id']}")
    assert (await db_session.execute(select(HelpFeedback))).scalars().all() == []


async def test_article_from_answer(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import AsyncMock

    from app.services import help_ai

    shop = Project(name="Answer Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "test-key")
    fake = AsyncMock(
        return_value=(
            "TITLE: Is delivery free?\n"
            "DESCRIPTION: When your order ships for free.\n"
            "BODY:\n<p><strong>Delivery is free</strong> on all orders above Rs 999.</p>"
        )
    )
    monkeypatch.setattr(help_ai, "generate_ai_reply", fake)
    r = await api_client.post(
        "/api/help/articles/from-answer",
        json={
            "question": "is delivery free if I order for 1500 rupees?",
            "answer": "Yes! Delivery is free for your order since it's above Rs 999.",
        },
    )
    assert r.status_code == 201, r.text
    a = r.json()
    assert (a["title"], a["status"]) == ("Is delivery free?", "draft")
    assert "Rs 999" in a["body_html"]
    sent = fake.call_args.kwargs["conversation_history"][0]["text"]
    assert "Customer: is delivery free if I order for 1500 rupees?" in sent
    assert "Company (chatbot): Yes! Delivery is free" in sent

    fake.return_value = None  # the AI is busy
    r = await api_client.post(
        "/api/help/articles/from-answer", json={"question": "q?", "answer": "a."}
    )
    assert r.status_code == 503
    assert (await api_client.post("/api/help/articles/from-answer", json={"question": "q?"})
            ).status_code == 422
