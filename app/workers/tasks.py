"""Background async tasks executed by the ARQ Redis worker."""

import asyncio
import logging
import time
from typing import Any

from arq import ArqRedis
from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal
from app.core.redis import acquire_dm_rate_slot, get_redis, publish_inbox_event
from app.models.comment import CommentEvent
from app.models.flow import Flow, FlowRun
from app.models.knowledge import KnowledgeDoc
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services import ticket_ai
from app.services.alerts import send_alert
from app.services.audit import prune as prune_audit
from app.services.bot import guidance, ig_buttons, ticket_flow
from app.services.bot.citations import strip_citations
from app.services.bot.crawler import sync_source
from app.services.bot.engine import answer
from app.services.bot.ingest import embed_pending_items, ingest_document
from app.services.bot.misses import suggest_answer
from app.services.bot.respond import run_bot
from app.services.comment_sync import sync_missed_comments
from app.services.comments import handle_comment
from app.services.conversations import (
    lock_lead,
    mark_receipt,
    publish_status,
    reopen_on_message,
    wake_snoozed,
)
from app.services.email import email_configured
from app.services.flow.chat import continue_flow, run_chat_flows
from app.services.flow.engine import (
    ScheduleDelayFn,
    execute_from_node,
    find_choice_target,
    start_flow_for_lead,
)
from app.services.flow.history import Trail, node_of, prune
from app.services.flow.matcher import match_dm_flow
from app.services.flow.talk import close_questions, find_answer, set_waiting, suggest_text
from app.services.help_center import help_doc_ids, sync_article_to_bot
from app.services.media import contact_photo
from app.services.media.cleanup import delete_unused_media
from app.services.meta.client import (
    MetaAPIError,
    fetch_profile,
    refresh_long_lived_token,
)
from app.services.meta.parser import (
    ParsedRead,
    parse_comments,
    parse_messages,
    parse_postbacks,
    parse_reads,
)
from app.services.reply_email import email_missed_replies
from app.services.tickets import close_resolved, on_customer_message
from app.services.tickets import publish as publish_ticket

