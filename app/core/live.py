"""Live news for one person's open tabs, whichever project they are looking at.

`/ws/inbox` streams one project's chats. This carries the rest: a new bell entry in any project,
changed access, a renamed project. Each item only names what changed; the browser then asks the
normal API, which decides what that person may see.
"""

import asyncio
import json
import logging
from collections.abc import Iterable
from typing import Any

from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.core.redis import get_redis

logger = logging.getLogger(__name__)

LIVE_CHANNEL = "instaflow:live"
_WAITING = "live_news"
_tasks: set[asyncio.Task[None]] = set()  # keeps a running task from being thrown away


async def publish_live(kind: str, usernames: Iterable[str] | None = None) -> None:
    """Tell these people's open tabs (None: everyone's). Never raises: it's only a nudge."""
    to = None if usernames is None else sorted(usernames)
    try:
        await get_redis().publish(LIVE_CHANNEL, json.dumps({"type": kind, "to": to}))
    except Exception as exc:  # noqa: BLE001 - the page also catches up by itself
        logger.debug("Live news skipped: %s", exc)


def tell_after_commit(
    db: AsyncSession | Session, kind: str, usernames: Iterable[str] | None = None
) -> None:
    """Send the news once this session's changes are saved (nothing goes out on a rollback)."""
    waiting: dict[str, set[str] | None] = db.info.setdefault(_WAITING, {})
    if usernames is None:
        waiting[kind] = None
        return
    known = waiting.setdefault(kind, set())
    if known is not None:
        known.update(usernames)


@event.listens_for(Session, "after_commit")
def _send(session: Session) -> None:
    waiting: dict[str, Any] | None = session.info.pop(_WAITING, None)
    if not waiting:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    for kind, usernames in waiting.items():
        task = loop.create_task(publish_live(kind, usernames))
        _tasks.add(task)
        task.add_done_callback(_tasks.discard)


@event.listens_for(Session, "after_rollback")
def _forget(session: Session) -> None:
    session.info.pop(_WAITING, None)
