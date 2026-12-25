"""The chatbot side of tickets (website widget and Instagram DMs).

Bot answers ──▶ "Did this solve your issue?" [Yes] [No]
No (or the bot can't answer):
    team live ──▶ hand over to live chat
    team away ──▶ "Do you want to raise a ticket?" [Yes] [No]
Yes, raise a ticket ──▶ form: email + phone (if we don't have them), optional video link

On Instagram the buttons are quick-reply chips, and the "form" is the bot asking for the
email, phone and video link one message at a time (see the end of this file).
"""

import logging
import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis, publish_inbox_event
from app.models.knowledge import BotReplyLog
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket, TicketEvent
from app.services import tickets as svc
from app.services.bot import ig_buttons
from app.services.bot.misses import new_miss
from app.services.bot.respond import deliver_bot_message
from app.services.chatbot_rules import apply_chatbot_rules
from app.services.conversations import lock_lead
from app.services.flow.engine import is_within_24h_window

logger = logging.getLogger(__name__)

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
EMAIL_AWAY_REPLY = (
    "Thanks for your email. Our team is away right now and will reply here "
    f"within {svc.REPLY_WITHIN_HOURS} hours."
)
# WhatsApp has no buttons, and every extra message counts towards the number's daily limit.
WHATSAPP_AWAY_REPLY = (
    "Thanks for your message. Our team is away right now and will reply here "
    f"within {svc.REPLY_WITHIN_HOURS} hours."
)
AWAY_REPLY = (
    "Our team is away right now. Do you want to raise a ticket? "
    f"We'll reply within {svc.REPLY_WITHIN_HOURS} hours."
)


# Said when the chat is already with the team and the bot can't answer another question.
# (Saying nothing here left customers waiting with no sign anyone saw the message.)
FOLLOWUP_REPLY = "I've passed this question to our team as well. They'll reply here."


def followup_ticket_reply(ticket: Ticket) -> str:
    return f"I've added this to your ticket #{svc.display_id(ticket)}. Our team will reply here."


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
    """What the bot says when it can't help. None means say nothing (an email already answered)."""
    if lead.channel in ("email", "whatsapp", "telegram"):
        # The message itself is the request: no ticket buttons, just say who will answer, once
        # (on WhatsApp, repeating it would look like spam and use up the daily limit).
        if already_handed_off:
            return None, []
        if await svc.team_live(project, at_ms):
            return project.handoff_message, []
        return (EMAIL_AWAY_REPLY if lead.channel == "email" else WHATSAPP_AWAY_REPLY), []
    ticket = await svc.active_ticket(db, project.id, lead.subscriber_id)
    if ticket is not None:
        return (followup_ticket_reply(ticket) if already_handed_off else active_reply(ticket)), []
    if not await svc.team_live(project, at_ms):
        return AWAY_REPLY, [RAISE_BUTTONS]
    return (FOLLOWUP_REPLY if already_handed_off else project.handoff_message), []


