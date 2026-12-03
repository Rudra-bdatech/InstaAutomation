"""The chatbot side of tickets (website widget).

Bot answers ──▶ "Did this solve your issue?" [Yes] [No]
No (or the bot can't answer):
    team live ──▶ hand over to live chat
    team away ──▶ "Do you want to raise a ticket?" [Yes] [No]
Yes, raise a ticket ──▶ form: email + phone (if we don't have them), optional video link
"""

import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import publish_inbox_event
from app.models.knowledge import BotReplyLog
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket, TicketEvent
from app.services import tickets as svc
from app.services.bot.misses import new_miss
from app.services.bot.respond import deliver_bot_message
from app.services.flow.engine import is_within_24h_window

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


# --- Phase B: keeping the customer in the loop ------------------------------------------


def resolved_reply(ticket: Ticket) -> str:
    return (
        f"✅ Ticket #{svc.display_id(ticket)} is resolved. Not fixed? Tap “Reopen ticket” "
        f"within {svc.AUTO_CLOSE_DAYS} days and our team will look again."
    )


def reopened_reply(ticket: Ticket) -> str:
    return (
        f"Ticket #{svc.display_id(ticket)} is reopened. "
        f"Our team will reply within {svc.REPLY_WITHIN_HOURS} hours."
    )


def rate_buttons(ticket: Ticket) -> dict[str, Any]:
    return {"type": "actions", "kind": "rate", "ticket": svc.display_id(ticket)}


async def _lead_of(db: AsyncSession, ticket: Ticket) -> Lead | None:
    return await db.scalar(
        select(Lead).where(
            Lead.project_id == ticket.project_id, Lead.subscriber_id == ticket.subscriber_id
        )
    )


async def _tell_customer(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    ticket: Ticket,
    text: str,
    at_ms: int,
    sources: list[dict[str, Any]] | None = None,
) -> None:
    """Send a ticket update into the chat. Instagram only allows it within 24 hours."""
    if lead.channel == "instagram" and not is_within_24h_window(lead, at_ms):
        db.add(
            TicketEvent(
                ticket_id=ticket.id,
                kind="not_sent",
                actor="system",
                data={"reason": "outside Instagram's 24-hour window", "text": text},
                created_at_ms=at_ms,
            )
        )
        await db.commit()
        return
    await deliver_bot_message(db, project, lead, text, at_ms, sources=sources or [])


async def notify_status(
    db: AsyncSession, project: Project, ticket: Ticket, previous: str, at_ms: int
) -> None:
    """After a teammate changes a ticket: tell the customer when it's resolved or reopened."""
    if ticket.status == previous:
        return
    lead = await _lead_of(db, ticket)
    if lead is None:
        return
    if ticket.status == svc.RESOLVED:
        buttons = [rate_buttons(ticket)] if lead.channel == "web" else []
        await _tell_customer(db, project, lead, ticket, resolved_reply(ticket), at_ms, buttons)
    elif ticket.status in svc.ACTIVE and previous in (svc.RESOLVED, svc.CLOSED_TICKET):
        await _tell_customer(db, project, lead, ticket, reopened_reply(ticket), at_ms)


async def _customer_says(
    db: AsyncSession, project: Project, lead: Lead, text: str, at_ms: int
) -> None:
    db.add(
        Message(
            project_id=project.id,
            subscriber_id=lead.subscriber_id,
            role="lead",
            text=text,
            attachments=[],
            created_at_ms=at_ms,
        )
    )
    await db.commit()
    await publish_inbox_event(
        project.id,
        lead.subscriber_id,
        "message.created",
        {"role": "lead", "text": text, "created_at_ms": at_ms},
    )


async def rate_ticket(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    number: str,
    rating: int,
    comment: str | None,
    at_ms: int,
) -> Ticket:
    """The customer rates a resolved ticket (1 to 5 stars, optional comment)."""
    ticket = await svc.visitor_ticket(db, project.id, lead.subscriber_id, number)
    if ticket is None:
        raise TicketFormError("Ticket not found.")
    if ticket.status not in (svc.RESOLVED, svc.CLOSED_TICKET):
        raise TicketFormError("You can rate a ticket once it's resolved.")
    if not 1 <= rating <= 5:
        raise TicketFormError("Choose 1 to 5 stars.")
    first_time = ticket.rating is None
    await svc.set_rating(db, ticket, rating, comment, at_ms)
    said = f"Rated {'⭐' * rating} ({rating}/5)"
    if ticket.rating_comment:
        said += f": {ticket.rating_comment}"
    await _customer_says(db, project, lead, said, at_ms)
    if first_time:
        thanks = (
            "Thanks for your feedback! 🙏"
            if rating >= 4
            else "Thanks for telling us. We're sorry it wasn't better, and we'll improve."
        )
        await deliver_bot_message(db, project, lead, thanks, at_ms)
    return ticket


