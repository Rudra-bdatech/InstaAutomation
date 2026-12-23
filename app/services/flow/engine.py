"""Visual Node Graph Flow Execution Engine."""

import random
import secrets
import time
from collections.abc import Awaitable, Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import acquire_dm_rate_slot, publish_inbox_event
from app.models.flow import Flow, FlowRun, FlowSend, FlowStart
from app.models.lead import Lead
from app.models.link import TrackedLink
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services.alerts import record_send_failure
from app.services.flow import steps, talk
from app.services.flow.history import Trail
from app.services.meta.client import (
    MetaAPIError,
    MetaButton,
    MetaQuickReply,
    send_dm,
    send_private_reply,
)

WINDOW_24H_MS = 24 * 60 * 60 * 1000
MAX_HOPS_PER_EXECUTION = 25
RATE_LIMIT_RETRY_SECONDS = 60

ScheduleDelayFn = Callable[[int, int], Awaitable[None]]

# Set by the API at start-up, so automations started there also reach the worker at once.
# Without it (or if a job is lost) the worker's check every 15 seconds picks them up.
_default_schedule: ScheduleDelayFn | None = None


def set_default_schedule(schedule: ScheduleDelayFn | None) -> None:
    global _default_schedule
    _default_schedule = schedule


def render_variables(text: str, lead: Lead) -> str:
    """Substitute dynamic subscriber variables in message templates."""
    return steps.render(text, lead)


async def get_or_create_tracked_url(
    db: AsyncSession, project_id: int, subscriber_id: str, target_url: str
) -> str:
    """Create or reuse a tracked short link `/l/{code}` for a subscriber and URL."""
    existing = await db.scalar(
        select(TrackedLink).where(
            TrackedLink.project_id == project_id,
            TrackedLink.subscriber_id == subscriber_id,
            TrackedLink.target_url == target_url,
        )
    )
    settings = get_settings()
    base = settings.BASE_URL.rstrip("/")
    if existing is not None:
        return f"{base}/l/{existing.code}"

    code = secrets.token_urlsafe(6)
    db.add(
        TrackedLink(
            code=code,
            project_id=project_id,
            subscriber_id=subscriber_id,
            target_url=target_url,
            created_at_ms=int(time.time() * 1000),
        )
    )
    await db.flush()
    return f"{base}/l/{code}"


def is_within_24h_window(lead: Lead, now_ms: int | None = None) -> bool:
    """Check if Meta's 24-hour automation messaging window is currently open."""
    if not lead.last_inbound_at:
        return False
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    return (now - lead.last_inbound_at) < WINDOW_24H_MS


def _find_next_node_id(
    edges: list[dict[str, Any]],
    source_id: str,
    source_handle: str = "next",
) -> str | None:
    """Locate the target node ID connected to a source node's output port."""
    for edge in edges:
        if edge.get("source") == source_id:
            handle = edge.get("sourceHandle") or "next"
            if handle == source_handle:
                target = edge.get("target")
                return str(target) if target else None
    return None


def find_choice_target(flow: Flow, node_id: str, port: str) -> str | None:
    """Where a tapped button or quick reply leads. Automations made before each choice had its
    own dot are joined by the card's single "next" one."""
    edges = (flow.published_graph or {}).get("edges", [])
    return _find_next_node_id(edges, node_id, port) or _find_next_node_id(edges, node_id, "next")


async def start_flow_for_lead(
    db: AsyncSession,
    flow: Flow,
    lead: Lead,
    token: str,
    ig_user_id: str,
    *,
    comment_id: str | None = None,
    schedule_delay: ScheduleDelayFn | None = None,
) -> bool:
    """Enter a lead into a flow and execute from trigger. False if it didn't start."""
    answered = await begin_flow(
        db,
        flow,
        lead,
        token,
        ig_user_id,
        comment_id=comment_id,
        schedule_delay=schedule_delay,
    )
    return answered is not None


def trigger_data(flow: Flow) -> dict[str, Any]:
    """The trigger card's settings (channels, whether people can go through again)."""
    graph = flow.published_graph or flow.draft_graph or {}
    node = next((n for n in graph.get("nodes", []) if n.get("type") == "trigger"), None)
    return (node or {}).get("data") or {}