logger = logging.getLogger(__name__)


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
    # An unreadable key (SESSION_SECRET was changed) counts as not connected.
    return [p for p in rows.all() if p.ig_token]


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
    target = find_choice_target(flow_obj, node_id, port_id)
    if target is None:
        return False
    (await Trail.open(db, flow_obj, lead)).add(node_of(flow_obj, node_id), "They tapped a button")
    await execute_from_node(
        db=db,
        flow=flow_obj,
        lead=lead,
        start_node_id=target,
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
        reopened = ev.kind == "inbound" and reopen_on_message(lead, ev.at_ms)
        # A tapped ticket chip (rate, reopen, yes/no) is not a new message about the problem.
        tap = ig_buttons.parse(ev.quick_reply_payload) if ev.kind == "inbound" else None
        ticket_changed = (
            await on_customer_message(db, project.id, ev.lead_id, ev.at_ms)
            if ev.kind == "inbound" and tap is None
            else None
        )

        if ev.kind == "inbound":
            await lock_lead(db, lead)
            meta = dict(lead.metadata_json or {})
            if not meta.get("entry_source"):
                if ev.is_story_reply:
                    entry_src: dict[str, Any] = {
                        "type": "ig_story_reply",
                        "label": "IG Story Reply",
                    }
                    if ev.story_url:
                        entry_src["story_url"] = ev.story_url
                elif ev.is_story_mention:
                    entry_src = {
                        "type": "ig_story_mention",
                        "label": "IG Story Mention",
                    }
                    if ev.story_url:
                        entry_src["story_url"] = ev.story_url
                else:
                    entry_src = {"type": "ig_dm", "label": "Instagram DM"}
                meta["entry_source"] = entry_src
                lead.metadata_json = meta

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
        if reopened:
            await publish_status(lead)
        if ticket_changed is not None:
            await publish_ticket(ticket_changed)

        if ev.kind != "inbound" or not token or not ig_user_id or lead.status != "active":
            continue

        if tap is not None:
            await ticket_flow.handle_instagram_tap(db, project, lead, tap, now_ms)
            continue
        if await ticket_flow.form_answer(db, project, lead, ev.text, now_ms):
            continue  # the bot is asking for ticket details (email, phone, video link)

        qr_payload = ev.quick_reply_payload or ""
        if qr_payload.startswith("FLOW:") and await _continue_from_button(
            db, project, lead, qr_payload, schedule_delay
        ):
            continue
        if await continue_flow(db, project, lead, ev.text, now_ms, schedule_delay):
            continue  # it answered a question an automation asked

        matched_dm = match_dm_flow(
            flows,
            ev.text,
            is_new_lead=is_new,
            is_story_reply=ev.is_story_reply,
            is_story_mention=ev.is_story_mention,
        )
        if matched_dm is not None:
            cur_src = (lead.metadata_json or {}).get("entry_source") or {}
            if cur_src.get("type") == "ig_dm":
                await lock_lead(db, lead)  # released by the commit below, before any DM is sent
                meta = dict(lead.metadata_json or {})
                if matched_dm.trigger_type == "dm_keyword":
                    refined: dict[str, Any] = {
                        "type": "ig_dm_keyword",
                        "label": "DM Keyword Trigger",
                        "flow_name": matched_dm.name,
                    }
                    if matched_dm.keyword:
                        refined["keyword"] = matched_dm.keyword
                elif matched_dm.trigger_type == "welcome":
                    refined = {
                        "type": "ig_welcome",
                        "label": "IG Welcome Flow",
                        "flow_name": matched_dm.name,
                    }
                else:
                    refined = {
                        "type": "ig_dm",
                        "label": "Instagram DM",
                        "flow_name": matched_dm.name,
                    }
                meta["entry_source"] = refined
                lead.metadata_json = meta
                await db.commit()
            await start_flow_for_lead(
                db=db,
                flow=matched_dm,
                lead=lead,
                token=token,
                ig_user_id=ig_user_id,
                schedule_delay=schedule_delay,
            )
        else:
            # Automations that work on every chat channel, then the project's knowledge bot.
            answered = False
            for trigger in ("first_message", "message_contains") if is_new else (
                "message_contains",
            ):
                answered = answered or await run_chat_flows(
                    db, project, lead, trigger=trigger, text=ev.text, now_ms=now_ms,
                    schedule_delay=schedule_delay,
                )
            if not answered:
                await run_bot(db, project, lead, ev.text, now_ms)

    # 3. Button postbacks
    for pb in parse_postbacks(entry_payload, now_ms):
        if not pb.payload.startswith("FLOW:"):
            continue
        lead = await db.scalar(
            select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == pb.lead_id)
        )
        if lead is not None:
            await _continue_from_button(db, project, lead, pb.payload, schedule_delay)

    # 4. Read receipts: blue ticks in the Inbox. Instagram reports reads, not deliveries.
    for rd in parse_reads(entry_payload):
        await _apply_read(db, project, rd)


async def _apply_read(db: AsyncSession, project: Project, rd: ParsedRead) -> None:
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == rd.lead_id)
    )
    if lead is None:
        return
    at = 0
    if rd.mid:  # Instagram: the message they read, and everything before it
        msg = await db.scalar(
            select(Message).where(Message.project_id == project.id, Message.mid == rd.mid)
        )
        if msg is not None and msg.subscriber_id == lead.subscriber_id and msg.role != "lead":
            at = int(msg.created_at_ms)
    if not at:  # Messenger's watermark, or a message we don't have: when they read
        at = rd.watermark_ms or rd.at_ms
    await mark_receipt(db, project.id, lead, at, seen=True)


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
            # Last, so looking up a photo never delays a reply.
            project_id, token = project.id, project.ig_token
            for sender in {
                ev.lead_id for ev in parse_messages(entry_payload, now_ms) if ev.kind == "inbound"
            }:
                await _refresh_instagram_photo(db, project_id, token, sender)


