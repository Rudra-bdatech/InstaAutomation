"""Help Center editing for the dashboard: collections, articles, publishing and versions."""

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin, get_project
from app.core.config import get_settings
from app.core.database import get_db
from app.core.redis import get_redis
from app.models.help import (
    HelpArticle,
    HelpArticleVersion,
    HelpArticleView,
    HelpCollection,
    HelpFeedback,
    HelpSearch,
    HelpSection,
)
from app.models.message import Message
from app.models.project import Project
from app.services import help_ai
from app.services import help_center as hc
from app.services import help_import as importer
from app.services import help_site as site
from app.services.audit import audited
from app.services.bot.crawler import validate_public_url

router = APIRouter(prefix="/api/help", tags=["help-center"])

ICONS = {
    "book", "rocket", "truck", "rotate", "card", "shield", "user", "settings", "message",
    "sparkles", "box", "tag", "gift", "wrench", "globe", "heart", "bell", "lock", "phone",
    "file",
}


async def _queue_bot_sync(request: Request, article_id: int) -> None:
    """Ask the worker to refresh the chatbot's copy. Publishing still works if it's down."""
    pool = getattr(request.app.state, "arq", None)
    if pool is not None:
        await pool.enqueue_job("sync_help_article_job", article_id)


def _collection_out(c: HelpCollection, count: int = 0) -> dict[str, Any]:
    return {
        "id": c.id,
        "title": c.title,
        "slug": c.slug,
        "description": c.description,
        "icon": c.icon,
        "position": c.position,
        "article_count": count,
    }


def _article_out(project: Project, a: HelpArticle, full: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": a.id,
        "collection_id": a.collection_id,
        "section_id": a.section_id,
        "slug": a.slug,
        "title": a.title,
        "description": a.description,
        "position": a.position,
        "status": "published" if hc.is_published(a) else "draft",
        "has_unpublished_changes": hc.has_unpublished_changes(a),
        "author": a.author,
        "views": a.views,
        "helpful": a.helpful,
        "not_helpful": a.not_helpful,
        "in_bot": a.knowledge_doc_id is not None,
        "internal": a.internal,
        "audience": hc.audience(a),
        "published_at_ms": a.published_at_ms,
        "updated_at_ms": a.updated_at_ms,
        "url": hc.article_url(project, a)
        if project.help_slug and hc.is_published(a) and not a.internal
        else None,
    }
    if full:
        out["body_html"] = a.body_html
    return out


async def _article(db: AsyncSession, project: Project, article_id: int) -> HelpArticle:
    a = await db.scalar(
        select(HelpArticle).where(
            HelpArticle.id == article_id, HelpArticle.project_id == project.id
        )
    )
    if a is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    return a


async def _collection(db: AsyncSession, project: Project, cid: int | None) -> HelpCollection | None:
    if cid is None:
        return None
    c = await db.scalar(
        select(HelpCollection).where(
            HelpCollection.id == cid, HelpCollection.project_id == project.id
        )
    )
    if c is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Collection not found")
    return c


def _section_out(s: HelpSection) -> dict[str, Any]:
    return {
        "id": s.id,
        "collection_id": s.collection_id,
        "title": s.title,
        "position": s.position,
    }


async def _section(
    db: AsyncSession, project: Project, sid: int | None, collection_id: int | None
) -> HelpSection | None:
    """A section of this project; it must belong to `collection_id`."""
    if sid is None:
        return None
    s = await db.scalar(
        select(HelpSection).where(HelpSection.id == sid, HelpSection.project_id == project.id)
    )
    if s is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Section not found")
    if s.collection_id != collection_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="That section is in a different collection",
        )
    return s


# --- overview ------------------------------------------------------------------------------


