"""The public help site at /help/<project> (server-rendered so Google can read it)."""

import json
import secrets
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from xml.sax.saxutils import escape as xml_escape

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel, Field
from sqlalchemy import case, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, is_manager
from app.core.client_ip import client_ip
from app.core.config import get_settings
from app.core.database import get_db
from app.core.guards import page_csp
from app.core.redis import get_redis
from app.models.help import HelpArticle, HelpCollection, HelpFeedback, HelpSearch
from app.models.project import Project
from app.services import help_center as hc
from app.services import help_site as site

router = APIRouter(tags=["help-site"])
templates = Jinja2Templates(directory=str(Path(__file__).resolve().parents[2] / "templates"))


async def _site(db: AsyncSession, slug: str) -> Project:
    project = await site.site_by_slug(db, slug)
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Help site not found")
    return project


def _path(url: str) -> str:
    """Links inside the site stay on whatever host served the page (absolute only for Google)."""
    return urlsplit(url).path


def _collection_url(project: Project, c: HelpCollection) -> str:
    return f"{hc.help_home_url(project)}/collections/{c.id}-{c.slug}"


def _ctx(request: Request, project: Project, **extra: Any) -> dict[str, Any]:
    s = site.site_settings(project)
    return {
        "request": request,
        "project": project,
        "s": s,
        "home_url": _path(hc.help_home_url(project)),
        "search_api": f"/api/help-site/{project.help_slug}/search",
        **extra,
    }


def _page(name: str, ctx: dict[str, Any], status_code: int = 200) -> HTMLResponse:
    nonce = secrets.token_urlsafe(12)
    ctx["nonce"] = nonce
    response = templates.TemplateResponse(ctx["request"], name, ctx, status_code=status_code)
    response.headers["Content-Security-Policy"] = page_csp(nonce)
    response.headers["Cache-Control"] = "public, max-age=60"
    return response


def _article_card(project: Project, a: HelpArticle) -> dict[str, Any]:
    return {
        "title": a.published_title,
        "description": a.published_description,
        "url": _path(hc.article_url(project, a)),
    }


@router.get("/help/{slug}", response_class=HTMLResponse, include_in_schema=False)
async def help_home(slug: str, request: Request, db: AsyncSession = Depends(get_db)) -> Response:
    project = await _site(db, slug)
    articles = await site.published_articles(db, project.id)
    cols = []
    for c in await site.collections(db, project.id):
        n = sum(1 for a in articles if a.collection_id == c.id)
        if n:
            cols.append({"c": c, "count": n, "url": _path(_collection_url(project, c))})
    popular = sorted(articles, key=lambda a: -a.views)[:6]
    loose = [a for a in articles if a.collection_id is None]
    return _page(
        "help/home.html",
        _ctx(
            request,
            project,
            collections=cols,
            popular=[_article_card(project, a) for a in popular],
            loose=[_article_card(project, a) for a in loose],
            total=len(articles),
        ),
    )


@router.get("/help/{slug}/collections/{ref}", response_class=HTMLResponse, include_in_schema=False)
async def help_collection(
    slug: str, ref: str, request: Request, db: AsyncSession = Depends(get_db)
) -> Response:
    project = await _site(db, slug)
    cid = ref.split("-", 1)[0]
    c = None
    if cid.isdigit():
        c = await db.scalar(
            select(HelpCollection).where(
                HelpCollection.id == int(cid), HelpCollection.project_id == project.id
            )
        )
    if c is None:
        raise HTTPException(status_code=404, detail="Collection not found")
    if ref != f"{c.id}-{c.slug}":
        return RedirectResponse(_path(_collection_url(project, c)), status_code=301)
    loose, grouped = site.group_by_section(
        await site.published_articles(db, project.id), await site.sections(db, project.id), c.id
    )
    return _page(
        "help/collection.html",
        _ctx(
            request,
            project,
            c=c,
            articles=[_article_card(project, a) for a in loose],
            sections=[
                {"title": s.title, "articles": [_article_card(project, a) for a in arts]}
                for s, arts in grouped
            ],
            total=len(loose) + sum(len(arts) for _, arts in grouped),
            canonical=_collection_url(project, c),
        ),
    )


