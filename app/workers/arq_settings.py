"""ARQ Worker configuration connecting to Coolify Redis."""

from typing import ClassVar

from arq.connections import RedisSettings
from arq.cron import cron

from app.core.config import get_settings
from app.workers.tasks import (
    backfill_missed_comments,
    drain_queued_comments,
    process_webhook_payload,
    refresh_meta_tokens,
    run_delayed_flow,
)


def get_redis_settings() -> RedisSettings:
    """Parse REDIS_URL into ARQ RedisSettings."""
    return RedisSettings.from_dsn(get_settings().REDIS_URL)


class WorkerSettings:
    """ARQ worker entrypoint (`arq app.workers.arq_settings.WorkerSettings`)."""

    functions: ClassVar[list[object]] = [
        process_webhook_payload,
        run_delayed_flow,
    ]
    cron_jobs: ClassVar[list[object]] = [
        cron(refresh_meta_tokens, hour=3, minute=0),
        cron(drain_queued_comments, minute={i for i in range(60)}),
        cron(backfill_missed_comments, minute=set(range(0, 60, 3))),
    ]
    redis_settings: ClassVar[RedisSettings] = get_redis_settings()
    max_jobs: int = 50
    job_timeout: int = 60
    health_check_interval: int = 60
