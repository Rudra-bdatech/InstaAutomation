"""The chat widget's Help tab: the project's published Help Center articles, inside the chat.

Same rules as the rest of the widget API: called from the client's website, checked against
the project's allowed websites and rate-limited. Only published, public articles are shown,
plus signed-in-only ones when the widget's visitor pass (X-Widget-Token) says the website
verified this customer.
"""

import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.help_public import (
    FeedbackIn,
    ReasonIn,
    apply_feedback,
    log_search,
    record_article_view,
    save_feedback_reason,
    templates,
)
from app.api.routes.widget import _check_origin, _project_by_key, _rate_limit, _request_origin
from app.core.client_ip import client_ip
from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import verify_widget_token
from app.models.help import HelpArticle, HelpCollection
from app.models.project import Project
from app.services import help_center as hc
from app.services import help_site as site

router = APIRouter(tags=["widget-help"])

# Links and images saved as "/media/..." must point at HelpAssist, not the client's website.
_RELATIVE = re.compile(r'(\s(?:src|href)=")/(?!/)')


def help_url(project: Project) -> str:
    """The full help site, if it is switched on (for "Open in Help Center")."""
    if project.help_slug and site.site_settings(project)["enabled"]:
        return hc.help_home_url(project)
    return ""


async def _project(db: AsyncSession, key: str, request: Request, per_minute: int) -> Project:
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    await _rate_limit("help", client_ip(request), per_minute)
    return project


def _signed_in(request: Request, project: Project) -> bool:
    """A customer the website signed in (verified identity) for this project."""
    visitor = verify_widget_token(request.headers.get("x-widget-token") or "")
    return visitor is not None and visitor.project_id == project.id and visitor.verified


def _icon_svg(name: str) -> str:
    """The collection's icon, drawn the same as on the help site."""
    icons: Any = templates.get_template("help/_icons.html").module
    return str(icons.icon(name)).strip()


def _card(a: HelpArticle) -> dict[str, Any]:
    return {"id": a.id, "title": a.published_title, "description": a.published_description or ""}


@router.get("/api/widget/{key}/help")
async def help_home(
    key: str, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Collections with their articles, plus the most-read ones."""
    project = await _project(db, key, request, 60)
    articles = await site.published_articles(db, project.id, _signed_in(request, project))
    secs = await site.sections(db, project.id)
    cols = []
    for c in await site.collections(db, project.id):
        loose, grouped = site.group_by_section(articles, secs, c.id)
        if loose or grouped:
            cols.append(
                {
                    "id": c.id,
                    "title": c.title,
                    "description": c.description,
                    "icon_svg": _icon_svg(c.icon),
                    # Every article (older widgets list just these), then the same split by heading.
                    "articles": [_card(a) for a in loose]
                    + [_card(a) for _, arts in grouped for a in arts],
                    "loose": [_card(a) for a in loose],
                    "sections": [
                        {"title": s.title, "articles": [_card(a) for a in arts]}
                        for s, arts in grouped
                    ],
                }
            )
    known = {c["id"] for c in cols}
    return {
        "collections": cols,
        "other": [_card(a) for a in articles if a.collection_id not in known],
        # With only a few articles, a "Popular" list would just repeat them.
        "popular": [_card(a) for a in sorted(articles, key=lambda a: -a.views)[:5] if a.views]
        if len(articles) > 6
        else [],
        "total": len(articles),
        "help_url": help_url(project),
    }


@router.get("/api/widget/{key}/help/search")
async def help_search(
    key: str,
    request: Request,
    q: str = Query(default="", max_length=200),
    log: bool = False,
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    project = await _project(db, key, request, 120)
    if not q.strip():
        return []
    articles = await site.published_articles(db, project.id, _signed_in(request, project))
    hits = site.search(articles, q, limit=8)
    if log:  # sent once the visitor stops typing
        await log_search(db, request, project, q, len(hits))
    return [{**_card(h.article), "snippet": h.snippet} for h in hits]


@router.get("/api/widget/{key}/help/articles/{article_id}")
async def help_article(
    key: str, article_id: int, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    project = await _project(db, key, request, 60)
    a = await db.scalar(
        select(HelpArticle).where(
            HelpArticle.id == article_id,
            HelpArticle.project_id == project.id,
            HelpArticle.internal.is_(False),
            HelpArticle.published_body_html.is_not(None),
        )
    )
    if a is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    if a.signed_in_only and not _signed_in(request, project):
        # e.g. a teammate sent it to a visitor who isn't signed in on the website.
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="signed_in")
    collection = None
    if a.collection_id is not None:
        collection = await db.scalar(
            select(HelpCollection.title).where(HelpCollection.id == a.collection_id)
        )
    base = get_settings().BASE_URL.rstrip("/")
    return {
        **_card(a),
        "collection": collection,
        "body_html": _RELATIVE.sub(rf"\1{base}/", a.published_body_html or ""),
        "updated_ms": a.published_at_ms,
        # The help site can't show signed-in articles, so no "Open in Help Center" link.
        "url": hc.article_url(project, a) if help_url(project) and not a.signed_in_only else "",
    }


@router.post("/api/widget/{key}/help/articles/{article_id}/view", status_code=204)
async def help_article_view(
    key: str, article_id: int, request: Request, db: AsyncSession = Depends(get_db)
) -> None:
    project = await _project(db, key, request, 60)
    await record_article_view(db, project, article_id, client_ip(request))


@router.post("/api/widget/{key}/help/articles/{article_id}/feedback", status_code=204)
async def help_article_feedback(
    key: str,
    article_id: int,
    body: FeedbackIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> None:
    project = await _project(db, key, request, 60)
    await apply_feedback(db, project, article_id, body, client_ip(request))


@router.post("/api/widget/{key}/help/articles/{article_id}/feedback/reason", status_code=204)
async def help_article_feedback_reason(
    key: str,
    article_id: int,
    body: ReasonIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> None:
    project = await _project(db, key, request, 60)
    await save_feedback_reason(db, project, article_id, body, client_ip(request), "chat")
