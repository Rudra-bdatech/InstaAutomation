"""Background async tasks executed by the ARQ Redis worker."""

import time
from typing import Any

from arq import ArqRedis
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal
from app.core.redis import acquire_dm_rate_slot, publish_inbox_event
from app.models.comment import CommentEvent
from app.models.flow import Flow, FlowRun
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services.ai.setter import generate_ai_reply
from app.services.alerts import record_send_failure, send_alert
from app.services.comment_sync import sync_missed_comments
from app.services.comments import handle_comment
from app.services.flow.engine import (
    ScheduleDelayFn,
    execute_from_node,
    is_within_24h_window,
    start_flow_for_lead,
)
from app.services.flow.matcher import match_dm_flow
from app.services.meta.client import (
    MetaAPIError,
    fetch_profile,
    refresh_long_lived_token,
)
from app.services.meta.client import (
    send_dm as _send_dm,
)
from app.services.meta.parser import (
    parse_comments,
    parse_messages,
    parse_postbacks,
)

BOT_PAUSE_MS = 24 * 60 * 60 * 1000
DEFAULT_SYSTEM_PROMPT = (
    "You are a helpful, friendly assistant answering Instagram DMs on behalf of this account. "
    "Be concise (under 200 words), warm, and on-brand. "
    "If you don't know the answer, say so and suggest they reply for more help."
)


def _scheduler(ctx: dict[str, Any]) -> ScheduleDelayFn:
    arq_pool: ArqRedis | None = ctx.get("redis")

    async def _schedule_delay(run_id: int, delay_seconds: int) -> None:
        if arq_pool is not None:
            await arq_pool.enqueue_job("run_delayed_flow", run_id, _defer_by=delay_seconds)

    return _schedule_delay


async def _project_for_account(db: AsyncSession, account_id: str) -> Project | None:
    """Find the project whose Instagram account (or its Facebook Page) received a webhook."""
    if not account_id:
        return None
    return await db.scalar(
        select(Project).where(
            or_(Project.ig_user_id == account_id, Project.ig_page_id == account_id)
        )
    )


async def _connected_projects(db: AsyncSession) -> list[Project]:
    rows = await db.scalars(
        select(Project).where(Project.ig_token.is_not(None), Project.ig_user_id.is_not(None))
    )
    return list(rows.all())


async def _maybe_ai_reply(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    now_ms: int,
) -> None:
    """Generate and send an AI reply when the project's AI setter is enabled.

    Skips if: AI is off, Gemini key missing, 24h window closed, or a human replied recently.
    Records the reply as a bot Message so it appears in the inbox.
    """
    settings = get_settings()
    token, ig_user_id = project.ig_token, project.ig_user_id
    if not settings.GEMINI_API_KEY or not project.ai_enabled or not token or not ig_user_id:
        return
    if not is_within_24h_window(lead, now_ms):
        return

    # If you replied manually within the last 24h, stay quiet so you can handle it.
    if lead.bot_paused_at:
        if (now_ms - lead.bot_paused_at) < BOT_PAUSE_MS:
            return
        lead.bot_paused_at = None
        await db.commit()

    recent = list(
        (
            await db.scalars(
                select(Message)
                .where(
                    Message.project_id == project.id,
                    Message.subscriber_id == lead.subscriber_id,
                )
                .order_by(Message.created_at_ms.desc())
                .limit(10)
            )
        ).all()
    )
    history = [{"role": m.role, "text": m.text or ""} for m in reversed(recent)]

    reply = await generate_ai_reply(
        system_prompt=project.ai_system_prompt or DEFAULT_SYSTEM_PROMPT,
        conversation_history=history,
    )
    if not reply:
        return

    # Rate-limit check: AI replies count toward the hourly cap.
    if not await acquire_dm_rate_slot(project.id, settings.HOURLY_DM_LIMIT):
        return  # Drop quietly; this is best-effort.

    try:
        mid = await _send_dm(token, ig_user_id, lead.subscriber_id, reply)
    except MetaAPIError as exc:
        await record_send_failure(str(exc), project.name)
        db.add(
            ErrorLog(
                project_id=project.id,
                kind="ai_dm",
                ref=lead.subscriber_id,
                detail=str(exc),
                created_at_ms=now_ms,
            )
        )
        await db.commit()
        return

    db.add(
        Message(
            project_id=project.id,
            subscriber_id=lead.subscriber_id,
            role="bot",
            text=reply,
            mid=mid,
            attachments=[],
            created_at_ms=now_ms,
        )
    )
    await db.commit()
    await publish_inbox_event(
        project.id,
        lead.subscriber_id,
        "message.created",
        {"role": "bot", "text": reply, "mid": mid, "created_at_ms": now_ms},
    )


