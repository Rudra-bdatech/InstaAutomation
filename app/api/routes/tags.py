"""Rename, merge and delete tags everywhere at once. Admins only, like the Contacts page."""

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, literal, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin, get_project
from app.core.database import get_db
from app.models.flow import Flow
from app.models.inbox_view import InboxView
from app.models.lead import LeadTag
from app.models.project import Project
from app.models.saved_reply import SavedReply
from app.services.audit import audited

router = APIRouter(prefix="/api/tags", tags=["tags"])

Swap = Callable[[str], str]


def _swap_graph(graph: dict[str, Any] | None, swap: Swap, check: Swap) -> dict[str, Any]:
    """An automation with other tag names in its Tag and Check steps."""
    nodes = []
    for node in (graph or {}).get("nodes") or []:
        data = node.get("data") or {}
        if node.get("type") == "action" and data.get("action") in ("add_tag", "remove_tag"):
            node = {**node, "data": {**data, "value": swap(str(data.get("value") or ""))}}
        elif node.get("type") == "condition" and (data.get("check") or "tag") == "tag":
            node = {**node, "data": {**data, "tag": check(str(data.get("tag") or ""))}}
        nodes.append(node)
    return {**(graph or {}), "nodes": nodes} if nodes else (graph or {})


def _swap_list(tags: list[str], swap: Swap) -> list[str]:
    return list(dict.fromkeys(swap(t) for t in tags))


def _graph_tags(graph: dict[str, Any] | None) -> set[str]:
    seen: set[str] = set()

    def note(tag: str) -> str:
        seen.add(tag.strip())
        return tag

    _swap_graph(graph, note, note)
    return seen


async def _in_project(db: AsyncSession, project_id: int, model: Any) -> list[Any]:
    rows = await db.scalars(select(model).where(model.project_id == project_id).order_by(model.id))
    return list(rows.all())


@router.get("")
async def list_tags(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
    user: dict[str, Any] = Depends(get_current_admin),
) -> list[dict[str, Any]]:
    """Every tag people have, most used first, and what else uses it."""
    counted = await db.execute(
        select(LeadTag.tag, func.count())
        .where(LeadTag.project_id == project.id)
        .group_by(LeadTag.tag)
    )
    counts = {tag: n for tag, n in counted.all()}
    lower: dict[str, list[str]] = {}
    for tag in counts:
        lower.setdefault(tag.lower(), []).append(tag)
    used: dict[str, list[dict[str, str]]] = {tag: [] for tag in counts}

    def note(tags: set[str], kind: str, name: str) -> None:
        found: set[str] = set()
        for tag in tags:
            # An automation's Check step doesn't mind capitals.
            found.update([tag] if tag in used else lower.get(tag.lower(), []))
        for tag in found:
            used[tag].append({"kind": kind, "name": name})

    for flow in await _in_project(db, project.id, Flow):
        note(_graph_tags(flow.draft_graph) | _graph_tags(flow.published_graph), "flow", flow.name)
    for rule in (project.widget_settings or {}).get("chatbot_rules") or []:
        note({str(rule.get("add_tag") or "").strip()}, "rule", str(rule.get("name") or "Rule"))
    for reply in await _in_project(db, project.id, SavedReply):
        note(set(reply.add_tags or []), "reply", reply.title)
    for view in await _in_project(db, project.id, InboxView):
        # A teammate's own view: that it is there matters, its name is theirs.
        theirs = not view.shared and view.owner != user.get("username")
        note(set((view.filters or {}).get("tags") or []), "view", "" if theirs else view.name)

    order = sorted(counts, key=lambda t: (-counts[t], t.lower(), t))
    return [{"tag": tag, "count": counts[tag], "used": used[tag]} for tag in order]


class RenameTags(BaseModel):
    tags: list[str] = Field(min_length=1, max_length=100)
    to: str = Field(min_length=1, max_length=48)


@router.post("/rename")
async def rename_tags(
    body: RenameTags,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, int]:
    """Give these tags one name: a rename, or a merge when that name is already there. Whatever
    uses them (automations, chatbot rules, macros, Inbox views) goes along."""
    to = body.to.strip()
    if not to:
        raise HTTPException(status_code=400, detail="Type a name first.")
    old = set(body.tags) - {to}
    if not old:
        return {"contacts": 0}
    pid = project.id
    known = set(
        (await db.scalars(select(LeadTag.tag).where(LeadTag.project_id == pid).distinct())).all()
    )
    old_lower = {t.lower() for t in old}
    mine = (LeadTag.project_id == pid, LeadTag.tag.in_(old))
    contacts = await db.scalar(
        select(func.count(func.distinct(LeadTag.subscriber_id))).where(*mine)
    )
    moved = (
        select(literal(pid), LeadTag.subscriber_id, literal(to), func.min(LeadTag.created_at))
        .where(*mine)
        .group_by(LeadTag.subscriber_id)
    )
    await db.execute(
        pg_insert(LeadTag)
        .from_select(["project_id", "subscriber_id", "tag", "created_at"], moved)
        .on_conflict_do_nothing()
    )
    await db.execute(delete(LeadTag).where(*mine))

    def swap(tag: str) -> str:
        return to if tag.strip() in old else tag

    def check(tag: str) -> str:
        """Capitals don't matter to a Check step, unless the tag it names is one of its own."""
        name = tag.strip()
        return to if name in old or (name not in known and name.lower() in old_lower) else tag

    for flow in await _in_project(db, pid, Flow):
        for field in ("draft_graph", "published_graph"):
            graph = getattr(flow, field)
            changed = _swap_graph(graph, swap, check)
            if changed != (graph or {}):
                setattr(flow, field, changed)
    await db.refresh(project, with_for_update=True)
    settings = project.widget_settings or {}
    rules = settings.get("chatbot_rules") or []
    changed_rules = [
        {**r, "add_tag": swap(str(r["add_tag"]))} if r.get("add_tag") else r for r in rules
    ]
    if changed_rules != rules:
        project.widget_settings = {**settings, "chatbot_rules": changed_rules}
    for reply in await _in_project(db, pid, SavedReply):
        if old & set(reply.add_tags or []):
            reply.add_tags = _swap_list(reply.add_tags, swap)
    for view in await _in_project(db, pid, InboxView):
        tags = (view.filters or {}).get("tags") or []
        if old & set(tags):
            view.filters = {**view.filters, "tags": _swap_list(tags, swap)}
    await db.commit()
    return {"contacts": contacts or 0}


class DeleteTags(BaseModel):
    tags: list[str] = Field(min_length=1, max_length=100)


@router.post(
    "/delete",
    dependencies=[Depends(audited("Deleted tags"))],
)
async def delete_tags(
    body: DeleteTags,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, int]:
    """Take these tags off everyone. What uses them is left as it is: the page says so first."""
    gone = await db.execute(
        delete(LeadTag).where(LeadTag.project_id == project.id, LeadTag.tag.in_(body.tags))
    )
    await db.commit()
    return {"contacts": getattr(gone, "rowcount", 0)}
