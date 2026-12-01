"""Background async tasks executed by the ARQ Redis worker."""

import time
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
from app.services.ai.setter import generate_ai_reply
from app.services.alerts import record_send_failure, send_alert
from app.services.comment_sync import sync_missed_comments
from app.services.comments import handle_comment
from app.services.flow.engine import execute_from_node, is_within_24h_window, start_flow_for_lead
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


async def _get_ig_credentials(db: Any) -> tuple[str | None, str | None]:
    token_row = await db.scalar(select(AppSetting).where(AppSetting.key == "ig_token"))
    user_row = await db.scalar(select(AppSetting).where(AppSetting.key == "ig_user_id"))
    return (
        token_row.value if token_row else None,
        user_row.value if user_row else None,
    )


async def _maybe_ai_reply(
    db: Any,
    lead: Lead,
    inbound_text: str,
    now_ms: int,
    token: str,
    ig_user_id: str,
) -> None:
    """Generate and send an AI reply when the AI setter is enabled.

    Skips if: AI is off, Gemini key missing, 24h window closed, or lead is paused.
    Records the reply as a bot Message so it appears in the inbox.
    """
    settings = get_settings()

    # Quick guard: no Gemini key means nothing to call.
    if not settings.GEMINI_API_KEY:
        return

    # Check the AI toggle in AppSetting (off by default).
    ai_row = await db.scalar(select(AppSetting).where(AppSetting.key == "ai_enabled"))
    if not ai_row or ai_row.value != "true":
        return

    # 24h window must be open.
    if not is_within_24h_window(lead, now_ms):
        return

    # If you replied manually within the last 24h, stay quiet so you can handle it.
    ai_paused_row = await db.scalar(select(AppSetting).where(
        AppSetting.key == f"ai_paused:{lead.subscriber_id}"
    ))
    if ai_paused_row:
        paused_at = int(ai_paused_row.value)
        if (now_ms - paused_at) < 24 * 60 * 60 * 1000:
            return
        # 24h elapsed — resume AI and clean up the key.
        await db.delete(ai_paused_row)
        await db.commit()

    # Load conversation history (last 10 messages).
    recent = list(
        (
            await db.scalars(
                select(Message)
                .where(Message.subscriber_id == lead.subscriber_id)
                .order_by(Message.created_at_ms.desc())
                .limit(10)
            )
        ).all()
    )
    history = [{"role": m.role, "text": m.text or ""} for m in reversed(recent)]

    system_prompt_row = await db.scalar(
        select(AppSetting).where(AppSetting.key == "ai_system_prompt")
    )
    system_prompt = (system_prompt_row.value if system_prompt_row else None) or (
        "You are a helpful, friendly assistant answering Instagram DMs on behalf of this account. "
        "Be concise (under 200 words), warm, and on-brand. "
        "If you don't know the answer, say so and suggest they reply for more help."
    )

    reply = await generate_ai_reply(
        system_prompt=system_prompt,
        conversation_history=history,
    )
    if not reply:
        return

    # Rate-limit check — AI replies count toward the hourly cap.
    if not await acquire_dm_rate_slot(settings.HOURLY_DM_LIMIT):
        return  # Drop quietly; this is best-effort.

    try:
        mid = await _send_dm(token, ig_user_id, lead.subscriber_id, reply)
    except MetaAPIError as exc:
        await record_send_failure(str(exc))
        db.add(
            ErrorLog(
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
        lead.subscriber_id,
        "message.created",
        {"role": "bot", "text": reply, "mid": mid, "created_at_ms": now_ms},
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
            await handle_comment(
                db,
                c,
                flows=flows,
                token=token,
                ig_user_id=ig_user_id,
                hourly_dm_limit=settings.HOURLY_DM_LIMIT,
                now_ms=now_ms,
                schedule_delay=_schedule_delay,
            )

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
                else:
                    # No keyword flow matched — try the AI setter (if enabled).
                    await _maybe_ai_reply(db, lead, ev.text, now_ms, token, ig_user_id)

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
            else:
                await send_alert(
                    "token_refresh",
                    "Instagram token refresh failed",
                    "InstaFlow couldn't renew its Instagram access token. If this keeps "
                    "happening, log in with Instagram again from Settings before it expires.",
                )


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


async def backfill_missed_comments(ctx: dict[str, Any]) -> None:
    """Cron job: answer keyword comments Instagram's webhook failed to deliver."""
    arq_pool: ArqRedis | None = ctx.get("redis")

    async def _schedule_delay(run_id: int, delay_seconds: int) -> None:
        if arq_pool is not None:
            await arq_pool.enqueue_job("run_delayed_flow", run_id, _defer_by=delay_seconds)

    async with AsyncSessionLocal() as db:
        await sync_missed_comments(db, int(time.time() * 1000), _schedule_delay)
