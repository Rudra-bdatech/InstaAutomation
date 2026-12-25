"""Updates: admins write news posts here; the chatbot shows them in its own tab.

The public endpoints at the bottom are called from the client's website, with the same rules
as the rest of the widget API (allowed websites only, rate-limited).
"""

import re
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_project
from app.api.routes.widget import _check_origin, _project_by_key, _rate_limit, _request_origin
from app.core.client_ip import client_ip
from app.core.config import get_settings
from app.core.database import get_db
from app.models.project import Project
from app.models.update import ProjectUpdate, UpdateReaction
from app.services import updates as svc
from app.services.audit import audited
from app.services.help_center import clean_html

router = APIRouter(tags=["updates"])

_RELATIVE = re.compile(r'(\s(?:src|href)=")/(?!/)')


def _now() -> int:
    return int(time.time() * 1000)


class UpdateIn(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    summary: str | None = Field(default=None, max_length=200)
    body_html: str | None = Field(default=None, max_length=200_000)
    image_url: str | None = Field(default=None, max_length=1000)
    tag: str | None = Field(default=None, max_length=24)
    tag_color: str | None = Field(default=None, max_length=7)
    button_label: str | None = Field(default=None, max_length=30)
    button_url: str | None = Field(default=None, max_length=500)
    pinned: bool | None = None
    published: bool | None = None
    published_at_ms: int | None = Field(default=None, ge=0, le=4_102_444_800_000)


class ReactIn(BaseModel):
    visitor: str = Field(pattern=r"^[A-Za-z0-9_-]{8,40}$")
    emoji: str = Field(max_length=16)
    on: bool = True


def _row(post: ProjectUpdate, reactions: dict[str, int], now_ms: int) -> dict[str, Any]:
    """What the list needs: everything but the story itself, which can be long."""
    return {
        "id": post.id,
        "title": post.title,
        "summary": post.summary,
        "shown_summary": svc.summary_of(post),
        "image_url": post.image_url,
        "tag": post.tag,
        "tag_color": post.tag_color,
        "button_label": post.button_label,
        "button_url": post.button_url,
        "pinned": post.pinned,
        "status": svc.status_of(post, now_ms),
        "published": post.published,
        "published_at_ms": post.published_at_ms,
        "views": post.views,
        "clicks": post.clicks,
        "reactions": reactions,
        "updated_at_ms": post.updated_at_ms,
    }


def _out(post: ProjectUpdate, reactions: dict[str, int], now_ms: int) -> dict[str, Any]:
    return {**_row(post, reactions, now_ms), "body_html": post.body_html}


async def _post(db: AsyncSession, project: Project, post_id: int) -> ProjectUpdate:
    post = await db.scalar(
        select(ProjectUpdate).where(
            ProjectUpdate.id == post_id, ProjectUpdate.project_id == project.id
        )
    )
    if post is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Update not found")
    return post


def _bad(text: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=text)


def _apply(post: ProjectUpdate, body: UpdateIn) -> None:
    if body.title is not None:
        title = " ".join(body.title.split())
        if not title:
            raise _bad("Give the update a title.")
        post.title = title
    if body.summary is not None:
        post.summary = " ".join(body.summary.split())
    if body.body_html is not None:
        post.body_html = clean_html(body.body_html)
    if body.image_url is not None:
        post.image_url = svc.clean_image(body.image_url)
        if body.image_url.strip() and not post.image_url:
            raise _bad("The picture needs a link that starts with https://")
    if body.tag is not None:
        post.tag = " ".join(body.tag.split())
    if body.tag_color is not None:
        post.tag_color = svc.clean_color(body.tag_color)
    if body.button_label is not None:
        post.button_label = " ".join(body.button_label.split())
    if body.button_url is not None:
        post.button_url = svc.clean_web_url(body.button_url)
        if body.button_url.strip() and not post.button_url:
            raise _bad("The button's link is not a web address.")
    if body.pinned is not None:
        post.pinned = body.pinned
    if "published_at_ms" in body.model_fields_set:
        post.published_at_ms = body.published_at_ms
    if body.published is not None:
        post.published = body.published
    now = _now()
    if post.published and not post.published_at_ms:
        post.published_at_ms = now  # the day it went out
    post.updated_at_ms = now


@router.get("/api/updates")
async def list_updates(
    db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> dict[str, Any]:
    posts = (
        await db.scalars(
            select(ProjectUpdate)
            .where(ProjectUpdate.project_id == project.id)
            .order_by(ProjectUpdate.id.desc())
        )
    ).all()
    now = _now()
    counts = await svc.reaction_counts(db, [p.id for p in posts])
    # As visitors see them; drafts and scheduled ones first, since they still need the team.
    order = sorted(
        posts,
        key=lambda p: (
            svc.status_of(p, now) == "live",
            not p.pinned if svc.status_of(p, now) == "live" else False,
            -(p.published_at_ms or p.updated_at_ms),
        ),
    )
    return {
        "settings": svc.settings_of(project),
        "emojis": list(svc.EMOJIS),
        "updates": [_row(p, counts.get(p.id, {}), now) for p in order],
    }


@router.put("/api/updates/settings")
async def save_updates_settings(
    body: dict[str, Any],
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    # Two quick changes (a new name, then an icon) wait for each other, so neither is lost.
    await db.refresh(project, with_for_update=True)
    saved = svc.clean_settings({**svc.settings_of(project), **body})
    project.widget_settings = {**(project.widget_settings or {}), "updates": saved}
    await db.commit()
    return saved


@router.post("/api/updates", status_code=status.HTTP_201_CREATED)
async def create_update(
    body: UpdateIn, db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> dict[str, Any]:
    if body.title is None:
        raise _bad("Give the update a title.")
    count = await db.scalar(
        select(func.count())
        .select_from(ProjectUpdate)
        .where(ProjectUpdate.project_id == project.id)
    )
    if int(count or 0) >= svc.MAX_UPDATES:
        raise _bad(f"You can have up to {svc.MAX_UPDATES} updates. Delete an old one first.")
    now = _now()
    post = ProjectUpdate(
        project_id=project.id,
        title="",
        summary="",
        body_html="",
        image_url="",
        tag="",
        tag_color="",
        button_label="",
        button_url="",
        pinned=False,
        published=False,
        views=0,
        clicks=0,
        created_at_ms=now,
        updated_at_ms=now,
    )
    _apply(post, body)
    db.add(post)
    await db.commit()
    return _out(post, {}, _now())


@router.get("/api/updates/{post_id}")
async def one_update(
    post_id: int, db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> dict[str, Any]:
    """One update with its full text, for the editor."""
    post = await _post(db, project, post_id)
    counts = await svc.reaction_counts(db, [post.id])
    return _out(post, counts.get(post.id, {}), _now())


@router.patch("/api/updates/{post_id}")
async def change_update(
    post_id: int,
    body: UpdateIn,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    post = await _post(db, project, post_id)
    _apply(post, body)
    await db.commit()
    counts = await svc.reaction_counts(db, [post.id])
    return _out(post, counts.get(post.id, {}), _now())


@router.delete(
    "/api/updates/{post_id}", status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(audited("Deleted an update"))],
)
async def delete_update(
    post_id: int, db: AsyncSession = Depends(get_db), project: Project = Depends(get_project)
) -> None:
    post = await _post(db, project, post_id)
    await db.execute(delete(UpdateReaction).where(UpdateReaction.update_id == post.id))
    await db.delete(post)
    await db.commit()


# --- Called by the chatbot on the client's website ---------------------------------------------


async def _site(db: AsyncSession, key: str, request: Request, per_minute: int) -> Project:
    project = await _project_by_key(db, key)
    _check_origin(project, _request_origin(request))
    await _rate_limit("updates", client_ip(request), per_minute)
    if not svc.settings_of(project)["enabled"]:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Updates are off")
    return project


async def _live(db: AsyncSession, project: Project, post_id: int) -> ProjectUpdate:
    post = await svc.live_post(db, project.id, post_id, _now())
    if post is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Update not found")
    return post


Visitor = Query(default="", max_length=40, pattern=r"^[A-Za-z0-9_-]*$")


@router.get("/api/widget/{key}/updates")
async def widget_updates(
    key: str,
    request: Request,
    visitor: str = Visitor,
    skip: int = Query(default=0, ge=0, le=svc.MAX_UPDATES),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    project = await _site(db, key, request, 60)
    posts, more = await svc.feed(db, project.id, _now(), skip)
    ids = [p.id for p in posts]
    counts = await svc.reaction_counts(db, ids)
    mine = await svc.my_reactions(db, ids, visitor)
    return {
        "updates": [
            {**svc.card(p), "reactions": counts.get(p.id, {}), "mine": mine.get(p.id, [])}
            for p in posts
        ],
        "more": more,
    }


@router.get("/api/widget/{key}/updates/{post_id}")
async def widget_update(
    key: str,
    post_id: int,
    request: Request,
    visitor: str = Visitor,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    project = await _site(db, key, request, 60)
    post = await _live(db, project, post_id)
    counts = await svc.reaction_counts(db, [post.id])
    mine = await svc.my_reactions(db, [post.id], visitor)
    base = get_settings().BASE_URL.rstrip("/")
    return {
        **svc.card(post),
        "body_html": _RELATIVE.sub(rf"\1{base}/", post.body_html),
        "button_label": post.button_label or "Learn more",
        "button_url": post.button_url,
        "reactions": counts.get(post.id, {}),
        "mine": mine.get(post.id, []),
    }


@router.post("/api/widget/{key}/updates/{post_id}/view", status_code=204)
async def widget_update_view(
    key: str, post_id: int, request: Request, db: AsyncSession = Depends(get_db)
) -> None:
    project = await _site(db, key, request, 60)
    post = await _live(db, project, post_id)
    await db.execute(
        update(ProjectUpdate)
        .where(ProjectUpdate.id == post.id)
        .values(views=ProjectUpdate.views + 1)
    )
    await db.commit()


@router.post("/api/widget/{key}/updates/{post_id}/click", status_code=204)
async def widget_update_click(
    key: str, post_id: int, request: Request, db: AsyncSession = Depends(get_db)
) -> None:
    project = await _site(db, key, request, 60)
    post = await _live(db, project, post_id)
    await db.execute(
        update(ProjectUpdate)
        .where(ProjectUpdate.id == post.id)
        .values(clicks=ProjectUpdate.clicks + 1)
    )
    await db.commit()


@router.post("/api/widget/{key}/updates/{post_id}/react")
async def widget_update_react(
    key: str,
    post_id: int,
    body: ReactIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Add or take back one emoji. Each browser counts once per emoji."""
    project = await _site(db, key, request, 60)
    s = svc.settings_of(project)
    if not s["reactions"] or body.emoji not in s["emojis"]:
        raise _bad("This reaction is not offered.")
    post = await _live(db, project, post_id)
    post_id = post.id
    if body.on:
        db.add(
            UpdateReaction(
                update_id=post_id, visitor=body.visitor, emoji=body.emoji, created_at_ms=_now()
            )
        )
    else:
        await db.execute(
            delete(UpdateReaction).where(
                UpdateReaction.update_id == post_id,
                UpdateReaction.visitor == body.visitor,
                UpdateReaction.emoji == body.emoji,
            )
        )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()  # tapped twice: it already counts
    counts = await svc.reaction_counts(db, [post_id])
    mine = await svc.my_reactions(db, [post_id], body.visitor)
    return {"reactions": counts.get(post_id, {}), "mine": mine.get(post_id, [])}
