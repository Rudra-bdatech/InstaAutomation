"""Automations on chats: website, WhatsApp, Telegram, email (and Instagram messages).

Every channel calls `run_chat_flows` for a new customer message or ticket. It continues an
automation that asked them to choose something, or starts the first one that matches."""

import logging
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.flow import Flow, FlowStart
from app.models.lead import Lead
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services.flow import steps, talk
from app.services.flow.engine import (
    ScheduleDelayFn,
    _find_next_node_id,
    begin_flow,
    execute_from_node,
    find_choice_target,
    trigger_data,
)
from app.services.flow.history import Trail, node_of
from app.services.flow.matcher import matches_keyword

logger = logging.getLogger(__name__)

CHAT_TRIGGERS = ("message_contains", "first_message", "ticket_raised")
CHANNELS = ("web", "whatsapp", "telegram", "email", "instagram")
# Where an automation published before picking a channel was required runs. Not email: newsletters
# and automatic replies arrive there too, and an automation would answer them.
DEFAULT_CHANNELS = ("web", "whatsapp", "instagram")
# How long "Reply with a number" stays open.
CHOICE_OPEN_MS = 24 * 60 * 60 * 1000


def picked_option(options: list[dict[str, Any]], text: str) -> str | None:
    """The option they chose, by its words or its number ("2", "2.", "Pricing")."""
    said = (text.strip().splitlines() or [""])[0].strip().rstrip(".)!").strip().lower()
    if not said:
        return None
    for n, option in enumerate(options, 1):
        title = str(option.get("title") or "").strip().rstrip(".)!").strip().lower()
        if said in (title, str(n)):
            return str(option.get("id"))
    return None


async def _started_by(db: AsyncSession, project: Project, lead: Lead, now_ms: int) -> bool:
    """An automation already started from the message of this moment."""
    started = await db.scalar(
        select(FlowStart.flow_id)
        .join(Flow, Flow.id == FlowStart.flow_id)
        .where(
            Flow.project_id == project.id,
            FlowStart.subscriber_id == lead.subscriber_id,
            FlowStart.created_at_ms == now_ms,
        )
        .limit(1)
    )
    return started is not None


async def continue_flow(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    text: str,
    now_ms: int,
    schedule_delay: ScheduleDelayFn | None = None,
) -> bool:
    """An automation asked them something: go on with this message as the answer. False: nothing
    was asked, or this isn't an answer, so the message is handled normally."""
    waiting = (lead.metadata_json or {}).get("flow_wait")
    if not isinstance(waiting, dict):
        return False
    kind = str(waiting.get("kind") or "choice")
    open_until = int(waiting.get("until_ms") or int(waiting.get("at_ms") or 0) + CHOICE_OPEN_MS)
    if now_ms > open_until:
        if not waiting.get("run_id"):  # else its own "no answer" timer clears it
            await talk.set_waiting(db, lead, None)
        return False
    if await _started_by(db, project, lead, now_ms):
        return False  # the message that made the automation ask is not the answer
    picked: str | None = None
    if kind in ("ask", "suggest") and steps.teammate_is_chatting(lead, now_ms):
        asked_by = await db.get(Flow, waiting.get("flow_id"))
        if asked_by is not None and asked_by.project_id == project.id:
            (await Trail.open(db, asked_by, lead)).add(
                node_of(asked_by, str(waiting.get("node_id"))),
                "Stopped: a teammate is chatting with them",
                "stop",
            )
        await talk.set_waiting(db, lead, None)  # they are talking to a person now
        return False
    if kind != "ask":
        picked = picked_option(waiting.get("options") or [], text)
        if picked is None:
            return False  # something else: answer it normally, they can still choose later
    flow = await db.scalar(
        select(Flow).where(Flow.id == waiting.get("flow_id"), Flow.project_id == project.id)
    )
    if flow is None or not flow.enabled or flow.status != "published":
        await talk.set_waiting(db, lead, None)
        return False

    node_id = str(waiting.get("node_id"))
    edges = (flow.published_graph or {}).get("edges", [])
    trail, node = await Trail.open(db, flow, lead), node_of(flow, node_id)
    if kind == "ask":
        result = await talk.take_answer(db, project, lead, flow, waiting, text)
        trail.add(
            node,
            {
                "next": "They answered",
                "no": "No usable answer after 3 tries",
                "again": "The answer didn't fit: asked again",
            }[result],
            "wait" if result == "again" else "ok",
        )
        await db.commit()
        if result == "again":
            return True
        target = _find_next_node_id(edges, node_id, result)
        if target is None:
            return result == "next"  # never got an answer: let the bot take the message
    elif kind == "suggest":
        await talk.set_waiting(db, lead, None)
        outcome = await talk.send_suggestion(db, project, lead, flow, waiting, picked or "")
        if outcome == "failed":
            trail.add(node, "The answer couldn't be delivered", "error")
        else:
            trail.add(
                node,
                "They picked a question and got the answer"
                if outcome == "answered"
                else "None of the suggested questions fit",
            )
        await db.commit()
        target = _find_next_node_id(edges, node_id, "next" if outcome == "answered" else "no")
        if outcome == "failed" or (outcome == "missing" and target is None):
            await talk.needs_person(db, lead)
            return True
        if target is None:
            return True
    else:
        await talk.set_waiting(db, lead, None)
        target = find_choice_target(flow, node_id, picked or "")
        title = next(
            (o.get("title") for o in waiting.get("options") or [] if str(o.get("id")) == picked),
            None,
        )
        trail.add(node, f"They chose “{title or picked}”")
        await db.commit()
        if target is None:
            return False
    await execute_from_node(
        db, flow, lead, target, project.ig_token, project.ig_user_id,
        schedule_delay=schedule_delay,
    )
    return True  # it was an answer to the automation, not a question for the bot


