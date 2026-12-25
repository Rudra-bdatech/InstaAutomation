"""Run the project's bot on an inbound message and deliver its reply on the lead's channel."""

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import acquire_dm_rate_slot, publish_inbox_event
from app.models.knowledge import BotReplyLog
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services.alerts import record_send_failure
from app.services.bot.citations import cite, strip_citations
from app.services.bot.engine import BotReply, answer
from app.services.bot.ig_buttons import chips_for
from app.services.bot.misses import new_miss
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


def _reply_log(project: Project, lead: Lead, reply: BotReply, now_ms: int) -> BotReplyLog:
    qa_ids: list[int] = []
    doc_ids: list[int] = []
    for m in reply.used:
        if m.entry.kind == "qa":
            if m.entry.item_id not in qa_ids:
                qa_ids.append(m.entry.item_id)
        elif m.entry.doc_id is not None and m.entry.doc_id not in doc_ids:
            doc_ids.append(m.entry.doc_id)
    return BotReplyLog(
        project_id=project.id,
        kind=reply.kind,
        source=reply.source,
        qa_ids=qa_ids,
        doc_ids=doc_ids,
        channel=lead.channel,
        subscriber_id=lead.subscriber_id,
        created_at_ms=now_ms,
    )


async def deliver_bot_message(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    text: str,
    now_ms: int,
    sources: list[dict[str, Any]] | None = None,
) -> bool:
    """Send `text` to the lead (Instagram, email, WhatsApp, or the website widget) and log it."""
    mid: str | None = None
    if lead.channel != "web":
        text = strip_citations(text)  # numbered sources only show in the website chat
    if lead.channel == "instagram":
        if not project.ig_token or not project.ig_user_id:
            return False
        if not await acquire_dm_rate_slot(project.id, get_settings().HOURLY_DM_LIMIT):
            return False
        try:
            mid = await send_dm(
                project.ig_token,
                project.ig_user_id,
                lead.subscriber_id,
                text,
                quick_replies=chips_for(sources) or None,  # buttons become tappable chips
            )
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
    elif lead.channel == "email":
        from app.services.email_channel import MailboxError
        from app.services.email_inbox import email_text, send_email_reply

        try:
            mid = await send_email_reply(
                db, project, lead, email_text(text, sources), automated=True
            )
        except MailboxError:
            return False
    elif lead.channel == "whatsapp":
        from app.services import whatsapp as wa

        try:
            mid = await wa.send_text(db, project, lead, text, now_ms)
        except wa.WhatsAppError as exc:
            db.add(
                ErrorLog(
                    project_id=project.id,
                    kind="whatsapp_send",
                    ref=lead.subscriber_id,
                    detail=str(exc)[:500],
                    created_at_ms=now_ms,
                )
            )
            lead.needs_human = True  # couldn't answer: a person should
            await db.commit()
            return False
    elif lead.channel == "telegram":
        from app.services import telegram as tg

        try:
            mid = await tg.send_text(project, lead, text)
        except tg.TelegramError as exc:
            db.add(
                ErrorLog(
                    project_id=project.id,
                    kind="telegram_send",
                    ref=lead.subscriber_id,
                    detail=str(exc)[:500],
                    created_at_ms=now_ms,
                )
            )
            lead.needs_human = True
            await db.commit()
            return False

    db.add(
        Message(
            project_id=project.id,
            subscriber_id=lead.subscriber_id,
            role="bot",
            text=text,
            mid=mid,
            attachments=list(sources or []),
            created_at_ms=now_ms,
        )
    )
    await db.commit()
    await publish_inbox_event(
        project.id,
        lead.subscriber_id,
        "message.created",
        {
            "role": "bot",
            "text": text,
            "mid": mid,
            "created_at_ms": now_ms,
            "sources": sources or [],
        },
    )
    return True


async def _person_owes_reply(db: AsyncSession, project: Project, lead: Lead) -> None:
    """The bot won't answer this message (switched off, or a teammate took the chat over), so
    mark the chat "Needs reply": otherwise the customer waits with nothing flagging it."""
    if lead.needs_human:
        return
    lead.needs_human = True
    await db.commit()
    await publish_inbox_event(project.id, lead.subscriber_id, "lead.updated", {"needs_human": True})


async def run_bot(db: AsyncSession, project: Project, lead: Lead, text: str, now_ms: int) -> None:
    """Answer an inbound message that no keyword flow handled, if the project's bot is on."""
    if not project.ai_enabled:
        await _person_owes_reply(db, project, lead)
        return
    # A human replied recently: stay out of their conversation for 24h.
    if lead.bot_paused_at:
        if now_ms - lead.bot_paused_at < BOT_PAUSE_MS:
            await _person_owes_reply(db, project, lead)
            return
        lead.bot_paused_at = None
        await db.commit()
    if lead.channel == "instagram" and (
        not project.ig_connected or not is_within_24h_window(lead, now_ms)
    ):
        return
    if lead.channel == "email" and not (project.email_settings or {}).get("bot_enabled"):
        return
    if lead.channel == "whatsapp":
        from app.services import whatsapp as wa

        if not wa.bot_enabled(project):
            await _person_owes_reply(db, project, lead)
            return
    if lead.channel == "telegram":
        from app.services import telegram as tg

        if not tg.bot_enabled(project):
            await _person_owes_reply(db, project, lead)
            return

    from app.services.bot.ticket_flow import ticket_status_reply

    # "Where is my ticket?" / "TKT-10042": answered from the database, instantly.
    status_text = await ticket_status_reply(db, project, lead, text, now_ms)
    if status_text:
        await deliver_bot_message(db, project, lead, status_text, now_ms)
        return

    # Only a website visitor the site vouched for (verified) gets signed-in-only articles.
    verified = lead.channel == "web" and bool(lead.identity_verified)
    reply = await answer(db, project, await _history(db, project, lead), text, signed_in=verified)
    if reply is None:
        if not text.strip():
            return
        # Nothing to answer from: no knowledge yet, and Gemini is off, down or out of its free
        # limit. A person has to, or the customer would wait with nobody knowing.
        if lead.channel != "web":
            await _person_owes_reply(db, project, lead)
            return
        reply = BotReply("handoff", project.handoff_message, 0.0, "handoff")
    if reply.kind != "greeting":
        db.add(_reply_log(project, lead, reply, now_ms))
        await db.commit()
    if reply.kind == "handoff":
        from app.services.bot.ticket_flow import handoff_reply

        db.add(await new_miss(db, project.id, text, reply.score, lead.channel, now_ms))
        already_handed_off = lead.needs_human
        lead.needs_human = True
        await db.commit()
        # Team live: hand over to live chat. Away (website): offer to raise a ticket.
        handoff_text, buttons = await handoff_reply(
            db, project, lead, now_ms, already_handed_off
        )
        if handoff_text:
            await deliver_bot_message(db, project, lead, handoff_text, now_ms, sources=buttons)
        # The website chat may now offer to send the reply by email too.
        await publish_inbox_event(
            project.id, lead.subscriber_id, "lead.updated", {"needs_human": True}
        )
        return
    reply_text, sources = await cite(db, reply)
    if reply.kind == "answer" and lead.channel in ("web", "instagram"):
        sources = [*sources, {"type": "actions", "kind": "solved"}]  # "Did this solve it?"
    await deliver_bot_message(db, project, lead, reply_text, now_ms, sources=sources)