async def _refresh_instagram_photo(
    db: AsyncSession, project_id: int, token: str | None, subscriber_id: str
) -> None:
    """Keep the sender's Instagram photo current: looked up at most once a day per person."""
    if not token:
        return
    try:
        first_today = await get_redis().set(
            f"instaflow:{project_id}:photo:{subscriber_id}", "1", nx=True, ex=86_400
        )
        if not first_today:
            return
        lead = await db.scalar(
            select(Lead).where(Lead.project_id == project_id, Lead.subscriber_id == subscriber_id)
        )
        profile = await fetch_profile(token, subscriber_id) if lead else None
        if lead is not None and profile is not None and profile.profile_pic:
            await contact_photo.save_contact_photo(
                db, project_id, lead, profile.profile_pic, contact_photo.INSTAGRAM_HOSTS
            )
    except Exception:  # noqa: BLE001 - a photo must never fail (and repeat) the message's job
        await db.rollback()
        logger.exception("Refreshing an Instagram photo failed (project %s)", project_id)


async def run_delayed_flow(ctx: dict[str, Any], flow_run_id: int) -> None:
    """Resume a scheduled FlowRun after a Smart Delay Node expires."""
    async with AsyncSessionLocal() as db:
        # Claim it first: the timer and the every-15-seconds check may both get here.
        claimed = await db.execute(
            update(FlowRun)
            .where(FlowRun.id == flow_run_id, FlowRun.status == "scheduled")
            .values(status="done")
        )
        await db.commit()
        if not claimed.rowcount:
            return
        run = await db.scalar(select(FlowRun).where(FlowRun.id == flow_run_id))
        if run is None:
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

        if (
            not flow
            or not project
            or not lead
            or (lead.channel == "instagram" and not (project.ig_token and project.ig_user_id))
        ):
            run.status = "cancelled"
            await db.commit()
            return

        waiting = (lead.metadata_json or {}).get("flow_wait")
        if isinstance(waiting, dict) and waiting.get("run_id") == run.id:
            (await Trail.open(db, flow, lead)).add(
                node_of(flow, str(waiting.get("node_id"))), "No answer in time"
            )
            await set_waiting(db, lead, None)  # no answer came in time
        waited = run.run_at_ms > run.created_at_ms
        subscriber_id, started_ms = lead.subscriber_id, int(time.time() * 1000)
        await execute_from_node(
            db=db,
            flow=flow,
            lead=lead,
            start_node_id=run.next_node_id,
            token=project.ig_token,
            ig_user_id=project.ig_user_id,
            schedule_delay=_scheduler(ctx),
            in_worker=True,
        )
        # Website visitors have usually left by now: what they don't read soon goes to their email.
        pool: ArqRedis | None = ctx.get("redis")
        if waited and pool is not None and lead.channel == "web" and lead.email:
            if email_configured():
                await pool.enqueue_job(
                    "email_missed_replies_job",
                    project.id,
                    subscriber_id,
                    (started_ms, int(time.time() * 1000)),
                    _defer_by=get_settings().REPLY_EMAIL_DELAY_SECONDS,
                )


FLOW_RUN_MAX_LATE_MS = 24 * 60 * 60 * 1000


async def prune_flow_history(ctx: dict[str, Any]) -> None:
    """Cron: forget automation runs older than 30 days."""
    async with AsyncSessionLocal() as db:
        await prune(db)
        await prune_audit(db, int(time.time() * 1000))


async def run_due_flows(ctx: dict[str, Any]) -> None:
    """Cron: continue automations whose Wait is over. Chat automations rely on this, and it
    also picks up timers lost in a restart. Anything more than a day late is dropped: a
    follow-up that old would only confuse people."""
    now_ms = int(time.time() * 1000)
    async with AsyncSessionLocal() as db:
        await db.execute(
            update(FlowRun)
            .where(
                FlowRun.status == "scheduled",
                FlowRun.run_at_ms < now_ms - FLOW_RUN_MAX_LATE_MS,
            )
            .values(status="cancelled")
        )
        await db.commit()
        due = (
            await db.scalars(
                select(FlowRun.id)
                .where(FlowRun.status == "scheduled", FlowRun.run_at_ms <= now_ms)
                .order_by(FlowRun.run_at_ms)
                .limit(100)
            )
        ).all()
    for run_id in due:
        try:
            await run_delayed_flow(ctx, run_id)
        except Exception:  # noqa: BLE001 - one broken automation must not stop the others
            logger.exception("Continuing an automation failed (run %s)", run_id)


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
                    f"HelpAssist couldn't renew the Instagram access token for project "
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


