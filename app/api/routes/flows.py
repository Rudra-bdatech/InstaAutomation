"""CRUD & Publish endpoints for visual automation flows."""

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_project
from app.core.database import get_db
from app.models.flow import Flow, FlowSend, FlowStart
from app.models.inbox_team import InboxTeam
from app.models.knowledge import KnowledgeItem
from app.models.lead import LeadTag
from app.models.project import Project
from app.models.team import TeamUser
from app.services import custom_fields
from app.services.audit import audited
from app.services.flow.chat import CHANNELS, CHAT_TRIGGERS, flow_channels
from app.services.flow.dryrun import DryRun
from app.services.flow.history import runs
from app.services.flow.templates import BY_ID, TEMPLATES, unfilled
from app.services.notifications import project_usernames
from app.services.tickets import CATEGORIES, ticket_settings

router = APIRouter(prefix="/api/flows", tags=["flows"])


class FlowCreate(BaseModel):
    """Create a new automation flow."""

    name: str
    trigger_type: str = "comment"
    keyword: str | None = None
    media_id: str | None = None
    public_replies: list[str] = []
    draft_graph: dict[str, Any] = {}
    channels: list[str] = []  # for chat triggers; needed before publishing
    template: str | None = None  # start as a copy of a ready-made one


class FlowUpdate(BaseModel):
    """Update an existing flow draft or metadata."""

    name: str | None = None
    trigger_type: str | None = None
    keyword: str | None = None
    media_id: str | None = None
    public_replies: list[str] | None = None
    enabled: bool | None = None
    draft_graph: dict[str, Any] | None = None


