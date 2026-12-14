"""Adding a whole help site: find its pages, add them all, name each by its page title."""

from unittest.mock import AsyncMock, patch

from app.services.bot import crawler

SITEMAP = b"""<?xml version="1.0"?><urlset>
<url><loc>https://help.shop.com</loc></url>
<url><loc>https://help.shop.com/docs</loc></url>
<url><loc>https://help.shop.com/docs/shipping/</loc></url>
<url><loc>https://help.shop.com/docs/returns#policy</loc></url>
<url><loc>https://help.shop.com/docs/logo.png</loc></url>
<url><loc>https://help.shop.com/blog/news</loc></url>
<url><loc>https://other.com/docs/x</loc></url>
</urlset>"""


def _fake_site(pages: dict[str, tuple[str, bytes]]) -> AsyncMock:
    async def fetch(url: str) -> tuple[str, str, bytes]:
        if url not in pages:
            raise crawler.IngestError("URL returned HTTP 404.")
        ct, body = pages[url]
        return url, ct, body

    return AsyncMock(side_effect=fetch)


async def test_sitemap_pages_inside_the_folder_only() -> None:
    site = _fake_site({"https://help.shop.com/sitemap.xml": ("application/xml", SITEMAP)})
    with patch.object(crawler, "_fetch", site), patch.object(
        crawler, "_check_resolves_public", AsyncMock()
    ):
        pages = await crawler.discover_pages("https://help.shop.com/docs")
    assert pages == ["https://help.shop.com/docs/returns", "https://help.shop.com/docs/shipping"]


async def test_no_sitemap_uses_the_page_links() -> None:
    html = b"""<html><nav><a href="/docs/a">A</a><a href="b">B</a>
    <a href="https://help.shop.com/docs/a#top">A again</a>
    <a href="/pricing">Pricing</a></nav></html>"""
    site = _fake_site({"https://help.shop.com/docs/": ("text/html", html)})
    with patch.object(crawler, "_fetch", site):
        pages = await crawler.discover_pages("https://help.shop.com/docs/")
    assert pages == ["https://help.shop.com/docs/a", "https://help.shop.com/docs/b"]


async def test_page_title_names_the_source() -> None:
    head = b"<html><title>Post Writer | Docs</title><body><h1>Post Writer</h1>"
    html = head + b"<p>words</p>" * 30
    site = _fake_site({"https://help.shop.com/docs/pw": ("text/html; charset=utf-8", html)})
    with patch.object(crawler, "_fetch", site):
        text, title = await crawler.fetch_page("https://help.shop.com/docs/pw")
    assert title == "Post Writer" and "words" in text