async def begin_flow(
    db: AsyncSession,
    flow: Flow,
    lead: Lead,
    token: str | None,
    ig_user_id: str | None,
    *,
    comment_id: str | None = None,
    schedule_delay: ScheduleDelayFn | None = None,
    started_at_ms: int | None = None,
) -> bool | None:
    """Start a flow for this person. None: it didn't start (they already went through it).
    Otherwise whether it answered them, so the bot knows to stay quiet."""
    existing = await db.scalar(
        select(FlowStart).where(
            FlowStart.flow_id == flow.id,
            FlowStart.subscriber_id == lead.subscriber_id,
        )
    )
    now_ms = started_at_ms if started_at_ms is not None else int(time.time() * 1000)
    if existing is not None:
        # Once per person, unless the trigger lets people go through again. Even then not while
        # a "Wait" is still running, or they would get its follow-ups twice.
        if not trigger_data(flow).get("repeat"):
            return None
        waiting = await db.scalar(
            select(FlowRun.id).where(
                FlowRun.flow_id == flow.id,
                FlowRun.subscriber_id == lead.subscriber_id,
                FlowRun.status == "scheduled",
            )
        )
        if waiting is not None:
            return None
        existing.created_at_ms = now_ms
    else:
        db.add(
            FlowStart(
                flow_id=flow.id,
                subscriber_id=lead.subscriber_id,
                status="sending",
                created_at_ms=now_ms,
            )
        )
    await db.flush()

    graph = flow.published_graph or flow.draft_graph or {}
    nodes: list[dict[str, Any]] = graph.get("nodes", [])
    edges: list[dict[str, Any]] = graph.get("edges", [])

    trigger_node = next((n for n in nodes if n.get("type") == "trigger"), None)
    if not trigger_node:
        return None

    first_node_id = _find_next_node_id(edges, str(trigger_node["id"]), "next")
    if not first_node_id:
        return None

    Trail(db, flow.id, lead.subscriber_id, now_ms).add(
        trigger_node, "Started from a comment" if comment_id else "Started"
    )
    return await execute_from_node(
        db=db,
        flow=flow,
        lead=lead,
        start_node_id=first_node_id,
        token=token,
        ig_user_id=ig_user_id,
        comment_id=comment_id,
        schedule_delay=schedule_delay,
    )


async def _send_chat_message(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    flow: Flow,
    node_id: str,
    data: dict[str, Any],
    now_ms: int,
) -> tuple[bool, bool]:
    """Send a message step outside Instagram. Returns (sent, now waiting for a choice)."""
    from app.services.bot.respond import deliver_bot_message

    text = steps.render(
        str(data.get("text") or ""), lead, await steps.variables(db, project, lead, flow)
    ).strip()
    links: list[dict[str, str]] = []
    options: list[dict[str, str]] = []
    for b in (data.get("buttons") or [])[:3]:
        title = str(b.get("title") or "Open").strip()[:80]
        if b.get("url"):
            url = await get_or_create_tracked_url(
                db, lead.project_id, lead.subscriber_id, str(b["url"])
            )
            links.append({"title": title, "url": url})
        elif b.get("id"):
            options.append({"id": str(b["id"]), "title": title})
    for qr in (data.get("quickReplies") or [])[:13]:
        title = str(qr.get("title") or "").strip()[:80]
        if title:
            options.append({"id": str(qr.get("id") or "qr"), "title": title})
    media = str(data.get("mediaUrl") or "")

    sources: list[dict[str, Any]] = []
    if lead.channel == "web":
        # The website chat shows real buttons.
        if media:
            kind = str(data.get("mediaType") or "image")
            sources.append({"type": kind if kind in ("image", "video") else "file", "url": media})
        if links or options:
            text = text or ("" if media else "Please choose:")
            sources.append(
                {
                    "type": "actions",
                    "kind": "choices",
                    "options": [o["title"] for o in options],
                    "links": links,
                }
            )
    else:
        # WhatsApp, Telegram and email get the same choices as text.
        parts = [text, media, *(f"{link['title']}: {link['url']}" for link in links)]
        text = "\n\n".join(p for p in parts if p)
        if options:
            text, _ = talk.with_choices(text, options, lead.channel)
    if not text and not sources:
        return True, False  # an empty message: nothing to send, carry on

    if options:
        # Remember the question first: the answer can arrive before we are done sending.
        await talk.set_waiting(
            db,
            lead,
            {"flow_id": flow.id, "node_id": node_id, "options": options, "at_ms": now_ms},
        )
    sent = await deliver_bot_message(db, project, lead, text, now_ms, sources=sources)
    if options and not sent:
        await talk.set_waiting(db, lead, None)
    db.add(
        FlowSend(
            flow_id=flow.id,
            node_id=node_id,
            subscriber_id=lead.subscriber_id,
            status="sent" if sent else "failed",
            created_at_ms=now_ms,
        )
    )
    if not sent:
        lead.needs_human = True  # it couldn't be delivered: a person should look
    await db.commit()
    return sent, bool(options)


