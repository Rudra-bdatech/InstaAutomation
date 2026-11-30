"""Background async tasks executed by the ARQ Redis worker."""

import random
from typing import Any

from arq import ArqRedis
from sqlalchemy import select

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal
from app.core.redis import acquire_dm_rate_slot, publish_inbox_event
from app.models.comment import CommentEvent
from app.models.flow import Flow, FlowRun
from app.models.lead import Lead
from app.models.message import Message
from app.models.setting import AppSetting, ErrorLog
from app.services.flow.engine import execute_from_node, start_flow_for_lead
from app.services.flow.matcher import match_comment_flow, match_dm_flow
from app.services.meta.client import (
    MetaAPIError,
    fetch_profile,
    refresh_long_lived_token,
    send_public_reply,
)
from app.services.meta.parser import (
    parse_comments,
    parse_messages,
    parse_postbacks,
)


async def _get_ig_credentials(db: Any) -> tuple[str | None, str | None]:
    token_row = await db.scalar(select(AppSetting).where(AppSetting.key == "ig_token"))
    user_row = await db.scalar(select(AppSetting).where(AppSetting.key == "ig_user_id"))
    return (
        token_row.value if token_row else None,
        user_row.value if user_row else None,
    )


async def process_webhook_payload(
    ctx: dict[str, Any],
    payload: dict[str, Any],
    now_ms: int,
) -> None:
    """Process a verified Meta webhook payload asynchronously."""
    settings = get_settings()
    arq_pool: ArqRedis | None = ctx.get("redis")

    async def _schedule_delay(run_id: int, delay_seconds: int) -> None:
        if arq_pool is not None:
            await arq_pool.enqueue_job("run_delayed_flow", run_id, _defer_by=delay_seconds)

    async with AsyncSessionLocal() as db:
        token, ig_user_id = await _get_ig_credentials(db)
        flows = list((await db.scalars(select(Flow))).all())

        # 1. Process Comments
        for c in parse_comments(payload, now_ms):
            existing_comment = await db.scalar(
                select(CommentEvent).where(CommentEvent.comment_id == c.comment_id)
            )
            if existing_comment is not None:
                continue

            matched = match_comment_flow(flows, c.text, c.media_id)
            if matched is None:
                db.add(
                    CommentEvent(
                        comment_id=c.comment_id,
                        subscriber_id=c.subscriber_id,
                        username=c.username,
                        media_id=c.media_id,
                        text=c.text,
                        status="ignored",
                        created_at_ms=c.created_at_ms,
                    )
                )
                await db.commit()
                continue

            lead = await db.scalar(select(Lead).where(Lead.subscriber_id == c.subscriber_id))
            if lead is None:
                lead = Lead(
                    subscriber_id=c.subscriber_id,
                    username=c.username,
                    status="active",
                    stage="opener",
                    last_inbound_at=c.created_at_ms,
                )
                db.add(lead)
                await db.flush()

            if not token or not ig_user_id:
                db.add(
                    CommentEvent(
                        comment_id=c.comment_id,
                        subscriber_id=c.subscriber_id,
                        username=c.username,
                        media_id=c.media_id,
                        text=c.text,
                        flow_id=matched.id,
                        status="failed",
                        error="Missing Instagram access token",
                        created_at_ms=c.created_at_ms,
                    )
                )
                await db.commit()
                continue

            # Rate limit check (viral spike protection)
            if not await acquire_dm_rate_slot(settings.HOURLY_DM_LIMIT):
                db.add(
                    CommentEvent(
                        comment_id=c.comment_id,
                        subscriber_id=c.subscriber_id,
                        username=c.username,
                        media_id=c.media_id,
                        text=c.text,
                        flow_id=matched.id,
                        status="queued",
                        created_at_ms=c.created_at_ms,
                    )
                )
                await db.commit()
                continue

            try:
                started = await start_flow_for_lead(
                    db=db,
                    flow=matched,
                    lead=lead,
                    token=token,
                    ig_user_id=ig_user_id,
                    comment_id=c.comment_id,
                    schedule_delay=_schedule_delay,
                )
                if started and matched.public_replies:
                    reply_text = random.choice(matched.public_replies)
                    await send_public_reply(token, c.comment_id, reply_text)

                db.add(
                    CommentEvent(
                        comment_id=c.comment_id,
                        subscriber_id=c.subscriber_id,
                        username=c.username,
                        media_id=c.media_id,
                        text=c.text,
                        flow_id=matched.id,
                        status="sent" if started else "repeat",
                        created_at_ms=c.created_at_ms,
                    )
                )
                await db.commit()
            except MetaAPIError as exc:
                db.add(
                    ErrorLog(
                        kind="comment_dm",
                        ref=c.comment_id,
                        detail=str(exc),
                        created_at_ms=now_ms,
                    )
                )
                db.add(
                    CommentEvent(
                        comment_id=c.comment_id,
                        subscriber_id=c.subscriber_id,
                        username=c.username,
                        media_id=c.media_id,
                        text=c.text,
                        flow_id=matched.id,
                        status="queued" if exc.status_code == 429 else "failed",
                        error=str(exc),
                        created_at_ms=c.created_at_ms,
                    )
                )
                await db.commit()

        # 2. Process Direct Messages / Story Replies / Echoes
        for ev in parse_messages(payload, now_ms):
            existing_msg = await db.scalar(select(Message).where(Message.mid == ev.mid))
            if existing_msg is not None:
                continue

            lead = await db.scalar(select(Lead).where(Lead.subscriber_id == ev.lead_id))
            is_new = lead is None
            if lead is None:
                profile = (
                    await fetch_profile(token, ev.lead_id)
                    if token
                    else None
                )
                lead = Lead(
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

            db.add(
                Message(
                    subscriber_id=ev.lead_id,
                    role="bot" if ev.kind == "echo" else "lead",
                    text=ev.text,
                    mid=ev.mid,
                    attachments=ev.attachments,
                    reply_to_mid=ev.reply_to_mid,
                    created_at_ms=ev.at_ms,
                )
            )
            await db.commit()

            await publish_inbox_event(
                ev.lead_id,
                "message.created",
                {
                    "role": "bot" if ev.kind == "echo" else "lead",
                    "text": ev.text,
                    "mid": ev.mid,
                    "created_at_ms": ev.at_ms,
                },
            )

            if ev.kind == "inbound" and token and ig_user_id and lead.status == "active":
                # Handle quick reply flow continuation
                if ev.quick_reply_payload and ev.quick_reply_payload.startswith("FLOW:"):
                    parts = ev.quick_reply_payload.split(":")
                    if len(parts) == 4:
                        flow_id = int(parts[1])
                        node_id = parts[2]
                        port_id = parts[3]
                        flow_obj = await db.scalar(select(Flow).where(Flow.id == flow_id))
                        if flow_obj:
                            edges = (flow_obj.published_graph or {}).get("edges", [])
                            next_edge = next(
                                (
                                    e
                                    for e in edges
                                    if e.get("source") == node_id
                                    and e.get("sourceHandle") == port_id
                                ),
                                None,
                            )
                            if next_edge and next_edge.get("target"):
                                await execute_from_node(
                                    db=db,
                                    flow=flow_obj,
                                    lead=lead,
                                    start_node_id=str(next_edge["target"]),
                                    token=token,
                                    ig_user_id=ig_user_id,
                                    schedule_delay=_schedule_delay,
                                )
                                continue

                # Match DM / Story flow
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
                        schedule_delay=_schedule_delay,
                    )

        # 3. Process Button Postbacks
        for pb in parse_postbacks(payload, now_ms):
            if pb.payload.startswith("FLOW:") and token and ig_user_id:
                parts = pb.payload.split(":")
                if len(parts) == 4:
                    flow_id = int(parts[1])
                    node_id = parts[2]
                    port_id = parts[3]
                    flow_obj = await db.scalar(select(Flow).where(Flow.id == flow_id))
                    lead = await db.scalar(select(Lead).where(Lead.subscriber_id == pb.lead_id))
                    if flow_obj and lead:
                        edges = (flow_obj.published_graph or {}).get("edges", [])
                        next_edge = next(
                            (
                                e
                                for e in edges
                                if e.get("source") == node_id and e.get("sourceHandle") == port_id
                            ),
                            None,
                        )
                        if next_edge and next_edge.get("target"):
                            await execute_from_node(
                                db=db,
                                flow=flow_obj,
                                lead=lead,
                                start_node_id=str(next_edge["target"]),
                                token=token,
                                ig_user_id=ig_user_id,
                                schedule_delay=_schedule_delay,
                            )


