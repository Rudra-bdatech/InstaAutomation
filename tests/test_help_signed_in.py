"""Help Center articles only customers signed in on the website (verified) can read."""

from typing import Any

import numpy as np
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import WidgetVisitor, create_widget_token
from app.models.project import Project
from app.services import help_center as hc
from app.services.bot import embedder as embedder_mod
from app.services.bot.embedder import DIM
from app.services.bot.knowledge import embed_query, get_index, search

SITE = "https://shop.example"


class OnesEmbedder:
    def embed(self, texts: list[str], kind: str) -> np.ndarray:
        return np.full((len(texts), DIM), DIM**-0.5, dtype=np.float32)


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


async def _article(api_client: AsyncClient, title: str, body: str) -> dict[str, Any]:
    art = (await api_client.post("/api/help/articles", json={"title": title})).json()
    await api_client.patch(f"/api/help/articles/{art['id']}", json={"body_html": body})
    await api_client.post(f"/api/help/articles/{art['id']}/publish")
    return dict(art)


async def test_signed_in_articles(api_client: AsyncClient, db_session: AsyncSession) -> None:
    shop = Project(name="Members Shop", widget_key="memkey", widget_origins=[SITE])
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    public = await _article(api_client, "Delivery times", "<p>Metro 2 days, rest 5 days.</p>")
    secret = await _article(api_client, "Member discounts", "<p>Members get 15% off plans.</p>")

    r = await api_client.patch(
        f"/api/help/articles/{secret['id']}", json={"audience": "signed_in"}
    )
    assert r.status_code == 200 and r.json()["audience"] == "signed_in"
    assert r.json()["internal"] is False
    articles = (await api_client.get("/api/help")).json()["articles"]
    listed = {a["title"]: a["audience"] for a in articles}
    assert listed == {"Delivery times": "everyone", "Member discounts": "signed_in"}
    bad = await api_client.patch(f"/api/help/articles/{secret['id']}", json={"audience": "vip"})
    assert bad.status_code == 422

    # The Inbox can still send it (marked); the Chat Editor can't suggest it to everyone.
    picks = (await api_client.get("/api/inbox/help-articles")).json()
    assert {a["title"]: a["signed_in"] for a in picks}["Member discounts"] is True
    choices = (await api_client.get(f"/api/projects/{shop.id}/chat-editor/help-articles")).json()
    assert choices["published"] == 2 and [a["title"] for a in choices["articles"]] == [
        "Delivery times"
    ]

    # Public help site: not listed, searched or in the sitemap; its page shows a sign-in note.
    slug = (await api_client.get("/api/help/settings")).json()["slug"]
    api_client.cookies.clear()
    home = (await api_client.get(f"/help/{slug}")).text
    assert "Delivery times" in home and "Member discounts" not in home
    found = (await api_client.get(f"/api/help-site/{slug}/search?q=members")).json()
    assert found == []
    assert "Member" not in (await api_client.get(f"/help/{slug}/sitemap.xml")).text
    page = await api_client.get(f"/help/{slug}/articles/{secret['id']}-member-discounts")
    assert page.status_code == 403
    assert "for signed-in customers" in page.text and "15%" not in page.text
    assert 'name="robots" content="noindex"' in page.text
    ok = await api_client.get(f"/help/{slug}/articles/{public['id']}-delivery-times")
    assert ok.status_code == 200

    # Chat widget: hidden from visitors, shown to customers the website verified.
    hdr = {"Origin": SITE}
    tab = (await api_client.get("/api/widget/memkey/help", headers=hdr)).json()
    assert [a["title"] for a in tab["other"]] == ["Delivery times"]
    path = f"/api/widget/memkey/help/articles/{secret['id']}"
    r = await api_client.get(path, headers=hdr)
    assert r.status_code == 403 and r.json()["detail"] == "signed_in"

    def token(verified: bool, project_id: int = shop.id) -> str:
        return create_widget_token(
            WidgetVisitor(project_id, "v1", "Asha", "asha@shop.example", verified)
        )

    unverified = {**hdr, "X-Widget-Token": token(False)}
    assert (await api_client.get(path, headers=unverified)).status_code == 403
    other_project = {**hdr, "X-Widget-Token": token(True, shop.id + 99)}
    assert (await api_client.get(path, headers=other_project)).status_code == 403
    forged = {**hdr, "X-Widget-Token": token(True)[:-3] + "abc"}
    assert (await api_client.get(path, headers=forged)).status_code == 403

    member = {**hdr, "X-Widget-Token": token(True)}
    tab = (await api_client.get("/api/widget/memkey/help", headers=member)).json()
    assert sorted(a["title"] for a in tab["other"]) == ["Delivery times", "Member discounts"]
    hits = (await api_client.get("/api/widget/memkey/help/search?q=members", headers=member))
    assert [h["title"] for h in hits.json()] == ["Member discounts"]
    art = (await api_client.get(path, headers=member)).json()
    assert "15%" in art["body_html"] and art["url"] == ""  # the help site can't show it

    # Browsers ask before sending the pass from another website.
    pre = await api_client.options(
        "/api/widget/memkey/help",
        headers={**hdr, "Access-Control-Request-Headers": "x-widget-token"},
    )
    assert "X-Widget-Token" in pre.headers["access-control-allow-headers"]

    # Team only wins over signed-in, and back to everyone works.
    await _login(api_client, shop)
    r = await api_client.patch(f"/api/help/articles/{secret['id']}", json={"internal": True})
    assert r.json()["audience"] == "team"
    r = await api_client.patch(f"/api/help/articles/{secret['id']}", json={"audience": "everyone"})
    assert r.json()["audience"] == "everyone" and r.json()["internal"] is False


async def test_bot_uses_signed_in_articles_for_verified_customers_only(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    shop = Project(name="Bot Shop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)
    art = await _article(api_client, "Member discounts", "<p>Members get 15% off plans.</p>")
    await api_client.patch(f"/api/help/articles/{art['id']}", json={"audience": "signed_in"})
    assert await hc.sync_article_to_bot(db_session, art["id"])
    await db_session.refresh(shop)

    from app.models.knowledge import KnowledgeDoc

    doc = await db_session.get(KnowledgeDoc, (await _doc_id(db_session, art["id"])))
    # No link in answers: the help site would only show its sign-in page.
    assert doc is not None and doc.signed_in_only and doc.source_url is None

    index = await get_index(db_session, shop)
    q = await embed_query("discount for members?")
    assert search(index, q) == []
    assert search(index, q, include_signed_in=True)
    assert search(index, q, include_internal=True)  # team tools see everything


async def _doc_id(db: AsyncSession, article_id: int) -> int:
    from app.models.help import HelpArticle

    a = await db.get(HelpArticle, article_id)
    assert a is not None and a.knowledge_doc_id is not None
    return a.knowledge_doc_id