@router.get("/help/{slug}/articles/{ref}", response_class=HTMLResponse, include_in_schema=False)
async def help_article(
    slug: str, ref: str, request: Request, db: AsyncSession = Depends(get_db)
) -> Response:
    project = await _site(db, slug)
    aid = ref.split("-", 1)[0]
    a = None
    if aid.isdigit():
        a = await db.scalar(
            select(HelpArticle).where(
                HelpArticle.id == int(aid), HelpArticle.project_id == project.id
            )
        )
    if a is None or not hc.is_published(a) or a.internal:
        raise HTTPException(status_code=404, detail="Article not found")
    url = hc.article_url(project, a)
    if ref != f"{a.id}-{a.slug}":
        return RedirectResponse(_path(url), status_code=301)  # old or shortened links still work
    if a.signed_in_only:
        # The help site has no sign-in: these are read in the chat on the client's website,
        # where the site vouches for the customer. Nothing of the article is shown here.
        return _page("help/locked.html", _ctx(request, project), status_code=403)
    return await _render_article(request, db, project, a, preview=False)


@router.get("/help-preview/{article_id}", response_class=HTMLResponse, include_in_schema=False)
async def help_article_preview(
    article_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: dict[str, Any] = Depends(get_current_user),
) -> Response:
    """The editor's unpublished copy, shown exactly as customers would see it (team only)."""
    a = await db.scalar(select(HelpArticle).where(HelpArticle.id == article_id))
    project = (
        await db.scalar(select(Project).where(Project.id == a.project_id)) if a else None
    )
    if a is None or project is None or not await is_manager(db, user, project.id):
        raise HTTPException(status_code=404, detail="Article not found")
    if not project.help_slug:
        await hc.ensure_help_slug(db, project)
        await db.commit()
    db.expunge(a)  # show the working copy without ever saving it as the live one
    a.published_title = a.title or "Untitled article"
    a.published_description = a.description
    a.published_body_html = a.body_html
    a.published_at_ms = a.updated_at_ms
    response = await _render_article(request, db, project, a, preview=True)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Robots-Tag"] = "noindex"
    return response


async def _render_article(
    request: Request, db: AsyncSession, project: Project, a: HelpArticle, preview: bool
) -> HTMLResponse:
    url = hc.article_url(project, a)
    body, toc = site.with_heading_ids(a.published_body_html or "")
    col = None
    related: list[dict[str, Any]] = []
    if a.collection_id is not None:
        col = await db.scalar(select(HelpCollection).where(HelpCollection.id == a.collection_id))
        siblings = [
            x for x in await site.published_articles(db, project.id)
            if x.collection_id == a.collection_id and x.id != a.id
        ]
        related = [_article_card(project, x) for x in siblings[:5]]
    s = site.site_settings(project)
    crumbs = [{"name": s["title"], "url": hc.help_home_url(project)}]
    if col is not None:
        crumbs.append({"name": col.title, "url": _collection_url(project, col)})
    crumbs.append({"name": a.published_title or "", "url": url})
    ld = [
        {
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": a.published_title,
            "description": a.published_description or "",
            "dateModified": _iso(a.published_at_ms),
            "datePublished": _iso(a.created_at_ms),
            "mainEntityOfPage": url,
            "publisher": {"@type": "Organization", "name": project.name},
        },
        {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
                {"@type": "ListItem", "position": i + 1, "name": c["name"], "item": c["url"]}
                for i, c in enumerate(crumbs)
            ],
        },
    ]
    return _page(
        "help/article.html",
        _ctx(
            request,
            project,
            a=a,
            body=body,
            toc=toc if len(toc) >= 2 else [],
            col=col,
            col_url=_path(_collection_url(project, col)) if col else None,
            related=related,
            canonical=url,
            minutes=site.reading_minutes(a.published_body_html or ""),
            updated=_date(a.published_at_ms),
            json_ld=json.dumps(ld).replace("</", "<\\/"),
            widget_key=project.widget_key if s["show_chat"] else None,
            api_base=f"/api/help-site/{project.help_slug}/articles/{a.id}",
            preview=preview,
        ),
    )


@router.get("/help/{slug}/search", response_class=HTMLResponse, include_in_schema=False)
async def help_search_page(
    slug: str,
    request: Request,
    q: str = Query(default="", max_length=200),
    db: AsyncSession = Depends(get_db),
) -> Response:
    project = await _site(db, slug)
    hits = site.search(await site.published_articles(db, project.id), q, limit=30) if q else []
    if q:
        await log_search(db, request, project, q, len(hits))
    results = [{**_article_card(project, h.article), "snippet": h.snippet} for h in hits]
    # Someone who found nothing is the reader who most needs the chat.
    s = site.site_settings(project)
    widget_key = project.widget_key if s["show_chat"] else None
    return _page(
        "help/search.html", _ctx(request, project, q=q, results=results, widget_key=widget_key)
    )