async def _fail_unfinished_docs(doc_id: int, message: str) -> None:
    """Mark a document (and a site's pages) that a crashed or timed-out job left half done
    as failed, so the Knowledge page stops showing "processing" forever."""
    async with AsyncSessionLocal() as db:
        await db.execute(
            update(KnowledgeDoc)
            .where(
                or_(KnowledgeDoc.id == doc_id, KnowledgeDoc.site_id == doc_id),
                KnowledgeDoc.status == "processing",
            )
            .values(status="failed", error=message, content=None)
        )
        await db.commit()


async def ingest_document_job(ctx: dict[str, Any], doc_id: int) -> None:
    """Extract, chunk and embed an uploaded knowledge document."""
    try:
        async with AsyncSessionLocal() as db:
            await ingest_document(db, doc_id)
    except asyncio.CancelledError:  # ran past its time limit
        await asyncio.shield(
            _fail_unfinished_docs(doc_id, "Reading this file took too long. Try a smaller file.")
        )
        raise
    except Exception:
        logger.exception("reading knowledge document %s failed", doc_id)
        await _fail_unfinished_docs(
            doc_id, "Something went wrong reading this file. Try uploading it again."
        )


async def sync_url_doc_job(ctx: dict[str, Any], doc_id: int) -> None:
    """Fetch, diff-check, chunk and embed a URL source (for a whole site: all its pages)."""
    try:
        async with AsyncSessionLocal() as db:
            await sync_source(db, doc_id)
    except asyncio.CancelledError:
        await asyncio.shield(
            _fail_unfinished_docs(doc_id, "Reading this site took too long. Try a smaller link.")
        )
        raise
    except Exception:
        logger.exception("syncing knowledge link %s failed", doc_id)
        await _fail_unfinished_docs(doc_id, "Something went wrong reading this link. Try Sync.")


async def sync_help_article_job(ctx: dict[str, Any], article_id: int) -> None:
    """Give the chatbot the published text of a Help Center article."""
    async with AsyncSessionLocal() as db:
        await sync_article_to_bot(db, article_id)


async def import_help_job(
    ctx: dict[str, Any],
    project_id: int,
    urls: list[str],
    collection_id: int | None,
    publish: bool,
    author: str,
) -> None:
    """Copy pages from another help website into the Help Center."""
    from app.services import help_import

    async def to_bot(article_id: int) -> None:
        async with AsyncSessionLocal() as bot_db:
            await sync_article_to_bot(bot_db, article_id)

    async with AsyncSessionLocal() as db:
        await help_import.import_pages(
            db, project_id, urls, collection_id, publish, author, on_published=to_bot
        )


async def sync_all_url_docs(ctx: dict[str, Any]) -> None:
    """Daily cron: refresh any URL knowledge sources whose content has changed."""
    async with AsyncSessionLocal() as db:
        stmt = select(KnowledgeDoc.id).where(
            KnowledgeDoc.source_url.is_not(None),
            KnowledgeDoc.site_id.is_(None),  # a site's pages are refreshed with the site
        )
        # Help Center articles live here already; they update when published, not by crawling.
        skip = await help_doc_ids(db)
        doc_ids = [d for d in (await db.scalars(stmt)).all() if d not in skip]
    for doc_id in doc_ids:
        async with AsyncSessionLocal() as db:
            await sync_source(db, doc_id)


async def embed_knowledge_job(ctx: dict[str, Any], project_id: int) -> int:
    """Embed Q&A pairs added or edited in the dashboard."""
    async with AsyncSessionLocal() as db:
        return await embed_pending_items(db, project_id)