async def run_delayed_flow(ctx: dict[str, Any], flow_run_id: int) -> None:
    """Resume a scheduled FlowRun after a Smart Delay Node expires."""
    arq_pool: ArqRedis | None = ctx.get("redis")

    async def _schedule_delay(run_id: int, delay_seconds: int) -> None:
        if arq_pool is not None:
            await arq_pool.enqueue_job("run_delayed_flow", run_id, _defer_by=delay_seconds)

    async with AsyncSessionLocal() as db:
        run = await db.scalar(select(FlowRun).where(FlowRun.id == flow_run_id))
        if run is None or run.status != "scheduled":
            return

        flow = await db.scalar(select(Flow).where(Flow.id == run.flow_id))
        lead = await db.scalar(select(Lead).where(Lead.subscriber_id == run.subscriber_id))
        token, ig_user_id = await _get_ig_credentials(db)

        if not flow or not lead or not token or not ig_user_id:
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
            token=token,
            ig_user_id=ig_user_id,
            schedule_delay=_schedule_delay,
        )


async def refresh_meta_tokens(ctx: dict[str, Any]) -> None:
    """Periodic cron job to refresh the 60-day Instagram Long-Lived Token."""
    async with AsyncSessionLocal() as db:
        token_row = await db.scalar(select(AppSetting).where(AppSetting.key == "ig_token"))
        if token_row and token_row.value:
            new_token = await refresh_long_lived_token(token_row.value)
            if new_token:
                token_row.value = new_token
                await db.commit()