@router.get("/help/{slug}/sitemap.xml", include_in_schema=False)
async def help_sitemap(slug: str, db: AsyncSession = Depends(get_db)) -> Response:
    project = await _site(db, slug)
    urls: list[tuple[str, str | None]] = [(hc.help_home_url(project), None)]
    articles = await site.published_articles(db, project.id)
    for c in await site.collections(db, project.id):
        if any(a.collection_id == c.id for a in articles):
            urls.append((_collection_url(project, c), None))
    urls += [(hc.article_url(project, a), _iso(a.published_at_ms)[:10]) for a in articles]
    body = "".join(
        f"<url><loc>{xml_escape(u)}</loc>{f'<lastmod>{m}</lastmod>' if m else ''}</url>"
        for u, m in urls
    )
    return Response(
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{body}</urlset>',
        media_type="application/xml",
    )


@router.get("/robots.txt", include_in_schema=False)
async def robots(db: AsyncSession = Depends(get_db)) -> Response:
    """The front page and the help sites are for search engines; the dashboard stays out."""
    slugs = (
        await db.scalars(select(Project.help_slug).where(Project.help_slug.is_not(None)))
    ).all()
    base = get_settings().BASE_URL.rstrip("/")
    lines = ["User-agent: *", "Allow: /$", "Allow: /help/", "Allow: /llms.txt", "Disallow: /", ""]
    lines += [f"Sitemap: {base}/help/{s}/sitemap.xml" for s in slugs]
    return Response("\n".join(lines) + "\n", media_type="text/plain")


@router.get("/llms.txt", include_in_schema=False)
async def llms(db: AsyncSession = Depends(get_db)) -> Response:
    """The same for AI assistants: what this site is, and the help sites they may read."""
    slugs = (
        await db.scalars(select(Project.help_slug).where(Project.help_slug.is_not(None)))
    ).all()
    base = get_settings().BASE_URL.rstrip("/")
    text = (
        "# HelpAssist\n\n"
        "> HelpAssist brings customer chats from websites, Instagram, WhatsApp and email into one"
        " team inbox, with a bot that answers first.\n\n"
        "The dashboard is for signed-in team members only. The help sites are public.\n\n"
        f"## Pages\n\n- [Sign in]({base}/): the team's login page\n"
    )
    if slugs:
        text += "\n## Help sites\n\n" + "".join(
            f"- [Help: {s}]({base}/help/{s}): public help articles\n" for s in slugs
        )
    return Response(text, media_type="text/plain; charset=utf-8")


# --- JSON for the page's own scripts ------------------------------------------------------


