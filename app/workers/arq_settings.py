"""ARQ Worker configuration connecting to Coolify Redis."""

from typing import ClassVar

from arq import func
from arq.connections import RedisSettings
from arq.cron import cron

from app.core.config import get_settings
from app.workers.tasks import (
    analyze_tickets,
    backfill_missed_comments,
    batch_test_job,
    check_guidance_job,
    check_mailboxes,
    close_resolved_tickets,
    delete_media_job,
    drain_queued_comments,
    email_missed_replies_job,
    embed_knowledge_job,
    import_help_job,
    ingest_document_job,
    process_webhook_payload,
    prune_flow_history,
    refresh_gravatar_photos,
    refresh_meta_tokens,
    route_chats,
    run_delayed_flow,
    run_due_flows,
    send_scheduled_replies,
    suggest_answer_job,
    suggest_reply_job,
    sync_help_article_job,
    sync_url_doc_job,
    tell_ticket_customers_job,
    test_bot_answer,
    test_flow_answer,
    wake_snoozed_conversations,
    widget_bot_reply,
)


def get_redis_settings() -> RedisSettings:
    """Parse REDIS_URL into ARQ RedisSettings."""
    return RedisSettings.from_dsn(get_settings().REDIS_URL)


class WorkerSettings:
    """ARQ worker entrypoint (`arq app.workers.arq_settings.WorkerSettings`)."""

    functions: ClassVar[list[object]] = [
        process_webhook_payload,
        run_delayed_flow,
        embed_knowledge_job,
        test_bot_answer,
        test_flow_answer,
        suggest_answer_job,
        check_guidance_job,
        # Up to 30 questions, paced for Gemini's free tier.
        func(batch_test_job, timeout=900),
        suggest_reply_job,
        # Up to 200 customers, one after another (WhatsApp takes seconds each).
        func(tell_ticket_customers_job, timeout=3600),
        # Waits its turn behind the chat's previous reply (WhatsApp sends take seconds).
        func(widget_bot_reply, timeout=240),
        email_missed_replies_job,
        func(delete_media_job, timeout=300),
        # Embedding a long document on CPU can take minutes.
        func(ingest_document_job, timeout=600),
        func(sync_url_doc_job, timeout=1800),  # a whole help site: up to 100 pages
        func(sync_help_article_job, timeout=300),
        func(import_help_job, timeout=3600),  # up to 100 pages, each fetched and saved
    ]
    cron_jobs: ClassVar[list[object]] = [
        cron(refresh_meta_tokens, hour=3, minute=0),
        cron(prune_flow_history, hour=3, minute=30),
        cron(run_due_flows, second={5, 20, 35, 50}, timeout=240),
        cron(drain_queued_comments, minute={i for i in range(60)}),
        cron(backfill_missed_comments, minute=set(range(0, 60, 3))),
        cron(wake_snoozed_conversations, minute=set(range(60))),
        cron(route_chats, minute=set(range(60))),
        cron(send_scheduled_replies, minute=set(range(60)), timeout=240),
        cron(check_mailboxes, minute=set(range(60)), timeout=240),
        cron(refresh_gravatar_photos, minute=set(range(60)), timeout=240),
        cron(close_resolved_tickets, minute={0, 15, 30, 45}),
        cron(analyze_tickets, minute=set(range(60)), timeout=300),
    ]
    redis_settings: ClassVar[RedisSettings] = get_redis_settings()
    max_jobs: int = 50
    job_timeout: int = 60
    health_check_interval: int = 60