async def reopen_by_customer(
    db: AsyncSession, project: Project, lead: Lead, number: str, at_ms: int
) -> Ticket:
    """'Reopen ticket' in the chatbot, within 3 days of it being resolved."""
    ticket = await svc.visitor_ticket(db, project.id, lead.subscriber_id, number)
    if ticket is None:
        raise TicketFormError("Ticket not found.")
    if not svc.can_reopen(ticket, at_ms):
        raise TicketFormError(
            "This ticket can't be reopened any more. "
            "Start a new conversation and tell us what's wrong."
        )
    svc.mark_reopened(db, ticket, "customer", at_ms)
    await svc.set_status(db, ticket, svc.OPEN, "customer", at_ms)
    await _customer_says(db, project, lead, "Reopen ticket", at_ms)
    await deliver_bot_message(db, project, lead, reopened_reply(ticket), at_ms)
    return ticket


_NUMBER_RE = re.compile(r"\btkt[\s#:-]*(\d{1,9})\b", re.IGNORECASE)
_TICKET_WORD_RE = re.compile(r"\b(ticket|tickets|complaint|complain)\b", re.IGNORECASE)
_STATUS_WORD_RE = re.compile(
    r"\b(status|where|update|updates|progress|happened|kab|kahan|kaha|kya hua|kya hai)\b",
    re.IGNORECASE,
)


def describe_ticket(project: Project, ticket: Ticket, at_ms: int) -> str:
    number = f"#{svc.display_id(ticket)}"
    if ticket.status == svc.OPEN:
        if ticket.first_response_at_ms:
            return f"Ticket {number} is open. Our team has replied, see their message above."
        if ticket.due_at_ms > at_ms:
            return (
                f"Ticket {number} is open. Our team will reply by "
                f"{svc.local_time(project, ticket.due_at_ms)}."
            )
        return (
            f"Ticket {number} is open. Sorry for the wait, our team will reply as soon as possible."
        )
    if ticket.status == svc.PENDING:
        return f"Ticket {number} is waiting for your reply. Please answer our team's last message."
    if ticket.status == svc.RESOLVED and ticket.resolved_at_ms:
        return (
            f"Ticket {number} was resolved on {svc.local_time(project, ticket.resolved_at_ms)}. "
            f"Still need help? Reply here within {svc.AUTO_CLOSE_DAYS} days and we'll reopen it."
        )
    return f"Ticket {number} is closed. If you need more help, tell me what's wrong."


async def ticket_status_reply(
    db: AsyncSession, project: Project, lead: Lead, text: str, at_ms: int
) -> str | None:
    """Answer "where is my ticket?" or "TKT-10042" from the database. None: not about tickets."""
    match = _NUMBER_RE.search(text)
    if match:
        ticket = await svc.visitor_ticket(db, project.id, lead.subscriber_id, match.group(1))
        if ticket is None:
            return (
                f"I couldn't find ticket #TKT-{match.group(1)} in this chat. "
                "Please check the number."
            )
        return describe_ticket(project, ticket, at_ms)
    if not (_TICKET_WORD_RE.search(text) and _STATUS_WORD_RE.search(text)):
        return None
    ticket = await db.scalar(
        select(Ticket)
        .where(Ticket.project_id == project.id, Ticket.subscriber_id == lead.subscriber_id)
        .order_by(Ticket.id.desc())
        .limit(1)
    )
    if ticket is None:
        return "You don't have any tickets in this chat yet. Tell me what's wrong and I'll help."
    return describe_ticket(project, ticket, at_ms)


async def visitor_tickets(
    db: AsyncSession, project_id: int, subscriber_ids: list[str]
) -> list[Ticket]:
    """A visitor's tickets across their chats on this website, newest first."""
    if not subscriber_ids:
        return []
    rows = await db.scalars(
        select(Ticket)
        .where(Ticket.project_id == project_id, Ticket.subscriber_id.in_(subscriber_ids))
        .order_by(Ticket.id.desc())
        .limit(50)
    )
    return list(rows.all())