@router.get("/api/help-site/{slug}/search")
async def help_search_api(
    slug: str,
    request: Request,
    q: str = Query(default="", max_length=200),
    log: bool = False,
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    project = await _site(db, slug)
    if not q.strip():
        return []
    # Search re-reads every published article, so one visitor can't hammer it.
    if not await _rate_ok(f"instaflow:helpsearch:{client_ip(request)}", 60, 60):
        raise HTTPException(status_code=429, detail="Too many searches, try again in a minute")
    hits = site.search(await site.published_articles(db, project.id), q, limit=8)
    if log:  # sent once the visitor stops typing, not for every keystroke
        await log_search(db, request, project, q, len(hits))
    return [{**_article_card(project, h.article), "snippet": h.snippet} for h in hits]


async def _rate_ok(key: str, limit: int, seconds: int) -> bool:
    r = get_redis()
    count = int(await r.incr(key))
    if count == 1:
        await r.expire(key, seconds)
    return count <= limit


@router.post("/api/help-site/{slug}/articles/{article_id}/view", status_code=204)
async def count_view(
    slug: str, article_id: int, request: Request, db: AsyncSession = Depends(get_db)
) -> None:
    """Sent by the page's script, so bots that don't run JavaScript aren't counted."""
    project = await _site(db, slug)
    await record_article_view(db, project, article_id, client_ip(request))


async def record_article_view(
    db: AsyncSession, project: Project, article_id: int, ip: str
) -> None:
    """Count one read (once per visitor per half hour). Also used by the chat widget."""
    if not await get_redis().set(f"instaflow:helpview:{article_id}:{ip}", 1, nx=True, ex=1800):
        return
    counted = await db.execute(
        update(HelpArticle)
        .where(
            HelpArticle.id == article_id,
            HelpArticle.project_id == project.id,
            HelpArticle.internal.is_(False),
            HelpArticle.published_body_html.is_not(None),
        )
        .values(views=HelpArticle.views + 1)
    )
    if getattr(counted, "rowcount", 0):
        await hc.record_view(db, project.id, article_id, hc.now_ms())
    await db.commit()


class FeedbackIn(BaseModel):
    helpful: bool
    # Old pages still send this; it's ignored; the server remembers each visitor's vote.
    previous: bool | None = None


@router.post("/api/help-site/{slug}/articles/{article_id}/feedback", status_code=204)
async def article_feedback(
    slug: str,
    article_id: int,
    body: FeedbackIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> None:
    project = await _site(db, slug)
    await apply_feedback(db, project, article_id, body, client_ip(request))


async def apply_feedback(
    db: AsyncSession, project: Project, article_id: int, body: FeedbackIn, ip: str
) -> None:
    """Record a "Was this helpful?" vote. Also used by the chat widget."""
    if not await _rate_ok(f"instaflow:helpfb:{ip}", 30, 3600):
        raise HTTPException(status_code=429, detail="Too many votes")
    # One vote per visitor per article: what they voted before comes from the server,
    # not from the page, so the same person can't push the counts up or down.
    r = get_redis()
    key = f"instaflow:helpvote:{article_id}:{ip}"
    before = await r.get(key)
    if isinstance(before, bytes):
        before = before.decode()
    new = "1" if body.helpful else "0"
    if before == new:
        return
    values: dict[str, Any] = {}
    if before == "1":
        values["helpful"] = case((HelpArticle.helpful > 0, HelpArticle.helpful - 1), else_=0)
    elif before == "0":
        values["not_helpful"] = case(
            (HelpArticle.not_helpful > 0, HelpArticle.not_helpful - 1), else_=0
        )
    if body.helpful:
        values["helpful"] = HelpArticle.helpful + 1
    else:
        values["not_helpful"] = HelpArticle.not_helpful + 1
    done = await db.execute(
        update(HelpArticle)
        .where(
            HelpArticle.id == article_id,
            HelpArticle.project_id == project.id,
            HelpArticle.internal.is_(False),
            HelpArticle.published_body_html.is_not(None),
        )
        .values(**values)
    )
    if not getattr(done, "rowcount", 0):
        return
    await db.commit()
    await r.set(key, new, ex=30 * 86400)


# The quick choices shown after "No". The comment is optional.
FEEDBACK_REASONS = ("unclear", "outdated", "missing", "other")


class ReasonIn(BaseModel):
    reason: str = Field(pattern="^(unclear|outdated|missing|other)$")
    comment: str = Field(default="", max_length=500)


@router.post("/api/help-site/{slug}/articles/{article_id}/feedback/reason", status_code=204)
async def article_feedback_reason(
    slug: str,
    article_id: int,
    body: ReasonIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> None:
    project = await _site(db, slug)
    await save_feedback_reason(db, project, article_id, body, client_ip(request), "site")


async def save_feedback_reason(
    db: AsyncSession, project: Project, article_id: int, body: ReasonIn, ip: str, source: str
) -> None:
    """Keep why a reader found the article unhelpful. Also used by the chat widget."""
    if not await _rate_ok(f"instaflow:helpwhy:{ip}", 10, 3600):
        raise HTTPException(status_code=429, detail="Too many messages")
    found = await db.scalar(
        select(HelpArticle.id).where(
            HelpArticle.id == article_id,
            HelpArticle.project_id == project.id,
            HelpArticle.internal.is_(False),
            HelpArticle.published_body_html.is_not(None),
        )
    )
    if found is None:
        return
    db.add(
        HelpFeedback(
            project_id=project.id,
            article_id=article_id,
            reason=body.reason,
            comment=" ".join(body.comment.split())[:500],
            source=source,
            created_at_ms=hc.now_ms(),
        )
    )
    await db.commit()


async def log_search(db: AsyncSession, request: Request, project: Project, q: str,
                      results: int) -> None:
    """Remember the search for the team's stats (a few per visitor per minute at most)."""
    key = " ".join(q.lower().split())[:200]
    if len(key) < 2 or not await _rate_ok(
        f"instaflow:helpsearch:{client_ip(request)}:{int(time.time() // 60)}", 10, 60
    ):
        return
    db.add(
        HelpSearch(
            project_id=project.id,
            query=q.strip()[:200],
            query_key=key,
            results=results,
            created_at_ms=hc.now_ms(),
        )
    )
    await db.commit()


def _iso(ms: int | None) -> str:
    from datetime import UTC, datetime

    return datetime.fromtimestamp((ms or 0) / 1000, UTC).isoformat() if ms else ""


def _date(ms: int | None) -> str:
    from datetime import UTC, datetime

    if not ms:
        return ""
    d = datetime.fromtimestamp(ms / 1000, UTC)
    return f"{d.day} {d.strftime('%B %Y')}"