async def last_question(db: AsyncSession, project_id: int, subscriber_id: str) -> str:
    """The visitor's latest typed message (button presses don't count)."""
    text = await db.scalar(
        select(Message.text)
        .where(
            Message.project_id == project_id,
            Message.subscriber_id == subscriber_id,
            Message.role == "lead",
            Message.text.not_in([*CHOICE_LABELS.values(), *ig_buttons.CHIP_TITLES]),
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
    db: AsyncSession,
    project: Project,
    lead: Lead,
    action: str,
    at_ms: int,
    *,
    record: bool = True,
) -> None:
    """A button pressed: solved, not solved, or no ticket thanks.

    `record=False` when the tap is already in the chat (an Instagram chip arrives as a DM).
    """
    question = await last_question(db, project.id, lead.subscriber_id)
    if action in ("solved", "not_solved"):
        await _record_feedback(db, project, lead, action)
    if record:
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
    await publish_inbox_event(project.id, lead.subscriber_id, "lead.updated", {"needs_human": True})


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
    subject: str | None = None,
) -> Ticket:
    """Create the visitor's ticket from the form. Email and phone are required unless known."""
    clean_email = svc.clean_email(email) if email else None
    clean_phone = svc.clean_phone(phone) if phone else None
    if email and clean_email is None:
        raise TicketFormError("Please enter a valid email.")
    if phone and clean_phone is None:
        raise TicketFormError("Please enter a valid phone number (10 to 15 digits).")
    always_ask = bool((project.widget_settings or {}).get("always_ask_ticket_contact"))
    if always_ask:
        if not clean_email:
            raise TicketFormError("Please enter your email.")
        if not clean_phone:
            raise TicketFormError("Please enter your phone number.")
    else:
        if not (clean_email or lead.email):
            raise TicketFormError("Please enter your email.")
        if not (clean_phone or svc.lead_phone(lead)):
            raise TicketFormError("Please enter your phone number.")
    clean_video = svc.clean_video_url(video_url) if video_url else None
    if video_url and clean_video is None:
        raise TicketFormError("The video link should start with https://")

    subject = subject or await last_question(db, project.id, lead.subscriber_id)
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
    await apply_chatbot_rules(
        db, project, lead, trigger="ticket_raised", text=subject or "", now_ms=at_ms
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
        buttons = [rate_buttons(ticket)]
        await _tell_customer(db, project, lead, ticket, resolved_reply(ticket), at_ms, buttons)
    elif ticket.status in svc.ACTIVE and previous in (svc.RESOLVED, svc.CLOSED_TICKET):
        await _tell_customer(db, project, lead, ticket, reopened_reply(ticket), at_ms)


async def tell_customers(
    db: AsyncSession, project: Project, changes: list[tuple[int, str]], status: str, at_ms: int
) -> int:
    """After several tickets were changed together: tell each customer, one after another.

    `changes` is (ticket id, status before). A ticket that was changed again meanwhile is left
    alone, and each is told at most once, also when the job is restarted halfway.
    """
    told = 0
    for ticket_id, previous in changes:
        try:
            ticket = await db.scalar(
                select(Ticket)
                .where(Ticket.id == ticket_id, Ticket.project_id == project.id)
                .execution_options(populate_existing=True)
            )
            if ticket is None or ticket.status != status:
                continue
            key = f"instaflow:{project.id}:ticket-told:{ticket_id}:{at_ms}"
            if not await get_redis().set(key, "1", nx=True, ex=86_400):
                continue
            await notify_status(db, project, ticket, previous, svc.now_ms())
            told += 1
        except Exception as exc:  # one customer's failure must not silence the rest
            logger.warning("Ticket %s: customer not told: %s", ticket_id, exc)
            await db.rollback()
            await db.refresh(project)
    return told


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
    *,
    record: bool = True,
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
    if record:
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
    db: AsyncSession,
    project: Project,
    lead: Lead,
    number: str,
    at_ms: int,
    *,
    record: bool = True,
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
    if record:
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


# --- Instagram: chips and the ticket questions in the DM -----------------------------------

FORM_KEY = "ticket_form"
FORM_TTL_MS = svc.HOUR_MS  # an unfinished ticket form is forgotten after an hour

CANCEL: dict[str, Any] = {"type": "actions", "kind": "cancel"}
SKIP: dict[str, Any] = {"type": "actions", "kind": "skip"}

ASK = {
    "email": ("What's your email? Our team will send updates there.", CANCEL),
    "phone": ("And your phone number? (with country code, like +91 98765 43210)", CANCEL),
    "video": (
        "Do you have a screen recording of the problem? Paste the link "
        "(Loom, Google Drive, YouTube), or tap Skip.",
        SKIP,
    ),
}
RETRY = {
    "email": ("That doesn't look like an email. Please type it like name@gmail.com.", CANCEL),
    "phone": ("Please type a phone number with 10 to 15 digits.", CANCEL),
    "video": ("The link should start with https://. Paste it again, or tap Skip.", SKIP),
}
CANCELLED_REPLY = "Okay, no ticket raised. Ask me anything else."

_EMAIL_IN_TEXT = re.compile(r"[^\s@<>()]+@[^\s@<>()]+\.[A-Za-z]{2,}")
_PHONE_IN_TEXT = re.compile(r"\+?\d[\d\s\-().]{8,}\d")
_LINK_IN_TEXT = re.compile(r"https://\S+")
_SKIP_WORDS = {"skip", "no", "nope", "none", "nahi", "na", "no video"}
_CANCEL_WORDS = {"cancel", "stop"}


def _form(lead: Lead) -> dict[str, Any]:
    return dict((lead.metadata_json or {}).get(FORM_KEY) or {})


async def _save_form(db: AsyncSession, lead: Lead, form: dict[str, Any] | None) -> None:
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    if form:
        meta[FORM_KEY] = form
    else:
        meta.pop(FORM_KEY, None)
    lead.metadata_json = meta


def _next_step(lead: Lead, form: dict[str, Any]) -> str:
    if not (form.get("email") or lead.email):
        return "email"
    if not (form.get("phone") or svc.lead_phone(lead)):
        return "phone"
    return "video"


async def _say(
    db: AsyncSession, project: Project, lead: Lead, line: tuple[str, dict[str, Any]], at_ms: int
) -> None:
    text, buttons = line
    await deliver_bot_message(db, project, lead, text, at_ms, sources=[buttons])


async def _ask_next(
    db: AsyncSession, project: Project, lead: Lead, form: dict[str, Any], at_ms: int
) -> None:
    form["step"] = _next_step(lead, form)
    await _save_form(db, lead, form)
    await db.commit()
    await _say(db, project, lead, ASK[form["step"]], at_ms)


async def start_dm_ticket(db: AsyncSession, project: Project, lead: Lead, at_ms: int) -> None:
    """'Yes, raise a ticket' on Instagram: ask for what we don't know yet, one by one."""
    ticket = await svc.active_ticket(db, project.id, lead.subscriber_id)
    if ticket is not None:
        await deliver_bot_message(db, project, lead, active_reply(ticket), at_ms)
        return
    subject = await last_question(db, project.id, lead.subscriber_id)
    await _ask_next(db, project, lead, {"subject": subject, "started_at_ms": at_ms}, at_ms)


def _pick(step: str, text: str) -> str | None:
    """The email / phone / link in the customer's answer ('my email is a@b.com' works too)."""
    if step == "email":
        found = _EMAIL_IN_TEXT.search(text)
        return svc.clean_email(found.group(0).rstrip(".,")) if found else None
    if step == "phone":
        found = _PHONE_IN_TEXT.search(text)
        return svc.clean_phone(found.group(0)) if found else None
    found = _LINK_IN_TEXT.search(text)
    return svc.clean_video_url(found.group(0)) if found else None


async def _finish(
    db: AsyncSession, project: Project, lead: Lead, form: dict[str, Any], at_ms: int
) -> None:
    await _save_form(db, lead, None)
    await db.commit()
    try:
        await raise_ticket(
            db,
            project,
            lead,
            at_ms,
            email=form.get("email"),
            phone=form.get("phone"),
            video_url=form.get("video_url"),
            subject=form.get("subject") or None,
        )
    except svc.TicketExists as exc:
        await deliver_bot_message(db, project, lead, active_reply(exc.ticket), at_ms)
    except TicketFormError as exc:
        await deliver_bot_message(db, project, lead, str(exc), at_ms)


async def form_answer(
    db: AsyncSession, project: Project, lead: Lead, text: str, at_ms: int
) -> bool:
    """The customer's reply while the bot is collecting ticket details. False: no form open."""
    form = _form(lead)
    if not form:
        return False
    if at_ms - int(form.get("started_at_ms") or 0) > FORM_TTL_MS:
        await _save_form(db, lead, None)
        await db.commit()
        return False
    answer = " ".join((text or "").split())
    if answer.lower() in _CANCEL_WORDS:
        await _save_form(db, lead, None)
        await db.commit()
        await deliver_bot_message(db, project, lead, CANCELLED_REPLY, at_ms)
        return True
    step = str(form.get("step") or _next_step(lead, form))
    if step == "video" and answer.lower() in _SKIP_WORDS:
        await _finish(db, project, lead, form, at_ms)
        return True
    value = _pick(step, answer)
    if value is None:
        await _say(db, project, lead, RETRY[step], at_ms)
        return True
    form["video_url" if step == "video" else step] = value
    if step == "video":
        await _finish(db, project, lead, form, at_ms)
    else:
        await _ask_next(db, project, lead, form, at_ms)
    return True


async def handle_instagram_tap(
    db: AsyncSession, project: Project, lead: Lead, parts: list[str], at_ms: int
) -> None:
    """A tapped chip ("TKT:..." quick reply). The tap itself is already saved as a DM."""
    action = parts[0]
    try:
        if action in ACTIONS:
            await handle_action(db, project, lead, action, at_ms, record=False)
        elif action == "raise":
            await start_dm_ticket(db, project, lead, at_ms)
        elif action == "skip":
            await form_answer(db, project, lead, "skip", at_ms)
        elif action == "cancel":
            await form_answer(db, project, lead, "cancel", at_ms)
        elif action == "rate" and len(parts) == 3 and parts[2].isdigit():
            await rate_ticket(db, project, lead, parts[1], int(parts[2]), None, at_ms, record=False)
        elif action == "reopen" and len(parts) == 2:
            await reopen_by_customer(db, project, lead, parts[1], at_ms, record=False)
    except TicketFormError as exc:
        await deliver_bot_message(db, project, lead, str(exc), at_ms)