def flow_channels(flow: Flow) -> list[str]:
    """The channels this automation runs on. A draft without a channel runs on none yet."""
    if flow.trigger_type not in CHAT_TRIGGERS:
        return ["instagram"]  # comments, stories and Instagram DMs
    picked = trigger_data(flow).get("channels")
    return list(picked or (() if flow.status == "draft" else DEFAULT_CHANNELS))


async def _start_matching(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    trigger: str,
    text: str,
    now_ms: int,
    schedule_delay: ScheduleDelayFn | None,
) -> bool:
    flows = (
        await db.scalars(
            select(Flow)
            .where(
                Flow.project_id == project.id,
                Flow.trigger_type == trigger,
                Flow.enabled.is_(True),
                Flow.status == "published",
            )
            .order_by(Flow.id)
        )
    ).all()
    if not flows:
        return False
    # A first message is checked twice (first message, then its words): one automation at most.
    if await _started_by(db, project, lead, now_ms):
        return False
    # "Any message" (*) comes after the ones that look for certain words, or those would never run.
    for flow in sorted(flows, key=lambda f: (f.keyword or "").strip() == "*"):
        if lead.channel not in flow_channels(flow):
            continue
        if trigger == "message_contains" and not matches_keyword(
            text, flow.keyword, plurals=True
        ):
            continue
        answered = await begin_flow(
            db, flow, lead, project.ig_token, project.ig_user_id,
            schedule_delay=schedule_delay, started_at_ms=now_ms,
        )
        if answered is not None:
            return answered
    return False


async def run_chat_flows(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    *,
    trigger: str,
    text: str,
    now_ms: int,
    schedule_delay: ScheduleDelayFn | None = None,
    new_topic: bool = False,
) -> bool:
    """Run this project's automations for a message or ticket. True if one answered, so the
    simple rules and the bot don't answer too. A broken automation never loses the message.
    `new_topic`: a separate email, so not the answer to what an automation asked before."""
    if lead.status != "active":
        return False
    project_id, subscriber_id = project.id, lead.subscriber_id
    waiting = (lead.metadata_json or {}).get("flow_wait")
    waiting_for = waiting.get("flow_id") if isinstance(waiting, dict) else None
    try:
        if (
            trigger == "message_contains"
            and not new_topic
            and await continue_flow(db, project, lead, text, now_ms, schedule_delay)
        ):
            return True
        return await _start_matching(db, project, lead, trigger, text, now_ms, schedule_delay)
    except Exception as exc:  # noqa: BLE001
        logger.exception("Automation failed (project %s)", project_id)
        await db.rollback()
        db.add(
            ErrorLog(
                project_id=project_id,
                kind="flow_step",
                ref=subscriber_id,
                detail=f"{type(exc).__name__}: {exc}"[:500],
                created_at_ms=now_ms,
            )
        )
        # Show it in the run history of the automation it belongs to.
        broken = await db.scalar(
            select(FlowStart)
            .join(Flow, Flow.id == FlowStart.flow_id)
            .where(
                Flow.project_id == project_id,
                FlowStart.subscriber_id == subscriber_id,
                or_(FlowStart.created_at_ms == now_ms, FlowStart.flow_id == waiting_for),
            )
            .order_by(FlowStart.created_at_ms.desc())
            .limit(1)
        )
        if broken is not None:
            Trail(db, broken.flow_id, subscriber_id, broken.created_at_ms).add(
                None, "Something went wrong, so it stopped here", "error"
            )
        await db.commit()
        await db.refresh(project)
        await db.refresh(lead)
        return False