async def test_bot_answer(ctx: dict[str, Any], project_id: int, question: str) -> dict[str, Any]:
    """Dry-run the bot for the dashboard's "Test the bot" box. Sends and records nothing."""
    async with AsyncSessionLocal() as db:
        await embed_pending_items(db, project_id)
        project = await db.scalar(select(Project).where(Project.id == project_id))
        if project is None:
            return {"kind": "error", "text": "Project not found", "score": 0.0, "matches": []}
        reply = await answer(db, project, [{"role": "lead", "text": question}], question)
    if reply is None:
        return {
            "kind": "silent",
            "source": "none",
            "text": "",
            "score": 0.0,
            "matches": [],
        }
    return {
        "kind": reply.kind,
        "source": reply.source,
        "text": strip_citations(reply.text),
        "score": round(reply.score, 3),
        "matches": [
            {
                "kind": m.entry.kind,
                "question": m.entry.question,
                "text": m.entry.answer[:300],
                "score": round(m.score, 3),
            }
            for m in reply.matches
        ],
    }


async def test_flow_answer(
    ctx: dict[str, Any], project_id: int, question: str, use_ai: bool
) -> dict[str, Any]:
    """What "Answer from Knowledge" would say, for the automation editor's Test. Sends and
    records nothing."""
    async with AsyncSessionLocal() as db:
        await embed_pending_items(db, project_id)
        project = await db.scalar(select(Project).where(Project.id == project_id))
        if project is None or not question.strip():
            return {"outcome": "missing"}
        reply = await find_answer(db, project, question, use_ai)
        if reply is not None and reply.kind == "answer":
            return {"outcome": "answered", "text": strip_citations(reply.text)}
        options = close_questions(project, reply)
    if options:
        return {"outcome": "suggested", "text": suggest_text(options), "options": options}
    return {"outcome": "missing"}


async def widget_bot_reply(
    ctx: dict[str, Any], project_id: int, subscriber_id: str, text: str, now_ms: int
) -> None:
    """Let the project's bot answer a website visitor's (or WhatsApp contact's) message.

    Replies in one chat run one at a time: two quick messages must not both see "not handed
    off yet" and send the hand-over line twice (WhatsApp replies take several seconds).
    """
    lock = get_redis().lock(
        f"instaflow:{project_id}:botreply:{subscriber_id}", timeout=120, blocking_timeout=110
    )
    async with lock:
        async with AsyncSessionLocal() as db:
            project = await db.scalar(select(Project).where(Project.id == project_id))
            lead = await db.scalar(
                select(Lead).where(
                    Lead.project_id == project_id, Lead.subscriber_id == subscriber_id
                )
            )
            # The visitor ended the chat right after asking: they have left, so stay quiet.
            ended = lead is not None and (lead.metadata_json or {}).get("visitor_ended_at")
            if ended and lead.conversation_status == "closed" and ended >= now_ms:
                return
            if project is not None and lead is not None:
                await run_bot(db, project, lead, text, now_ms)


async def email_missed_replies_job(
    ctx: dict[str, Any],
    project_id: int,
    subscriber_id: str,
    follow_up: tuple[int, int] | None = None,
) -> None:
    """Email a website visitor the teammate replies and automation follow-ups they missed."""
    async with AsyncSessionLocal() as db:
        project = await db.scalar(select(Project).where(Project.id == project_id))
        lead = await db.scalar(
            select(Lead).where(Lead.project_id == project_id, Lead.subscriber_id == subscriber_id)
        )
        if project is not None and lead is not None:
            await email_missed_replies(db, project, lead, follow_up=follow_up)


async def close_resolved_tickets(ctx: dict[str, Any]) -> None:
    """Cron: close tickets that stayed resolved for 3 days without a reply."""
    async with AsyncSessionLocal() as db:
        await close_resolved(db, int(time.time() * 1000))


async def wake_snoozed_conversations(ctx: dict[str, Any]) -> None:
    """Cron: bring snoozed conversations back to Open when their time is up."""
    async with AsyncSessionLocal() as db:
        await wake_snoozed(db, int(time.time() * 1000))


async def send_scheduled_replies(ctx: dict[str, Any]) -> None:
    """Cron: send email replies a teammate scheduled for now or earlier ("Schedule send")."""
    from app.api.routes.inbox_scheduled import send_due_replies

    async with AsyncSessionLocal() as db:
        await send_due_replies(db, int(time.time() * 1000))