@router.get("")
async def overview(
    project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    counts = await hc.article_counts(db, project.id)
    collections = (
        await db.scalars(
            select(HelpCollection)
            .where(HelpCollection.project_id == project.id)
            .order_by(HelpCollection.position, HelpCollection.id)
        )
    ).all()
    articles = (
        await db.scalars(
            select(HelpArticle)
            .where(HelpArticle.project_id == project.id)
            .order_by(HelpArticle.position, HelpArticle.id)
        )
    ).all()
    sections = (
        await db.scalars(
            select(HelpSection)
            .where(HelpSection.project_id == project.id)
            .order_by(HelpSection.position, HelpSection.id)
        )
    ).all()
    return {
        "help_url": hc.help_home_url(project) if project.help_slug else None,
        "collections": [_collection_out(c, counts.get(c.id, 0)) for c in collections],
        "sections": [_section_out(s) for s in sections],
        "articles": [_article_out(project, a) for a in articles],
    }


# --- help site settings -------------------------------------------------------------------


def _settings_out(project: Project) -> dict[str, Any]:
    return {
        **site.site_settings(project),
        "slug": project.help_slug,
        "help_url": hc.help_home_url(project) if project.help_slug else None,
        "defaults": {"title": f"{project.name} Help Center"},
        "raw": project.help_settings or {},
    }


@router.get("/settings")
async def get_site_settings(
    project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    if not project.help_slug:
        await hc.ensure_help_slug(db, project)
        await db.commit()
    return _settings_out(project)


class SiteSettingsIn(BaseModel):
    settings: dict[str, Any]
    slug: str | None = Field(default=None, max_length=64)


@router.put("/settings")
async def save_site_settings(
    body: SiteSettingsIn,
    request: Request,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    try:
        project.help_settings = site.clean_site_settings(body.settings)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    moved = False
    if body.slug is not None:
        wanted = hc.slugify(body.slug, "")[:40]
        if len(wanted) < 2:
            raise HTTPException(status_code=400, detail="The address needs at least 2 letters.")
        if wanted != project.help_slug:
            taken = await db.scalar(
                select(Project.id).where(Project.help_slug == wanted, Project.id != project.id)
            )
            if taken is not None:
                raise HTTPException(status_code=400, detail="That address is already taken.")
            project.help_slug = wanted
            moved = True
    await db.commit()
    if moved:  # the bot's links point at the old address
        for aid in (
            await db.scalars(
                select(HelpArticle.id).where(
                    HelpArticle.project_id == project.id, HelpArticle.knowledge_doc_id.is_not(None)
                )
            )
        ).all():
            await _queue_bot_sync(request, aid)
    return _settings_out(project)


# --- collections ---------------------------------------------------------------------------


class CollectionIn(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=400)
    icon: str = Field(default="book", max_length=32)


@router.post("/collections", status_code=status.HTTP_201_CREATED)
async def create_collection(
    body: CollectionIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    at = hc.now_ms()
    last = await db.scalar(
        select(HelpCollection.position)
        .where(HelpCollection.project_id == project.id)
        .order_by(HelpCollection.position.desc())
        .limit(1)
    )
    c = HelpCollection(
        project_id=project.id,
        title=body.title.strip(),
        slug=await hc.unique_slug(db, HelpCollection, project.id, hc.slugify(body.title, "topic")),
        description=body.description.strip(),
        icon=body.icon if body.icon in ICONS else "book",
        position=(last or 0) + 1,
        created_at_ms=at,
        updated_at_ms=at,
    )
    db.add(c)
    await db.commit()
    return _collection_out(c)


@router.patch("/collections/{cid}")
async def update_collection(
    cid: int,
    body: CollectionIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    c = await _collection(db, project, cid)
    assert c is not None
    if body.title.strip() != c.title:
        c.slug = await hc.unique_slug(
            db, HelpCollection, project.id, hc.slugify(body.title, "topic"), c.id
        )
    c.title = body.title.strip()
    c.description = body.description.strip()
    c.icon = body.icon if body.icon in ICONS else "book"
    c.updated_at_ms = hc.now_ms()
    await db.commit()
    return _collection_out(c)


@router.delete(
    "/collections/{cid}", status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(audited("Deleted a help collection"))],
)
async def delete_collection(
    cid: int, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> None:
    """Deletes the collection only; its articles move to "No collection"."""
    c = await _collection(db, project, cid)
    for a in (
        await db.scalars(select(HelpArticle).where(HelpArticle.collection_id == cid))
    ).all():
        a.collection_id = None
        a.section_id = None
    for s in (await db.scalars(select(HelpSection).where(HelpSection.collection_id == cid))).all():
        await db.delete(s)
    await db.delete(c)
    await db.commit()


class OrderIn(BaseModel):
    ids: list[int] = Field(max_length=2000)


@router.put("/collections/order")
async def order_collections(
    body: OrderIn, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, bool]:
    rows = {
        c.id: c
        for c in (
            await db.scalars(select(HelpCollection).where(HelpCollection.project_id == project.id))
        ).all()
    }
    for pos, cid in enumerate(body.ids):
        if cid in rows:
            rows[cid].position = pos
    await db.commit()
    return {"ok": True}


# --- sections (headings inside a collection) ----------------------------------------------


class SectionIn(BaseModel):
    title: str = Field(min_length=1, max_length=120)


class SectionCreate(SectionIn):
    collection_id: int


@router.post("/sections", status_code=status.HTTP_201_CREATED)
async def create_section(
    body: SectionCreate,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    await _collection(db, project, body.collection_id)
    last = await db.scalar(
        select(HelpSection.position)
        .where(HelpSection.collection_id == body.collection_id)
        .order_by(HelpSection.position.desc())
        .limit(1)
    )
    at = hc.now_ms()
    s = HelpSection(
        project_id=project.id,
        collection_id=body.collection_id,
        title=body.title.strip(),
        position=(last or 0) + 1,
        created_at_ms=at,
        updated_at_ms=at,
    )
    db.add(s)
    await db.commit()
    return _section_out(s)


async def _own_section(db: AsyncSession, project: Project, sid: int) -> HelpSection:
    s = await db.scalar(
        select(HelpSection).where(HelpSection.id == sid, HelpSection.project_id == project.id)
    )
    if s is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Section not found")
    return s


@router.patch("/sections/{sid}")
async def rename_section(
    sid: int,
    body: SectionIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    s = await _own_section(db, project, sid)
    s.title = body.title.strip()
    s.updated_at_ms = hc.now_ms()
    await db.commit()
    return _section_out(s)


@router.delete("/sections/{sid}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_section(
    sid: int, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> None:
    """Deletes the heading only; its articles stay in the collection."""
    s = await _own_section(db, project, sid)
    for a in (await db.scalars(select(HelpArticle).where(HelpArticle.section_id == sid))).all():
        a.section_id = None
    await db.delete(s)
    await db.commit()


class SectionOrderIn(BaseModel):
    collection_id: int
    ids: list[int] = Field(max_length=500)


@router.put("/sections/order")
async def order_sections(
    body: SectionOrderIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    rows = {
        s.id: s
        for s in (
            await db.scalars(
                select(HelpSection).where(
                    HelpSection.project_id == project.id,
                    HelpSection.collection_id == body.collection_id,
                )
            )
        ).all()
    }
    for pos, sid in enumerate(body.ids):
        if sid in rows:
            rows[sid].position = pos
    await db.commit()
    return {"ok": True}


class ArticleOrderIn(BaseModel):
    collection_id: int | None = None
    section_id: int | None = None
    ids: list[int] = Field(max_length=2000)


@router.put("/articles/order")
async def order_articles(
    body: ArticleOrderIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    """Sets the order inside one collection (or one of its sections); articles dragged in from
    elsewhere move here."""
    await _collection(db, project, body.collection_id)
    await _section(db, project, body.section_id, body.collection_id)
    rows = {
        a.id: a
        for a in (
            await db.scalars(
                select(HelpArticle).where(
                    HelpArticle.project_id == project.id, HelpArticle.id.in_(body.ids)
                )
            )
        ).all()
    }
    for pos, aid in enumerate(body.ids):
        if aid in rows:
            rows[aid].position = pos
            rows[aid].collection_id = body.collection_id
            rows[aid].section_id = body.section_id
    await db.commit()
    return {"ok": True}


# --- AI writing help --------------------------------------------------------------------


class AiIn(BaseModel):
    action: str = Field(max_length=20)
    html: str = Field(default="", max_length=help_ai.MAX_INPUT_CHARS)
    title: str = Field(default="", max_length=200)


@router.post("/ai")
async def ai_write(
    body: AiIn, project: Project = Depends(get_project)
) -> dict[str, str]:
    """Rewrites part of an article (or writes its description). Nothing is saved here:
    the editor puts the result in, so Undo still works."""
    if body.action != "describe" and body.action not in help_ai.ACTIONS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown action")
    if not hc.html_to_text(body.html).strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Write something first"
        )
    if not get_settings().GEMINI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="AI isn't set up on this server"
        )
    if not await _ai_rate_ok(project.id):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many AI requests. Try again in a minute.",
        )
    if body.action == "describe":
        text = await help_ai.describe(body.title, body.html)
        if not text:
            raise _ai_busy()
        return {"text": text}
    html = await help_ai.rewrite(body.html, body.action)
    if not html:
        raise _ai_busy()
    return {"html": html}


def _ai_busy() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="The AI is busy (free daily limit or a hiccup). Try again in a minute.",
    )


async def _ai_rate_ok(project_id: int) -> bool:
    r = get_redis()
    key = f"instaflow:{project_id}:help-ai"
    count = int(await r.incr(key))
    if count == 1:
        await r.expire(key, 60)
    return count <= 20


# --- import from another help website ------------------------------------------------------


class ImportScanIn(BaseModel):
    url: str = Field(min_length=1, max_length=1024)
    whole_site: bool = True


@router.post("/import/scan")
async def import_scan(
    body: ImportScanIn, project: Project = Depends(get_project)
) -> dict[str, Any]:
    """List the pages that can be imported from a link (nothing is saved yet)."""
    try:
        pages = await importer.find_pages(body.url, body.whole_site)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return {"pages": [{"url": u, "label": importer.page_label(u, body.url)} for u in pages]}


class ImportIn(BaseModel):
    urls: list[str] = Field(min_length=1, max_length=importer.MAX_IMPORT_PAGES)
    collection_id: int | None = None
    publish: bool = False


@router.post("/import", status_code=status.HTTP_202_ACCEPTED)
async def import_start(
    body: ImportIn,
    request: Request,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    """Import the chosen pages in the background; poll GET /import for progress."""
    await _collection(db, project, body.collection_id)
    urls: list[str] = []
    for raw in body.urls:
        try:
            url = validate_public_url(raw)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if url not in urls:
            urls.append(url)
    current = await importer.get_status(project.id)
    if current and current.get("running"):
        started = int(current.get("started_at_ms") or 0)
        if hc.now_ms() - started < 45 * 60 * 1000:  # an older one died with the worker
            raise HTTPException(status_code=409, detail="An import is already running.")
    pool = getattr(request.app.state, "arq", None)
    if pool is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Background worker is unavailable; try again shortly.",
        )
    queued = {
        "running": True, "total": len(urls), "done": 0, "created": 0,
        "published": body.publish, "skipped": [], "started_at_ms": hc.now_ms(),
    }
    await importer.set_status(project.id, queued)
    await pool.enqueue_job(
        "import_help_job",
        project.id,
        urls,
        body.collection_id,
        body.publish,
        str(admin.get("sub") or ""),
    )
    return queued


@router.get("/import")
async def import_progress(project: Project = Depends(get_project)) -> dict[str, Any]:
    return await importer.get_status(project.id) or {"running": False, "total": 0}


# --- articles ------------------------------------------------------------------------------


class ArticleCreate(BaseModel):
    title: str = Field(default="", max_length=200)
    collection_id: int | None = None
    section_id: int | None = None


@router.post("/articles", status_code=status.HTTP_201_CREATED)
async def create_article(
    body: ArticleCreate,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    await _collection(db, project, body.collection_id)
    await _section(db, project, body.section_id, body.collection_id)
    at = hc.now_ms()
    title = body.title.strip()
    a = HelpArticle(
        project_id=project.id,
        collection_id=body.collection_id,
        section_id=body.section_id,
        slug=await hc.unique_slug(db, HelpArticle, project.id, hc.slugify(title)),
        title=title,
        author=str(admin.get("sub") or ""),
        position=hc.now_ms() // 1000,  # new articles go last
        created_at_ms=at,
        updated_at_ms=at,
    )
    db.add(a)
    await db.commit()
    return _article_out(project, a, full=True)


class FromChatIn(BaseModel):
    subscriber_id: str = Field(min_length=1, max_length=128)


class FromAnswerIn(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    answer: str = Field(min_length=1, max_length=4000)


@router.post("/articles/from-answer", status_code=status.HTTP_201_CREATED)
async def article_from_answer(
    body: FromAnswerIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    """Drafts a general help article from a customer question and an answer (e.g. one the
    "Suggest answer" AI drafted from the knowledge). Customer specifics are left out."""
    if not get_settings().GEMINI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="AI isn't set up on this server"
        )
    if not await _ai_rate_ok(project.id):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many AI requests. Try again in a minute.",
        )
    transcript = help_ai.chat_transcript([("lead", body.question), ("bot", body.answer)])
    draft = await help_ai.draft_from_chat(transcript)
    if not isinstance(draft, help_ai.ChatDraft):
        raise _ai_busy()
    return await _save_draft(db, project, admin, draft)


async def _save_draft(
    db: AsyncSession, project: Project, admin: dict[str, Any], draft: help_ai.ChatDraft
) -> dict[str, Any]:
    at = hc.now_ms()
    a = HelpArticle(
        project_id=project.id,
        slug=await hc.unique_slug(db, HelpArticle, project.id, hc.slugify(draft.title)),
        title=draft.title,
        description=draft.description,
        body_html=draft.body_html,
        author=str(admin.get("sub") or ""),
        position=at // 1000,
        created_at_ms=at,
        updated_at_ms=at,
    )
    db.add(a)
    await db.commit()
    return _article_out(project, a, full=True)


@router.post("/articles/from-chat", status_code=status.HTTP_201_CREATED)
async def article_from_chat(
    body: FromChatIn,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    """Drafts a help article from an Inbox chat with AI. Saved as a draft to review; the
    customer's personal details are left out."""
    rows = (
        await db.execute(
            select(Message.role, Message.text)
            .where(Message.project_id == project.id, Message.subscriber_id == body.subscriber_id)
            .order_by(Message.created_at_ms.desc(), Message.id.desc())
            .limit(help_ai.MAX_CHAT_MESSAGES)
        )
    ).all()
    messages = [(r.role, r.text or "") for r in reversed(rows)]
    asked = any(role == "lead" and text.strip() for role, text in messages)
    answered = any(role != "lead" and text.strip() for role, text in messages)
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found")
    if not (asked and answered):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This chat needs a customer question and a reply before it can become "
            "an article.",
        )
    if not get_settings().GEMINI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="AI isn't set up on this server"
        )
    if not await _ai_rate_ok(project.id):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many AI requests. Try again in a minute.",
        )
    draft = await help_ai.draft_from_chat(help_ai.chat_transcript(messages))
    if draft == "no_answer":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The AI couldn't find an answer in this chat to turn into an article.",
        )
    if not isinstance(draft, help_ai.ChatDraft):
        raise _ai_busy()
    return await _save_draft(db, project, admin, draft)


@router.get("/articles/{article_id}")
async def get_article(
    article_id: int, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return _article_out(project, await _article(db, project, article_id), full=True)


class ArticleUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=300)
    body_html: str | None = Field(default=None, max_length=hc.MAX_BODY_CHARS)
    collection_id: int | None = None
    section_id: int | None = None
    move: bool = False  # True: apply collection_id and section_id (None = "No collection")
    slug: str | None = Field(default=None, max_length=160)
    internal: bool | None = None  # team-only: takes effect at once, no Publish needed
    # Who can read it: everyone | signed_in (verified customers) | team. Also immediate.
    audience: str | None = Field(default=None, pattern="^(everyone|signed_in|team)$")


@router.patch("/articles/{article_id}")
async def update_article(
    article_id: int,
    body: ArticleUpdate,
    request: Request,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Autosave of the working copy. The live page doesn't change until Publish.

    The internal switch is the exception: hiding an article from customers is immediate.
    """
    a = await _article(db, project, article_id)
    before = hc.audience(a)
    if body.internal is not None:
        a.internal = body.internal
        if body.internal:
            a.signed_in_only = False
    if body.audience is not None:
        a.internal = body.audience == "team"
        a.signed_in_only = body.audience == "signed_in"
    visibility_changed = hc.audience(a) != before
    if body.title is not None:
        a.title = body.title.strip()
        if not hc.is_published(a) and body.slug is None:
            a.slug = await hc.unique_slug(db, HelpArticle, project.id, hc.slugify(a.title), a.id)
    if body.description is not None:
        a.description = body.description.strip()
    if body.body_html is not None:
        a.body_html = hc.clean_html(body.body_html)
    if body.slug is not None:
        a.slug = await hc.unique_slug(db, HelpArticle, project.id, hc.slugify(body.slug), a.id)
    if body.move:
        await _collection(db, project, body.collection_id)
        await _section(db, project, body.section_id, body.collection_id)
        a.collection_id = body.collection_id
        a.section_id = body.section_id
    a.updated_at_ms = hc.now_ms()
    if visibility_changed and a.knowledge_doc_id is not None:
        await hc.set_doc_internal(db, project, a)
    await db.commit()
    if visibility_changed and hc.is_published(a):
        await _queue_bot_sync(request, a.id)  # fixes the source link the bot shows
    return _article_out(project, a, full=True)


@router.post("/articles/{article_id}/publish")
async def publish_article(
    article_id: int,
    request: Request,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    a = await _article(db, project, article_id)
    if not a.title.strip():
        raise HTTPException(status_code=400, detail="Give the article a title first.")
    if not hc.html_to_text(a.body_html):
        raise HTTPException(status_code=400, detail="The article is empty.")
    await hc.publish(db, project, a, str(admin.get("sub") or ""))
    await db.commit()
    await _queue_bot_sync(request, a.id)
    return _article_out(project, a, full=True)


@router.post("/articles/{article_id}/unpublish")
async def unpublish_article(
    article_id: int, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    a = await _article(db, project, article_id)
    a.published_title = a.published_description = a.published_body_html = None
    a.published_at_ms = None
    await hc.drop_from_bot(db, project, a)
    await db.commit()
    return _article_out(project, a, full=True)


@router.post("/articles/{article_id}/discard")
async def discard_changes(
    article_id: int, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Throw away unpublished edits and go back to the live version."""
    a = await _article(db, project, article_id)
    if hc.is_published(a):
        a.title = a.published_title or ""
        a.description = a.published_description or ""
        a.body_html = a.published_body_html or ""
        await db.commit()
    return _article_out(project, a, full=True)


@router.delete(
    "/articles/{article_id}", status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(audited("Deleted a help article"))],
)
async def delete_article(
    article_id: int, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> None:
    a = await _article(db, project, article_id)
    await hc.drop_from_bot(db, project, a)
    await db.delete(a)
    await db.commit()


# --- many articles at once -----------------------------------------------------------------

MAX_BULK = 500


class BulkIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=MAX_BULK)
    action: str = Field(pattern="^(publish|unpublish|move|audience|delete)$")
    collection_id: int | None = None  # for move (None = "No collection")
    audience: str | None = Field(default=None, pattern="^(everyone|signed_in|team)$")


@router.post("/articles/bulk")
async def bulk_articles(
    body: BulkIn,
    request: Request,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
    admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, Any]:
    """Publish, unpublish, move, change who can see, or delete many articles in one go.
    Articles that can't be published (no title or no text) are skipped, with the reason."""
    if body.action == "move":
        await _collection(db, project, body.collection_id)
    if body.action == "audience" and body.audience is None:
        raise HTTPException(status_code=400, detail="Choose who can see them.")
    rows = (
        await db.scalars(
            select(HelpArticle).where(
                HelpArticle.project_id == project.id, HelpArticle.id.in_(set(body.ids))
            )
        )
    ).all()
    author = str(admin.get("sub") or "")
    done = 0
    skipped: list[dict[str, Any]] = []
    to_sync: list[int] = []
    for a in rows:
        name = a.title or "Untitled article"
        if body.action == "publish":
            if not a.title.strip():
                skipped.append({"id": a.id, "title": name, "reason": "It has no title"})
                continue
            if not hc.html_to_text(a.body_html):
                skipped.append({"id": a.id, "title": name, "reason": "It is empty"})
                continue
            if hc.is_published(a) and not hc.has_unpublished_changes(a):
                done += 1  # already live as it is
                continue
            await hc.publish(db, project, a, author)
            to_sync.append(a.id)
        elif body.action == "unpublish":
            if hc.is_published(a):
                a.published_title = a.published_description = a.published_body_html = None
                a.published_at_ms = None
                await hc.drop_from_bot(db, project, a)
        elif body.action == "move":
            if a.collection_id != body.collection_id:
                a.collection_id = body.collection_id
                a.section_id = None  # sections belong to the old collection
                a.updated_at_ms = hc.now_ms()
        elif body.action == "audience":
            before = hc.audience(a)
            a.internal = body.audience == "team"
            a.signed_in_only = body.audience == "signed_in"
            if hc.audience(a) != before and a.knowledge_doc_id is not None:
                await hc.set_doc_internal(db, project, a)
                if hc.is_published(a):
                    to_sync.append(a.id)
        else:  # delete
            await hc.drop_from_bot(db, project, a)
            await db.delete(a)
        done += 1
    await db.commit()
    for aid in to_sync:
        await _queue_bot_sync(request, aid)
    return {"done": done, "skipped": skipped}


@router.get("/articles/{article_id}/feedback")
async def article_feedback_list(
    article_id: int, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Why readers said this article wasn't helpful, newest first."""
    await _article(db, project, article_id)
    rows = (
        await db.execute(
            select(HelpFeedback)
            .where(HelpFeedback.project_id == project.id, HelpFeedback.article_id == article_id)
            .order_by(HelpFeedback.created_at_ms.desc(), HelpFeedback.id.desc())
            .limit(100)
        )
    ).scalars().all()
    return {
        "feedback": [
            {
                "id": f.id,
                "reason": f.reason,
                "comment": f.comment,
                "source": f.source,
                "created_at_ms": f.created_at_ms,
            }
            for f in rows
        ]
    }


@router.delete("/feedback/{feedback_id}")
async def dismiss_feedback(
    feedback_id: int, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> dict[str, bool]:
    """Remove a reason once it's been dealt with."""
    f = await db.scalar(
        select(HelpFeedback).where(
            HelpFeedback.id == feedback_id, HelpFeedback.project_id == project.id
        )
    )
    if f is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    await db.delete(f)
    await db.commit()
    return {"ok": True}


@router.get("/articles/{article_id}/versions")
async def list_versions(
    article_id: int, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)
) -> list[dict[str, Any]]:
    await _article(db, project, article_id)
    rows = (
        await db.scalars(
            select(HelpArticleVersion)
            .where(HelpArticleVersion.article_id == article_id)
            .order_by(HelpArticleVersion.id.desc())
        )
    ).all()
    return [
        {
            "id": v.id,
            "title": v.title,
            "description": v.description,
            "body_html": v.body_html,
            "author": v.author,
            "created_at_ms": v.created_at_ms,
        }
        for v in rows
    ]


@router.post("/articles/{article_id}/versions/{version_id}/restore")
async def restore_version(
    article_id: int,
    version_id: int,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Copies an old version into the editor. It goes live only when published again."""
    a = await _article(db, project, article_id)
    v = await db.scalar(
        select(HelpArticleVersion).where(
            HelpArticleVersion.id == version_id, HelpArticleVersion.article_id == a.id
        )
    )
    if v is None:
        raise HTTPException(status_code=404, detail="Version not found")
    a.title, a.description, a.body_html = v.title, v.description, v.body_html
    a.updated_at_ms = hc.now_ms()
    await db.commit()
    return _article_out(project, a, full=True)


# --- stats ---------------------------------------------------------------------------------


@router.get("/stats")
async def help_stats(
    days: int = 30,
    project: Project = Depends(get_project),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """What people search for (and don't find), and how articles are doing."""
    days = max(1, min(days, 365))
    since = hc.now_ms() - days * 86_400_000
    rows = (
        await db.execute(
            select(HelpSearch.query_key, HelpSearch.query, HelpSearch.results)
            .where(HelpSearch.project_id == project.id, HelpSearch.created_at_ms >= since)
            .order_by(HelpSearch.id.desc())
            .limit(20_000)
        )
    ).all()
    groups: dict[str, dict[str, Any]] = {}
    for key, query, results in rows:
        g = groups.setdefault(key, {"query": query, "count": 0, "results": results})
        g["count"] += 1
    ranked = sorted(groups.values(), key=lambda g: -g["count"])
    articles = (
        await db.scalars(
            select(HelpArticle).where(
                HelpArticle.project_id == project.id,
                HelpArticle.published_body_html.is_not(None),
                HelpArticle.internal.is_(False),  # stats are about the public help site
            )
        )
    ).all()

    # Daily views: the last 12 weeks for the chart, and each article's views in this period.
    today = hc.epoch_day(hc.now_ms())
    first_day = today - 7 * 12 + 1
    day_rows = (
        await db.execute(
            select(HelpArticleView.article_id, HelpArticleView.day, HelpArticleView.views).where(
                HelpArticleView.project_id == project.id,
                HelpArticleView.day >= min(first_day, today - days + 1),
            )
        )
    ).all()
    weekly = [0] * 12
    period_views: dict[int, int] = {}
    for article_id, day, n in day_rows:
        if day >= first_day:
            weekly[(day - first_day) // 7] += n
        if day > today - days:
            period_views[article_id] = period_views.get(article_id, 0) + n

    def card(a: HelpArticle) -> dict[str, Any]:
        rated = a.helpful + a.not_helpful
        return {
            "id": a.id,
            "title": a.published_title,
            "views": a.views,
            "period_views": period_views.get(a.id, 0),
            "helpful": a.helpful,
            "not_helpful": a.not_helpful,
            "helpful_pct": round(100 * a.helpful / rated) if rated else None,
        }

    rated = [a for a in articles if a.helpful + a.not_helpful >= 3]
    return {
        "days": days,
        "searches": len(rows),
        "no_result_searches": sum(1 for r in rows if r[2] == 0),
        "views": sum(a.views for a in articles),
        "period_views": sum(period_views.values()),
        # Oldest first, one bar per 7 days (UTC days), the last bar ending today.
        "weekly_views": [
            {"week_start_ms": (first_day + 7 * i) * 86_400_000, "views": weekly[i]}
            for i in range(12)
        ],
        "helpful": sum(a.helpful for a in articles),
        "not_helpful": sum(a.not_helpful for a in articles),
        "top_searches": ranked[:15],
        "missing": [g for g in ranked if g["results"] == 0][:15],
        "top_articles": [
            card(a)
            for a in sorted(articles, key=lambda a: (-period_views.get(a.id, 0), -a.views))[:8]
        ],
        "needs_work": [
            card(a)
            for a in sorted(rated, key=lambda a: a.helpful / (a.helpful + a.not_helpful))[:8]
            if a.not_helpful > 0
        ],
    }