async def _continue_from_button(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    payload: str,
    schedule_delay: ScheduleDelayFn,
) -> bool:
    """Resume a flow from a tapped button or quick reply (`FLOW:<flow>:<node>:<port>`)."""
    parts = payload.split(":")
    if len(parts) != 4 or not parts[1].isdigit() or not project.ig_token or not project.ig_user_id:
        return False
    _, flow_id, node_id, port_id = parts
    flow_obj = await db.scalar(
        select(Flow).where(Flow.id == int(flow_id), Flow.project_id == project.id)
    )
    if flow_obj is None:
        return False
    edges = (flow_obj.published_graph or {}).get("edges", [])
    next_edge = next(
        (e for e in edges if e.get("source") == node_id and e.get("sourceHandle") == port_id),
        None,
    )
    if not next_edge or not next_edge.get("target"):
        return False
    await execute_from_node(
        db=db,
        flow=flow_obj,
        lead=lead,
        start_node_id=str(next_edge["target"]),
        token=project.ig_token,
        ig_user_id=project.ig_user_id,
        schedule_delay=schedule_delay,
    )
    return True


async def _process_entry(
    db: AsyncSession,
    project: Project,
    entry_payload: dict[str, Any],
    now_ms: int,
    schedule_delay: ScheduleDelayFn,
) -> None:
    settings = get_settings()
    token, ig_user_id = project.ig_token, project.ig_user_id
    flows = list((await db.scalars(select(Flow).where(Flow.project_id == project.id))).all())

    # 1. Comments
    for c in parse_comments(entry_payload, now_ms):
        await handle_comment(
            db,
            c,
            project=project,
            flows=flows,
            hourly_dm_limit=settings.HOURLY_DM_LIMIT,
            now_ms=now_ms,
            schedule_delay=schedule_delay,
        )

    # 2. Direct messages, story replies, echoes
    for ev in parse_messages(entry_payload, now_ms):
        existing_msg = await db.scalar(
            select(Message).where(Message.project_id == project.id, Message.mid == ev.mid)
        )
        if existing_msg is not None:
            continue

        lead = await db.scalar(
            select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == ev.lead_id)
        )
        is_new = lead is None
        if lead is None:
            profile = await fetch_profile(token, ev.lead_id) if token else None
            lead = Lead(
                project_id=project.id,
                subscriber_id=ev.lead_id,
                username=profile.username if profile else None,
                first_name=profile.name if profile else None,
                profile_pic_url=profile.profile_pic if profile else None,
                last_inbound_at=ev.at_ms if ev.kind == "inbound" else None,
            )
            db.add(lead)
            await db.flush()
        elif ev.kind == "inbound":
            lead.last_inbound_at = ev.at_ms

        role = "bot" if ev.kind == "echo" else "lead"
        db.add(
            Message(
                project_id=project.id,
                subscriber_id=ev.lead_id,
                role=role,
                text=ev.text,
                mid=ev.mid,
                attachments=ev.attachments,
                reply_to_mid=ev.reply_to_mid,
                created_at_ms=ev.at_ms,
            )
        )
        await db.commit()
        await publish_inbox_event(
            project.id,
            ev.lead_id,
            "message.created",
            {"role": role, "text": ev.text, "mid": ev.mid, "created_at_ms": ev.at_ms},
        )

        if ev.kind != "inbound" or not token or not ig_user_id or lead.status != "active":
            continue

        qr_payload = ev.quick_reply_payload or ""
        if qr_payload.startswith("FLOW:") and await _continue_from_button(
            db, project, lead, qr_payload, schedule_delay
        ):
            continue

        matched_dm = match_dm_flow(
            flows,
            ev.text,
            is_new_lead=is_new,
            is_story_reply=ev.is_story_reply,
            is_story_mention=ev.is_story_mention,
        )
        if matched_dm is not None:
            await start_flow_for_lead(
                db=db,
                flow=matched_dm,
                lead=lead,
                token=token,
                ig_user_id=ig_user_id,
                schedule_delay=schedule_delay,
            )
        else:
            # No keyword flow matched: try the AI setter (if enabled).
            await _maybe_ai_reply(db, project, lead, now_ms)

    # 3. Button postbacks
    for pb in parse_postbacks(entry_payload, now_ms):
        if not pb.payload.startswith("FLOW:"):
            continue
        lead = await db.scalar(
            select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == pb.lead_id)
        )
        if lead is not None:
            await _continue_from_button(db, project, lead, pb.payload, schedule_delay)