CLOSED_WINDOW = "Stopped: they haven't written on Instagram in the last 24 hours"
KNOWLEDGE_LOG = {
    "answered": ("Answered from Knowledge", "ok"),
    "suggested": ("Not sure: offered close questions", "wait"),
    "missing": ("Not found in Knowledge", "ok"),
    "failed": ("The answer couldn't be delivered", "error"),
}


def _quiet_reason(lead: Lead) -> str:
    if lead.status != "active":
        return "Stopped: this chat is blocked or paused"
    return "Stopped: a teammate is chatting with them"


def _log_sent(trail: Trail, node: dict[str, Any], asking: bool, waiting: bool) -> None:
    if asking:
        trail.add(node, "Asked: waiting for the answer", "wait")
    elif waiting:
        trail.add(node, "Sent: waiting for a choice", "wait")
    else:
        trail.add(node, "Sent")


async def execute_from_node(
    db: AsyncSession,
    flow: Flow,
    lead: Lead,
    start_node_id: str,
    token: str | None,
    ig_user_id: str | None,
    *,
    comment_id: str | None = None,
    schedule_delay: ScheduleDelayFn | None = None,
    in_worker: bool = False,
) -> bool:
    """Traverse and execute nodes sequentially until a delay, terminal node, or button wait.

    `in_worker`: this runs as the worker's own job, where the knowledge model is available.
    Returns True if the person got an answer: a message, or being handed to a teammate."""
    project = await db.get(Project, lead.project_id)
    if project is None:
        return False
    schedule_delay = schedule_delay or _default_schedule
    answered = False
    handed_over = False
    graph = flow.published_graph or flow.draft_graph or {}
    nodes_map: dict[str, dict[str, Any]] = {str(n["id"]): n for n in graph.get("nodes", [])}
    edges: list[dict[str, Any]] = graph.get("edges", [])

    trail = await Trail.open(db, flow, lead)
    current_id: str | None = start_node_id
    hops = 0
    used_comment_id = comment_id

    while current_id and hops < MAX_HOPS_PER_EXECUTION:
        hops += 1
        node = nodes_map.get(current_id)
        if not node:
            break

        node_type = node.get("type", "")
        data: dict[str, Any] = node.get("data") or {}
        now_ms = int(time.time() * 1000)

        asking = node_type == "ask"
        if asking:
            question = talk.ask_text(project, data)
            if not question:  # not filled in: nothing to ask
                trail.add(node, "Skipped: the question is empty")
                current_id = _find_next_node_id(edges, current_id, "next")
                continue
            data = {**data, "text": question}

        if node_type in ("message", "ask") and lead.channel != "instagram":
            # Never talk over a teammate, or to someone who was blocked or paused.
            if lead.status != "active" or (
                not handed_over and steps.teammate_is_chatting(lead, now_ms)
            ):
                trail.add(node, _quiet_reason(lead), "stop")
                break
            if lead.channel == "whatsapp":
                from app.services import whatsapp as wa

                blocked = await wa.followup_block(db, project, lead, now_ms)
                if blocked:
                    trail.add(node, f"Stopped: {blocked}", "stop")
                    break
            if lead.channel == "email":
                from app.services.email_inbox import bot_reply_allowed

                if not await bot_reply_allowed(project.id, lead.email or lead.subscriber_id):
                    trail.add(node, "Stopped: too many automatic emails to this person", "stop")
                    await talk.needs_person(db, lead)  # they still expect an answer
                    break
            sent, waiting = await _send_chat_message(
                db, project, lead, flow, current_id, data, now_ms
            )
            if not sent:
                trail.add(node, "The message couldn't be delivered", "error")
                break
            answered = True
            _log_sent(trail, node, asking, waiting)
            if asking:
                await talk.start_waiting(
                    db, lead, flow, current_id, data,
                    _find_next_node_id(edges, current_id, "no"), schedule_delay,
                )
            if waiting or asking:
                break
            current_id = _find_next_node_id(edges, current_id, "next")

        elif node_type in ("message", "ask"):
            if not token or not ig_user_id:
                trail.add(node, "Stopped: Instagram isn't connected", "stop")
                break
            # Enforce 24h window unless replying to a comment (7-day comment private reply rule)
            if used_comment_id is None and not is_within_24h_window(lead, now_ms):
                trail.add(node, CLOSED_WINDOW, "stop")
                break

            # Hourly cap on automated sends. A comment's private reply already took its slot
            # in handle_comment; every other message (DM, story, welcome, follow-ups) takes one
            # here. When the hour is full, retry this same node shortly instead of dropping it.
            if used_comment_id is None and not await acquire_dm_rate_slot(
                lead.project_id, get_settings().HOURLY_DM_LIMIT
            ):
                if schedule_delay is None:
                    trail.add(node, "Stopped: the hourly Instagram limit is reached", "stop")
                else:
                    trail.add(
                        node, "Hourly Instagram limit reached: trying again in a minute", "wait"
                    )
                    run = FlowRun(
                        flow_id=flow.id,
                        subscriber_id=lead.subscriber_id,
                        next_node_id=current_id,
                        after_msg_id=0,
                        run_at_ms=now_ms + RATE_LIMIT_RETRY_SECONDS * 1000,
                        status="scheduled",
                        created_at_ms=now_ms,
                    )
                    db.add(run)
                    await db.commit()
                    await schedule_delay(run.id, RATE_LIMIT_RETRY_SECONDS)
                break

            raw_text = str(data.get("text") or "")
            text = steps.render(raw_text, lead, await steps.variables(db, project, lead, flow))

            raw_buttons: list[dict[str, Any]] = data.get("buttons") or []
            meta_buttons: list[MetaButton] = []
            for b in raw_buttons[:3]:
                title = str(b.get("title") or "Open")
                if b.get("url"):
                    tracked = await get_or_create_tracked_url(
                        db, lead.project_id, lead.subscriber_id, str(b["url"])
                    )
                    meta_buttons.append(MetaButton(title=title, url=tracked))
                elif b.get("id"):
                    meta_buttons.append(
                        MetaButton(
                            title=title,
                            payload=f"FLOW:{flow.id}:{current_id}:{b['id']}",
                        )
                    )

            raw_qrs: list[dict[str, Any]] = data.get("quickReplies") or []
            meta_qrs = [
                MetaQuickReply(
                    title=str(qr.get("title") or "Next"),
                    payload=f"FLOW:{flow.id}:{current_id}:{qr.get('id', 'qr')}",
                )
                for qr in raw_qrs[:13]
            ]

            attachment_url = str(data["mediaUrl"]) if data.get("mediaUrl") else None
            attachment_type = str(data.get("mediaType") or "image")

            mid: str | None = None
            if used_comment_id is not None:
                mid = await send_private_reply(
                    token,
                    ig_user_id,
                    used_comment_id,
                    text,
                    buttons=meta_buttons or None,
                )
                used_comment_id = None  # Private reply can only be used once per comment
            else:
                try:
                    mid = await send_dm(
                        token,
                        ig_user_id,
                        lead.subscriber_id,
                        text,
                        buttons=meta_buttons or None,
                        quick_replies=meta_qrs or None,
                        attachment_url=attachment_url,
                        attachment_type=attachment_type,
                    )
                except MetaAPIError as exc:
                    trail.add(node, f"Instagram refused the message: {exc}", "error")
                    db.add(
                        FlowSend(
                            flow_id=flow.id,
                            node_id=current_id,
                            subscriber_id=lead.subscriber_id,
                            status="failed",
                            error=str(exc),
                            created_at_ms=now_ms,
                        )
                    )
                    db.add(
                        ErrorLog(
                            project_id=lead.project_id,
                            kind="flow_dm",
                            ref=f"{flow.id}:{current_id}",
                            detail=str(exc),
                            created_at_ms=now_ms,
                        )
                    )
                    await db.commit()
                    await record_send_failure(str(exc))
                    break

            _log_sent(trail, node, asking, bool(meta_qrs or any(b.payload for b in meta_buttons)))
            db.add(
                FlowSend(
                    flow_id=flow.id,
                    node_id=current_id,
                    subscriber_id=lead.subscriber_id,
                    status="sent",
                    mid=mid,
                    created_at_ms=now_ms,
                )
            )
            db.add(
                Message(
                    project_id=lead.project_id,
                    subscriber_id=lead.subscriber_id,
                    role="bot",
                    text=text,
                    mid=mid,
                    attachments=(
                        [{"type": attachment_type, "url": attachment_url}]
                        if attachment_url
                        else []
                    ),
                    created_at_ms=now_ms,
                )
            )
            await db.commit()
            answered = True
            await publish_inbox_event(
                lead.project_id,
                lead.subscriber_id,
                "message.created",
                {"role": "bot", "text": text, "mid": mid, "created_at_ms": now_ms},
            )

            if asking:
                await talk.start_waiting(
                    db, lead, flow, current_id, data,
                    _find_next_node_id(edges, current_id, "no"), schedule_delay,
                )
                break

            # If message has interactive postback buttons or quick replies, wait for tap
            if meta_qrs or any(b.payload for b in meta_buttons):
                break

            current_id = _find_next_node_id(edges, current_id, "next")

        elif node_type == "answer":
            if used_comment_id is not None:
                # A comment can only be answered with one private reply: send a message first.
                trail.add(node, "Skipped: a comment needs a message first")
                current_id = _find_next_node_id(edges, current_id, "no")
                continue
            if (
                lead.status != "active"
                or (not handed_over and steps.teammate_is_chatting(lead, now_ms))
                or (lead.channel == "instagram" and not is_within_24h_window(lead, now_ms))
            ):
                quiet = lead.status != "active" or steps.teammate_is_chatting(lead, now_ms)
                trail.add(node, _quiet_reason(lead) if quiet else CLOSED_WINDOW, "stop")
                break
            if not in_worker:
                # Only the worker has the knowledge model: it carries on from this same step.
                run = FlowRun(
                    flow_id=flow.id,
                    subscriber_id=lead.subscriber_id,
                    next_node_id=current_id,
                    after_msg_id=0,
                    run_at_ms=now_ms,
                    status="scheduled",
                    created_at_ms=now_ms,
                )
                db.add(run)
                await db.commit()
                if schedule_delay is not None:
                    await schedule_delay(run.id, 0)
                answered = True
                break
            outcome = await talk.answer_from_knowledge(db, project, lead, flow, current_id, data)
            text, state = KNOWLEDGE_LOG[outcome]
            trail.add(node, text, state)
            if outcome == "missing":
                current_id = _find_next_node_id(edges, current_id, "no")
                if current_id is None:
                    await talk.needs_person(db, lead)  # nobody answered: a person should
                continue
            if outcome == "failed":
                await talk.needs_person(db, lead)
                break
            answered = True
            if outcome == "suggested":
                break  # waiting for them to pick a question
            current_id = _find_next_node_id(edges, current_id, "next")

        elif node_type == "delay":
            delay_seconds = max(1, int(data.get("seconds") or 60))
            next_id = _find_next_node_id(edges, current_id, "next")
            if next_id is None:
                trail.add(None, "Finished")
            else:
                trail.add(node, f"Waiting {steps.duration(delay_seconds)}", "wait")
                run = FlowRun(
                    flow_id=flow.id,
                    subscriber_id=lead.subscriber_id,
                    next_node_id=next_id,
                    after_msg_id=0,
                    run_at_ms=now_ms + (delay_seconds * 1000),
                    status="scheduled",
                    created_at_ms=now_ms,
                )
                db.add(run)
                await db.commit()
                if schedule_delay is not None:
                    await schedule_delay(run.id, delay_seconds)
            break

        elif node_type in steps.SIMPLE_STEPS:
            problem = await steps.run_step(db, project, lead, flow, node, now_ms)
            trail.add(node, problem or "Done", "error" if problem else "ok")
            if node_type == "handoff":
                answered = handed_over = True
            current_id = _find_next_node_id(edges, current_id, "next")

        elif node_type == "condition":
            passed = await steps.check(db, project, lead, flow, data, now_ms)
            trail.add(node, "Yes" if passed else "No")
            current_id = _find_next_node_id(edges, current_id, "yes" if passed else "no")

        elif node_type == "randomizer":
            variants: list[dict[str, Any]] = data.get("variants") or [
                {"id": "a", "weight": 50},
                {"id": "b", "weight": 50},
            ]
            weights = [max(1, int(v.get("weight", 50))) for v in variants]
            chosen = random.choices(variants, weights=weights, k=1)[0]
            trail.add(node, f"Path {str(chosen['id']).upper()}")
            current_id = _find_next_node_id(edges, current_id, str(chosen["id"]))

        else:
            break

    if current_id is None:
        trail.add(None, "Finished")
    elif hops >= MAX_HOPS_PER_EXECUTION:
        trail.add(None, "Stopped: too many steps in a row. Is it going in a circle?", "stop")
    await db.commit()
    return answered
