"""The chatbot side of tickets (website widget).

Bot answers ──▶ "Did this solve your issue?" [Yes] [No]
No (or the bot can't answer):
    team live ──▶ hand over to live chat
    team away ──▶ "Do you want to raise a ticket?" [Yes] [No]
Yes, raise a ticket ──▶ form: email + phone (if we don't have them), optional video link
"""

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import publish_inbox_event
from app.models.knowledge import BotReplyLog
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket
from app.services import tickets as svc
from app.services.bot.misses import new_miss
from app.services.bot.respond import deliver_bot_message

SOLVED_BUTTONS: dict[str, Any] = {"type": "actions", "kind": "solved"}
RAISE_BUTTONS: dict[str, Any] = {"type": "actions", "kind": "raise_ticket"}
ACTIONS = ("solved", "not_solved", "no_ticket")

# What the visitor "says" by pressing a button. The widget shows the same words.
CHOICE_LABELS = {
    "solved": "Yes, that solved it",
    "not_solved": "No, I still need help",
    "no_ticket": "No ticket, thanks",
}

SOLVED_REPLY = "Great, glad I could help! 😊"
NO_TICKET_REPLY = "No problem! Ask me anything else."
AWAY_REPLY = (
    "Our team is away right now. Do you want to raise a ticket? "
    f"We'll reply within {svc.REPLY_WITHIN_HOURS} hours."
)


def raised_reply(ticket: Ticket) -> str:
    return (
        f"Ticket #{svc.display_id(ticket)} raised. "
        f"Our team will reply within {svc.REPLY_WITHIN_HOURS} hours."
    )


def active_reply(ticket: Ticket) -> str:
    return (
        f"Your ticket #{svc.display_id(ticket)} is with our team. "
        f"They'll reply within {svc.REPLY_WITHIN_HOURS} hours."
    )


async def handoff_reply(
    db: AsyncSession, project: Project, lead: Lead, at_ms: int, already_handed_off: bool
) -> tuple[str | None, list[dict[str, Any]]]:
    """What the bot says when it can't help. None means say nothing (already said it)."""
    ticket = await svc.active_ticket(db, project.id, lead.subscriber_id)
    if ticket is not None:
        return (None if already_handed_off else active_reply(ticket)), []
    if lead.channel == "web" and not await svc.team_live(project, at_ms):
        return AWAY_REPLY, [RAISE_BUTTONS]
    return (None if already_handed_off else project.handoff_message), []


async def last_question(db: AsyncSession, project_id: int, subscriber_id: str) -> str:
    """The visitor's latest typed message (button presses don't count)."""
    text = await db.scalar(
        select(Message.text)
        .where(
            Message.project_id == project_id,
            Message.subscriber_id == subscriber_id,
            Message.role == "lead",
            Message.text.not_in(list(CHOICE_LABELS.values())),
        )
        .order_by(Message.id.desc())
        .limit(1)
    )
    return text or ""


async def _record_feedback(db: AsyncSession, project: Project, lead: Lead, action: str) -> None:
    """Mark the bot's latest answer in this chat as solved / not solved (for the health card)."""
    log = await db.scalar(
        select(BotReplyLog)
        .where(
            BotReplyLog.project_id == project.id,
            BotReplyLog.subscriber_id == lead.subscriber_id,
            BotReplyLog.kind == "answer",
        )
        .order_by(BotReplyLog.id.desc())
        .limit(1)
    )
    if log is not None and log.feedback is None:
        log.feedback = action


async def _record_choice(
    db: AsyncSession, project: Project, lead: Lead, action: str, at_ms: int
) -> None:
    """Keep the button press in the chat, so the team sees what the visitor chose."""
    label = CHOICE_LABELS[action]
    db.add(
        Message(
            project_id=project.id,
            subscriber_id=lead.subscriber_id,
            role="lead",
            text=label,
            attachments=[],
            created_at_ms=at_ms,
        )
    )
    await db.commit()
    await publish_inbox_event(
        project.id,
        lead.subscriber_id,
        "message.created",
        {"role": "lead", "text": label, "created_at_ms": at_ms},
    )


async def handle_action(
    db: AsyncSession, project: Project, lead: Lead, action: str, at_ms: int
) -> None:
    """A button pressed in the widget: solved, not solved, or no ticket thanks."""
    question = await last_question(db, project.id, lead.subscriber_id)
    if action in ("solved", "not_solved"):
        await _record_feedback(db, project, lead, action)
    await _record_choice(db, project, lead, action, at_ms)
    if action == "solved":
        await deliver_bot_message(db, project, lead, SOLVED_REPLY, at_ms)
        return
    if action == "no_ticket":
        await deliver_bot_message(db, project, lead, NO_TICKET_REPLY, at_ms)
        return
    # Not solved: the team should see this question, then hand over or offer a ticket.
    if question:
        db.add(await new_miss(db, project.id, question, 0.0, lead.channel, at_ms))
    lead.needs_human = True
    await db.commit()
    text, buttons = await handoff_reply(db, project, lead, at_ms, already_handed_off=False)
    if text:
        await deliver_bot_message(db, project, lead, text, at_ms, sources=buttons)


class TicketFormError(ValueError):
    """A problem with what the visitor typed; the message is shown to them."""


async def raise_ticket(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    at_ms: int,
    *,
    email: str | None,
    phone: str | None,
    video_url: str | None,
) -> Ticket:
    """Create the visitor's ticket from the form. Email and phone are required unless known."""
    clean_email = svc.clean_email(email) if email else None
    clean_phone = svc.clean_phone(phone) if phone else None
    if email and clean_email is None:
        raise TicketFormError("Please enter a valid email.")
    if phone and clean_phone is None:
        raise TicketFormError("Please enter a valid phone number (10 to 15 digits).")
    if not (clean_email or lead.email):
        raise TicketFormError("Please enter your email.")
    if not (clean_phone or svc.lead_phone(lead)):
        raise TicketFormError("Please enter your phone number.")
    clean_video = svc.clean_video_url(video_url) if video_url else None
    if video_url and clean_video is None:
        raise TicketFormError("The video link should start with https://")

    subject = await last_question(db, project.id, lead.subscriber_id)
    ticket = await svc.create_ticket(
        db,
        project,
        lead,
        subject=subject or "Support request",
        source="customer",
        actor="customer",
        at_ms=at_ms,
        email=clean_email,
        phone=clean_phone,
        video_url=clean_video,
    )
    await deliver_bot_message(
        db,
        project,
        lead,
        raised_reply(ticket),
        at_ms,
        sources=[{"type": "ticket", "number": svc.display_id(ticket)}],
    )
    return ticket