async def process_webhook_payload(
    ctx: dict[str, Any],
    payload: dict[str, Any],
    now_ms: int,
) -> None:
    """Process a verified Meta webhook payload, routing each entry to its project."""
    schedule_delay = _scheduler(ctx)
    async with AsyncSessionLocal() as db:
        for entry in payload.get("entry", []):
            account_id = str(entry.get("id") or "")
            project = await _project_for_account(db, account_id)
            if project is None:
                db.add(
                    ErrorLog(
                        kind="unknown_account",
                        ref=account_id or None,
                        detail="Webhook event for an Instagram account no project is connected to.",
                        created_at_ms=now_ms,
                    )
                )
                await db.commit()
                continue
            entry_payload = {"object": payload.get("object"), "entry": [entry]}
            await _process_entry(db, project, entry_payload, now_ms, schedule_delay)


async def run_delayed_flow(ctx: dict[str, Any], flow_run_id: int) -> None:
    """Resume a scheduled FlowRun after a Smart Delay Node expires."""
    async with AsyncSessionLocal() as db:
        run = await db.scalar(select(FlowRun).where(FlowRun.id == flow_run_id))
        if run is None or run.status != "scheduled":
            return

        flow = await db.scalar(select(Flow).where(Flow.id == run.flow_id))
        project = (
            await db.scalar(select(Project).where(Project.id == flow.project_id)) if flow else None
        )
        lead = (
            await db.scalar(
                select(Lead).where(
                    Lead.project_id == flow.project_id, Lead.subscriber_id == run.subscriber_id
                )
            )
            if flow
            else None
        )

        if not flow or not project or not lead or not project.ig_token or not project.ig_user_id:
            run.status = "cancelled"
            await db.commit()
            return

        run.status = "done"
        await db.commit()

        await execute_from_node(
            db=db,
            flow=flow,
            lead=lead,
            start_node_id=run.next_node_id,
            token=project.ig_token,
            ig_user_id=project.ig_user_id,
            schedule_delay=_scheduler(ctx),
        )


async def refresh_meta_tokens(ctx: dict[str, Any]) -> None:
    """Periodic cron job to refresh each project's 60-day Instagram long-lived token."""
    async with AsyncSessionLocal() as db:
        for project in await _connected_projects(db):
            assert project.ig_token is not None
            new_token = await refresh_long_lived_token(project.ig_token)
            if new_token:
                project.ig_token = new_token
                await db.commit()
            else:
                await send_alert(
                    f"token_refresh:{project.id}",
                    "Instagram token refresh failed",
                    f"InstaFlow couldn't renew the Instagram access token for project "
                    f"{project.name}. If this keeps happening, log in with Meta again from "
                    "that project's settings before it expires.",
                )


async def drain_queued_comments(ctx: dict[str, Any]) -> None:
    """Cron job to retry comments queued during viral hourly rate-limit spikes."""
    settings = get_settings()
    schedule_delay = _scheduler(ctx)

    async with AsyncSessionLocal() as db:
        for project in await _connected_projects(db):
            assert project.ig_token is not None and project.ig_user_id is not None
            queued = list(
                (
                    await db.scalars(
                        select(CommentEvent)
                        .where(
                            CommentEvent.project_id == project.id,
                            CommentEvent.status == "queued",
                        )
                        .order_by(CommentEvent.created_at_ms)
                        .limit(25)
                    )
                ).all()
            )
            for item in queued:
                if not await acquire_dm_rate_slot(project.id, settings.HOURLY_DM_LIMIT):
                    break
                if not item.flow_id:
                    item.status = "ignored"
                    continue
                flow = await db.scalar(
                    select(Flow).where(Flow.id == item.flow_id, Flow.project_id == project.id)
                )
                lead = await db.scalar(
                    select(Lead).where(
                        Lead.project_id == project.id, Lead.subscriber_id == item.subscriber_id
                    )
                )
                if not flow or not lead:
                    item.status = "failed"
                    continue
                try:
                    started = await start_flow_for_lead(
                        db=db,
                        flow=flow,
                        lead=lead,
                        token=project.ig_token,
                        ig_user_id=project.ig_user_id,
                        comment_id=item.comment_id,
                        schedule_delay=schedule_delay,
                    )
                    item.status = "sent" if started else "repeat"
                except MetaAPIError as exc:
                    item.error = str(exc)
                    if exc.status_code != 429:
                        item.status = "failed"
            await db.commit()


async def backfill_missed_comments(ctx: dict[str, Any]) -> None:
    """Cron job: answer keyword comments Instagram's webhook failed to deliver."""
    schedule_delay = _scheduler(ctx)
    async with AsyncSessionLocal() as db:
        for project in await _connected_projects(db):
            await sync_missed_comments(db, project, int(time.time() * 1000), schedule_delay)