async def route_chats(ctx: dict[str, Any]) -> None:
    """Cron: round-robin assign waiting chats and alert on overdue ones (opt-in per project)."""
    from app.services.chat_routing import run_chat_routing

    async with AsyncSessionLocal() as db:
        await run_chat_routing(db, int(time.time() * 1000))


async def suggest_answer_job(ctx: dict[str, Any], project_id: int, question: str) -> dict[str, Any]:
    """Draft an answer for an unanswered question from the project's knowledge."""
    async with AsyncSessionLocal() as db:
        project = await db.scalar(select(Project).where(Project.id == project_id))
        if project is None:
            return {"status": "error"}
        return await suggest_answer(db, project, question)


async def check_guidance_job(ctx: dict[str, Any], project_id: int, text: str) -> dict[str, Any]:
    """Does a new guidance rule state a fact the project's knowledge contradicts?"""
    async with AsyncSessionLocal() as db:
        await embed_pending_items(db, project_id)
        project = await db.scalar(select(Project).where(Project.id == project_id))
        if project is None:
            return {"status": "error", "message": "", "source": ""}
        return await guidance.check_rule(db, project, text)


async def batch_test_job(ctx: dict[str, Any], project_id: int, batch_id: str) -> None:
    """Run the Knowledge page's "Test many questions" list through the bot (sends nothing)."""
    async with AsyncSessionLocal() as db:
        await embed_pending_items(db, project_id)
        await guidance.run_batch(db, project_id, batch_id)


async def analyze_tickets(ctx: dict[str, Any]) -> None:
    """Cron: fingerprint and categorise new tickets, refresh AI summaries (Phase C)."""
    async with AsyncSessionLocal() as db:
        try:
            await ticket_ai.analyze_pending(db, int(time.time() * 1000))
        except RuntimeError as exc:  # e.g. the embedding model isn't in this image
            logger.warning("analyze_tickets skipped: %s", exc)


async def suggest_reply_job(
    ctx: dict[str, Any], project_id: int, subscriber_id: str
) -> dict[str, Any]:
    """Draft a reply for the Inbox from the project's knowledge (Phase C)."""
    async with AsyncSessionLocal() as db:
        project = await db.scalar(select(Project).where(Project.id == project_id))
        if project is None:
            return {"status": "error"}
        return await ticket_ai.suggest_reply(db, project, subscriber_id)


async def tell_ticket_customers_job(
    ctx: dict[str, Any], project_id: int, changes: list[tuple[int, str]], status: str, at_ms: int
) -> int:
    """Several tickets were resolved or reopened together: tell each customer in turn."""
    async with AsyncSessionLocal() as db:
        project = await db.scalar(select(Project).where(Project.id == project_id))
        if project is None:
            return 0
        return await ticket_flow.tell_customers(db, project, changes, status, at_ms)


async def delete_media_job(ctx: dict[str, Any], urls: list[str]) -> int:
    """Delete a deleted chat's / project's files from Cloudinary, if nothing still uses them."""
    async with AsyncSessionLocal() as db:
        return await delete_unused_media(db, urls)


async def refresh_gravatar_photos(ctx: dict[str, Any]) -> None:
    """Cron: photos for contacts known only by email (website chats, tickets, emails)."""
    from app.services.media.gravatar import refresh_gravatars

    async with AsyncSessionLocal() as db:
        await refresh_gravatars(db)


async def check_mailboxes(ctx: dict[str, Any]) -> None:
    """Cron: import new emails from every connected support mailbox."""
    from app.core.redis import get_redis
    from app.services.email_inbox import check_mailbox

    redis = get_redis()
    # A slow mailbox can take longer than a minute: never check the same one twice at once.
    if not await redis.set("instaflow:email:check-lock", "1", nx=True, ex=240):
        return
    try:
        async with AsyncSessionLocal() as db:
            projects = (
                await db.scalars(select(Project).where(Project.email_address.is_not(None)))
            ).all()
            for project in projects:
                try:
                    await check_mailbox(db, project)
                except Exception:  # noqa: BLE001 - one mailbox must not stop the others
                    await db.rollback()
                    logger.exception("Checking mailbox failed (project %s)", project.id)
    finally:
        await redis.delete("instaflow:email:check-lock")