@router.get("")
async def list_flows(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> list[dict[str, Any]]:
    """List all automation flows with run and send counts."""
    flows = list(
        (
            await db.scalars(
                select(Flow).where(Flow.project_id == project.id).order_by(Flow.id.desc())
            )
        ).all()
    )
    ids = [f.id for f in flows]

    async def counts(table: type[FlowStart] | type[FlowSend]) -> dict[int, int]:
        rows = await db.execute(
            select(table.flow_id, func.count())
            .where(table.flow_id.in_(ids))
            .group_by(table.flow_id)
        )
        return {flow_id: count for flow_id, count in rows.all()}

    runs = await counts(FlowStart) if ids else {}
    sends = await counts(FlowSend) if ids else {}
    result: list[dict[str, Any]] = []
    for f in flows:
        result.append(
            {
                "id": f.id,
                "name": f.name,
                "trigger_type": f.trigger_type,
                "keyword": f.keyword,
                "channels": flow_channels(f),
                "media_id": f.media_id,
                "public_replies": f.public_replies,
                "enabled": f.enabled,
                "status": f.status,
                "runs": runs.get(f.id, 0),
                "sends": sends.get(f.id, 0),
                "updated_at": f.updated_at.isoformat(),
            }
        )
    return result


@router.get("/options")
async def flow_options(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """What the editor's dropdowns offer: people, teams, tags, contact fields, categories."""
    usernames = await project_usernames(db, project.id)
    users = (await db.scalars(select(TeamUser).where(TeamUser.username.in_(usernames)))).all()
    names = {u.username: u.display_name for u in users}
    teams = (
        await db.scalars(
            select(InboxTeam).where(InboxTeam.project_id == project.id).order_by(InboxTeam.name)
        )
    ).all()
    tags = (
        await db.scalars(
            select(LeadTag.tag)
            .where(LeadTag.project_id == project.id)
            .group_by(LeadTag.tag)
            .order_by(func.count().desc(), LeadTag.tag)
            .limit(100)
        )
    ).all()
    return {
        "people": [{"username": u, "name": names.get(u) or "Admin"} for u in usernames],
        "teams": [{"id": t.id, "name": t.name} for t in teams],
        "tags": list(tags),
        "fields": [
            {"id": x["id"], "label": x["label"]}
            for x in custom_fields.definitions(project.custom_fields, "chat")
        ],
        "categories": list(CATEGORIES),
    }


@router.get("/templates")
async def flow_templates(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> list[dict[str, Any]]:
    """Ready-made automations, and what this project must set up before each is useful."""
    has_answers = await db.scalar(
        select(KnowledgeItem.id).where(KnowledgeItem.project_id == project.id).limit(1)
    )
    ready = {
        "hours": bool(ticket_settings(project)["hours_enabled"]),
        "knowledge": has_answers is not None,
    }
    return [
        {
            "id": t.id,
            "name": t.name,
            "about": t.about,
            "icon": t.icon,
            "channels": list(t.channels),
            "needs": [n for n in t.needs if not ready[n]],
        }
        for t in TEMPLATES
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_flow(
    body: FlowCreate,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Create a draft: a copy of a template, or a default Trigger + Message."""
    if body.template is not None:
        template = BY_ID.get(body.template)
        if template is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Template not found"
            )
        body.trigger_type = template.trigger
        body.keyword = template.keyword
        body.public_replies = list(template.public_replies)
        body.draft_graph = template.graph(body.channels)
    first_message: dict[str, Any] = {
        "text": "Hey {{first_name}}! Here is the link you requested:",
        "buttons": [{"id": "btn-1", "title": "Open Link", "url": "https://example.com"}],
    }
    if body.trigger_type in CHAT_TRIGGERS:
        first_message = {"text": "Hi {{first_name}}! How can we help?", "buttons": []}
    default_graph = body.draft_graph or {
        "nodes": [
            {
                "id": "trigger",
                "type": "trigger",
                "position": {"x": 100, "y": 150},
                "data": {
                    "triggerType": body.trigger_type,
                    "keyword": body.keyword or "",
                    "channels": [c for c in CHANNELS if c in body.channels],
                },
            },
            {
                "id": "msg-1",
                "type": "message",
                "position": {"x": 420, "y": 150},
                "data": first_message,
            },
        ],
        "edges": [
            {"id": "e-trigger-msg1", "source": "trigger", "sourceHandle": "next", "target": "msg-1"}
        ],
    }

    flow = Flow(
        project_id=project.id,
        name=body.name,
        trigger_type=body.trigger_type,
        keyword=body.keyword,
        media_id=body.media_id,
        public_replies=body.public_replies,
        status="draft",
        draft_graph=default_graph,
        published_graph={},
    )
    db.add(flow)
    await db.commit()
    await db.refresh(flow)
    return {"id": flow.id, "name": flow.name, "status": flow.status}


@router.get("/{flow_id}")
async def get_flow(
    flow_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Return full flow details including visual node graph."""
    flow = await db.scalar(
        select(Flow).where(Flow.id == flow_id, Flow.project_id == project.id)
    )
    if flow is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Flow not found")
    return {
        "id": flow.id,
        "name": flow.name,
        "trigger_type": flow.trigger_type,
        "keyword": flow.keyword,
        "media_id": flow.media_id,
        "public_replies": flow.public_replies,
        "enabled": flow.enabled,
        "status": flow.status,
        "draft_graph": flow.draft_graph,
        "published_graph": flow.published_graph,
    }


@router.patch("/{flow_id}")
async def update_flow(
    flow_id: int,
    body: FlowUpdate,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, str]:
    """Auto-save draft changes or update trigger settings."""
    flow = await db.scalar(
        select(Flow).where(Flow.id == flow_id, Flow.project_id == project.id)
    )
    if flow is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Flow not found")

    if body.name is not None:
        flow.name = body.name
    if body.trigger_type is not None:
        flow.trigger_type = body.trigger_type
    if body.keyword is not None:
        flow.keyword = body.keyword
    if body.media_id is not None:
        flow.media_id = body.media_id or None
    if body.public_replies is not None:
        flow.public_replies = body.public_replies
    if body.enabled is not None:
        flow.enabled = body.enabled
    if body.draft_graph is not None:
        flow.draft_graph = body.draft_graph

    await db.commit()
    return {"status": "saved"}


@router.post("/{flow_id}/publish")
async def publish_flow(
    flow_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, str]:
    """Copy draft_graph into published_graph and activate the flow."""
    flow = await db.scalar(
        select(Flow).where(Flow.id == flow_id, Flow.project_id == project.id)
    )
    if flow is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Flow not found")

    nodes = (flow.draft_graph or {}).get("nodes", [])
    trigger = next((n for n in nodes if n.get("type") == "trigger"), None) or {}
    if flow.trigger_type in CHAT_TRIGGERS and not (trigger.get("data") or {}).get("channels"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Pick at least one channel first"
        )

    if missing := unfilled(flow.draft_graph or {}):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=f"Replace {missing} with your own text"
        )

    flow.published_graph = flow.draft_graph
    flow.status = "published"
    flow.enabled = True
    await db.commit()
    return {"status": "published"}


class TestInput(BaseModel):
    kind: Literal["text", "skip"] = "text"  # skip: let the Wait or the question's time run out
    text: str = Field(default="", max_length=2000)


class FlowTest(BaseModel):
    """The editor's current cards (saved or not) and everything the tester did so far."""

    graph: dict[str, Any]
    trigger_type: str
    keyword: str | None = None
    channel: str = "web"
    seed: int = 0
    inputs: list[TestInput] = Field(min_length=1, max_length=60)
    # Knowledge answers from earlier in this test, so each is looked up only once.
    known: dict[str, dict[str, Any]] = {}


@router.post("/test")
async def test_flow(
    body: FlowTest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Walk through an automation with a made-up person. Sends, saves and changes nothing."""
    known = dict(body.known)

    async def _answer(question: str, use_ai: bool) -> dict[str, Any]:
        key = f"{int(use_ai)}:{question}"
        if key not in known:
            pool = getattr(request.app.state, "arq", None)
            job = (
                await pool.enqueue_job("test_flow_answer", project.id, question, use_ai)
                if pool is not None
                else None
            )
            try:
                if job is None:
                    raise TimeoutError
                known[key] = await job.result(timeout=30)
            except TimeoutError as exc:
                raise HTTPException(
                    status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                    detail="Knowledge took too long to answer. Try again in a minute.",
                ) from exc
        return known[key]

    run = DryRun(
        db, project, body.graph,
        trigger=body.trigger_type, keyword=body.keyword,
        channel=body.channel if body.trigger_type in CHAT_TRIGGERS else "instagram",
        seed=body.seed, answer=_answer,
    )
    result = await run.play([i.model_dump() for i in body.inputs])
    return {**result, "known": known}


@router.get("/{flow_id}/history")
async def flow_history(
    flow_id: int,
    before: int | None = None,
    problems: bool = False,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Who this automation ran for and what it did, newest first."""
    flow = await db.scalar(
        select(Flow).where(Flow.id == flow_id, Flow.project_id == project.id)
    )
    if flow is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Flow not found")
    return await runs(db, flow, before=before, problems=problems)


@router.delete(
    "/{flow_id}", status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(audited("Deleted an automation"))],
)
async def delete_flow(
    flow_id: int,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> None:
    """Delete an automation flow."""
    flow = await db.scalar(
        select(Flow).where(Flow.id == flow_id, Flow.project_id == project.id)
    )
    if flow is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Flow not found")
    await db.delete(flow)
    await db.commit()