async def drain_queued_comments(ctx: dict[str, Any]) -> None:
    """Cron job to retry comments queued during viral hourly rate-limit spikes."""
    settings = get_settings()
    arq_pool: ArqRedis | None = ctx.get("redis")

    async def _schedule_delay(run_id: int, delay_seconds: int) -> None:
        if arq_pool is not None:
            await arq_pool.enqueue_job("run_delayed_flow", run_id, _defer_by=delay_seconds)

    async with AsyncSessionLocal() as db:
        token, ig_user_id = await _get_ig_credentials(db)
        if not token or not ig_user_id:
            return

        queued = list(
            (
                await db.scalars(
                    select(CommentEvent)
                    .where(CommentEvent.status == "queued")
                    .order_by(CommentEvent.created_at_ms)
                    .limit(25)
                )
            ).all()
        )
        for item in queued:
            if not await acquire_dm_rate_slot(settings.HOURLY_DM_LIMIT):
                break
            if not item.flow_id:
                item.status = "ignored"
                continue
            flow = await db.scalar(select(Flow).where(Flow.id == item.flow_id))
            lead = await db.scalar(select(Lead).where(Lead.subscriber_id == item.subscriber_id))
            if not flow or not lead:
                item.status = "failed"
                continue
            try:
                started = await start_flow_for_lead(
                    db=db,
                    flow=flow,
                    lead=lead,
                    token=token,
                    ig_user_id=ig_user_id,
                    comment_id=item.comment_id,
                    schedule_delay=_schedule_delay,
                )
                item.status = "sent" if started else "repeat"
            except MetaAPIError as exc:
                item.error = str(exc)
                if exc.status_code != 429:
                    item.status = "failed"
        await db.commit()
