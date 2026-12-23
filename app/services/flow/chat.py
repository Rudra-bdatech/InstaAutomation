"""Automations on chats: website, WhatsApp, Telegram, email (and Instagram messages).

Every channel calls `run_chat_flows` for a new customer message or ticket. It continues an
automation that asked them to choose something, or starts the first one that matches."""

import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.flow import Flow, FlowStart
from app.models.lead import Lead
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services.flow.engine import (
    ScheduleDelayFn,
    _set_waiting,
    begin_flow,
    execute_from_node,
    find_choice_target,
    trigger_data,
)
from app.services.flow.matcher import matches_keyword

logger = logging.getLogger(__name__)

CHAT_TRIGGERS = ("message_contains", "first_message", "ticket_raised")
CHANNELS = ("web", "whatsapp", "telegram", "email", "instagram")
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


async def _continue_choice(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    text: str,
    now_ms: int,
    schedule_delay: ScheduleDelayFn | None,
) -> bool | None:
    """They answered an automation's question: go on from that choice. None: they didn't."""
    waiting = (lead.metadata_json or {}).get("flow_wait")
    if not isinstance(waiting, dict):
        return None
    if now_ms - int(waiting.get("at_ms") or 0) > CHOICE_OPEN_MS:
        await _set_waiting(db, lead, None)
        return None
    picked = picked_option(waiting.get("options") or [], text)
    if picked is None:
        return None  # something else: answer it normally, they can still choose later
    await _set_waiting(db, lead, None)
    flow = await db.scalar(
        select(Flow).where(Flow.id == waiting.get("flow_id"), Flow.project_id == project.id)
    )
    if flow is None or not flow.enabled or flow.status != "published":
        return None
    target = find_choice_target(flow, str(waiting.get("node_id")), picked)
    if target is None:
        return None
    return await execute_from_node(
        db, flow, lead, target, project.ig_token, project.ig_user_id,
        schedule_delay=schedule_delay,
    )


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
    already = await db.scalar(
        select(FlowStart.flow_id)
        .join(Flow, Flow.id == FlowStart.flow_id)
        .where(
            Flow.project_id == project.id,
            FlowStart.subscriber_id == lead.subscriber_id,
            FlowStart.created_at_ms == now_ms,
        )
        .limit(1)
    )
    if already is not None:
        return False
    for flow in flows:
        channels = trigger_data(flow).get("channels") or []
        if channels and lead.channel not in channels:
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
) -> bool:
    """Run this project's automations for a message or ticket. True if one answered, so the
    simple rules and the bot don't answer too. A broken automation never loses the message."""
    if lead.status != "active":
        return False
    project_id, subscriber_id = project.id, lead.subscriber_id
    try:
        if trigger == "message_contains":
            done = await _continue_choice(db, project, lead, text, now_ms, schedule_delay)
            if done is not None:
                return True  # it was an answer to the automation, not a question for the bot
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
        await db.commit()
        await db.refresh(project)
        await db.refresh(lead)
        return False
