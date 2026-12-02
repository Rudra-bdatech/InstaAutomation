"""Run the project's bot on an inbound message and deliver its reply on the lead's channel."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import acquire_dm_rate_slot, publish_inbox_event
from app.models.knowledge import BotMiss
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services.alerts import record_send_failure
from app.services.bot.engine import answer
from app.services.flow.engine import is_within_24h_window
from app.services.meta.client import MetaAPIError, send_dm

BOT_PAUSE_MS = 24 * 60 * 60 * 1000
HISTORY_MESSAGES = 10


async def _history(db: AsyncSession, project: Project, lead: Lead) -> list[dict[str, str]]:
    recent = (
        await db.scalars(
            select(Message)
            .where(Message.project_id == project.id, Message.subscriber_id == lead.subscriber_id)
            .order_by(Message.id.desc())
            .limit(HISTORY_MESSAGES)
        )
    ).all()
    return [{"role": m.role, "text": m.text or ""} for m in reversed(recent)]


async def deliver_bot_message(
    db: AsyncSession, project: Project, lead: Lead, text: str, now_ms: int
) -> bool:
    """Send `text` to the lead (Instagram DM, or the website widget) and log it in the inbox."""
    mid: str | None = None
    if lead.channel == "instagram":
        if not project.ig_token or not project.ig_user_id:
            return False
        if not await acquire_dm_rate_slot(project.id, get_settings().HOURLY_DM_LIMIT):
            return False
        try:
            mid = await send_dm(project.ig_token, project.ig_user_id, lead.subscriber_id, text)
        except MetaAPIError as exc:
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
            await record_send_failure(str(exc), project.name)
            return False

    db.add(
        Message(
            project_id=project.id,
            subscriber_id=lead.subscriber_id,
            role="bot",
            text=text,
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
        {"role": "bot", "text": text, "mid": mid, "created_at_ms": now_ms},
    )
    return True


async def run_bot(db: AsyncSession, project: Project, lead: Lead, text: str, now_ms: int) -> None:
    """Answer an inbound message that no keyword flow handled, if the project's bot is on."""
    if not project.ai_enabled:
        return
    # A human replied recently: stay out of their conversation for 24h.
    if lead.bot_paused_at:
        if now_ms - lead.bot_paused_at < BOT_PAUSE_MS:
            return
        lead.bot_paused_at = None
        await db.commit()
    if lead.channel == "instagram" and (
        not project.ig_connected or not is_within_24h_window(lead, now_ms)
    ):
        return

    reply = await answer(db, project, await _history(db, project, lead), text)
    if reply is None:
        return
    if reply.kind == "handoff":
        db.add(
            BotMiss(
                project_id=project.id,
                question=text[:2000],
                best_score=reply.score,
                channel=lead.channel,
                created_at_ms=now_ms,
            )
        )
        already_handed_off = lead.needs_human
        lead.needs_human = True
        await db.commit()
        if already_handed_off:
            return  # The visitor already got the hand-off message; don't repeat it.
    await deliver_bot_message(db, project, lead, reply.text, now_ms)
