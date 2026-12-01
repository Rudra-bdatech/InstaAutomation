"""Missed-comment backfill.

Instagram's comments webhook sometimes drops events, and a lost keyword comment is a lost DM.
Every few minutes this reads the newest comments on the posts our comment flows listen to and
sends any we haven't seen through the same handler as the webhook. Comments are stored by ID,
so one the webhook (or an earlier pass) already handled is skipped.

Adapted from FewChat's src/comment_sync.ts (MIT).
"""

import logging
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.flow import Flow
from app.models.setting import AppSetting, ErrorLog
from app.services.alerts import send_alert
from app.services.comments import handle_comment
from app.services.flow.engine import ScheduleDelayFn
from app.services.meta.client import MetaAPIError, list_media_comments, list_recent_media_ids
from app.services.meta.parser import ParsedComment

logger = logging.getLogger(__name__)

WATERMARK_KEY = "comments_watermark"
OVERLAP_MS = 10 * 60_000  # re-read a little behind the watermark: Instagram's clock and ours differ
RECENT_POSTS = 10  # "every post" flows: the newest posts are where comments land
MAX_PAGES = 10  # 50 comments a page; a viral post can collect hundreds in minutes
ALERT_THRESHOLD = 3


def parse_graph_timestamp(value: str | None) -> int | None:
    """Parse a Graph API timestamp like '2026-12-01T10:00:00+0000' into epoch ms."""
    if not value:
        return None
    try:
        return int(datetime.strptime(value, "%Y-%m-%dT%H:%M:%S%z").timestamp() * 1000)
    except ValueError:
        return None


async def _get_setting(db: AsyncSession, key: str) -> str | None:
    row = await db.scalar(select(AppSetting).where(AppSetting.key == key))
    return row.value if row else None


async def _set_setting(db: AsyncSession, key: str, value: str) -> None:
    row = await db.scalar(select(AppSetting).where(AppSetting.key == key))
    if row is None:
        db.add(AppSetting(key=key, value=value))
    else:
        row.value = value
    await db.commit()


async def sync_missed_comments(
    db: AsyncSession,
    now_ms: int,
    schedule_delay: ScheduleDelayFn | None = None,
) -> int:
    """Handle comments the webhook never delivered. Returns how many were newly handled."""
    token = await _get_setting(db, "ig_token")
    ig_user_id = await _get_setting(db, "ig_user_id")
    if not token or not ig_user_id:
        return 0

    # First run: start from now, so comments from before InstaFlow was watching are never DMed late.
    since = int(await _get_setting(db, WATERMARK_KEY) or 0)
    if not since:
        await _set_setting(db, WATERMARK_KEY, str(now_ms))
        return 0

    flows = list((await db.scalars(select(Flow))).all())
    comment_flows = [
        f for f in flows if f.enabled and f.status == "published" and f.trigger_type == "comment"
    ]
    if not comment_flows:
        await _set_setting(db, WATERMARK_KEY, str(now_ms))
        return 0

    own_handle = (await _get_setting(db, "ig_handle") or "").lower()
    settings = get_settings()
    read_from = since - OVERLAP_MS
    newest = since
    handled = 0

    try:
        media_ids = list(dict.fromkeys(f.media_id for f in comment_flows if f.media_id))
        if any(f.media_id is None for f in comment_flows):
            for media_id in await list_recent_media_ids(token, ig_user_id, RECENT_POSTS):
                if media_id not in media_ids:
                    media_ids.append(media_id)

        for media_id in media_ids:
            after: str | None = None
            for _ in range(MAX_PAGES):
                comments, after = await list_media_comments(token, media_id, after=after)
                reached_older = False
                for mc in comments:
                    at_ms = parse_graph_timestamp(mc.timestamp)
                    if at_ms is None or at_ms < read_from:
                        reached_older = True
                        continue
                    newest = max(newest, at_ms)
                    if not mc.from_id or not mc.text:
                        continue
                    # Skip our own public replies
                    if mc.from_id == ig_user_id or (
                        own_handle and (mc.from_username or "").lower() == own_handle
                    ):
                        continue
                    status = await handle_comment(
                        db,
                        ParsedComment(
                            comment_id=mc.comment_id,
                            subscriber_id=mc.from_id,
                            username=mc.from_username,
                            media_id=media_id,
                            text=mc.text,
                            created_at_ms=at_ms,
                        ),
                        flows=flows,
                        token=token,
                        ig_user_id=ig_user_id,
                        hourly_dm_limit=settings.HOURLY_DM_LIMIT,
                        now_ms=now_ms,
                        schedule_delay=schedule_delay,
                    )
                    if status is not None:
                        handled += 1
                if reached_older or not after:
                    break
    except MetaAPIError as exc:
        # Keep the old watermark so the next pass re-reads this window.
        logger.warning("comment backfill stopped: %s", exc)
        db.add(ErrorLog(kind="comment_sync", ref=None, detail=str(exc), created_at_ms=now_ms))
        await db.commit()
        if exc.status_code != 429:  # rate limits clear by themselves; anything else needs a look
            await send_alert(
                "comment_sync_error",
                "Comment backfill failing",
                f"Couldn't read comments from Instagram: {str(exc)[:300]}",
            )
        return handled

    await _set_setting(db, WATERMARK_KEY, str(newest))
    if handled:
        logger.info("comment backfill: handled %d comments the webhook missed", handled)
    if handled >= ALERT_THRESHOLD:
        db.add(
            ErrorLog(
                kind="missed_comments",
                ref=None,
                detail=(
                    f"Webhook missed {handled} comments. The backfill caught and answered them, "
                    "but Instagram's comment webhook is dropping events. Check the Meta app's "
                    "webhook subscription."
                ),
                created_at_ms=now_ms,
            )
        )
        await db.commit()
        await send_alert(
            "missed_comments",
            "Webhook is dropping comments",
            f"The backfill caught and answered {handled} comments Instagram's webhook missed. "
            "Check the comments subscription in your Meta app's webhook settings.",
        )
    return handled
