"""Email channel <-> Inbox: turn new emails into conversations, send replies as emails."""

from __future__ import annotations

import logging
import time
import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis, publish_inbox_event
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services import email_channel as mail
from app.services import email_tracking, microsoft_mail
from app.services import tickets as ticket_svc
from app.services.conversations import (
    lock_lead,
    mark_receipt,
    publish_status,
    reopen_on_message,
)
from app.services.email import reply_keys
from app.services.media.cloudinary_svc import upload_bytes_to_cloudinary

logger = logging.getLogger(__name__)

SUBSCRIBER_PREFIX = "email:"
# On a website chat: the ids of the missed-message emails we sent about it.
SENT_IDS_KEY = "email_sent_ids"
# The bot answers at most this many emails, so a flood (or fake senders) can't make it
# spam people from the brand's mailbox or use up its daily sending limit.
BOT_REPLIES_PER_SENDER_PER_HOUR = 5
BOT_REPLIES_PER_MAILBOX_PER_DAY = 200
UNVERIFIED_NOTE = (
    "⚠ Unverified sender: this email failed the mailbox's sender checks and may not really "
    "be from this address. The bot did not reply."
)


async def bot_reply_allowed(project_id: int, sender: str) -> bool:
    """Count one bot email reply; False once the hourly or daily cap is reached."""
    redis = get_redis()
    keys = (
        (f"instaflow:email:bot:{project_id}:{sender}", 3600, BOT_REPLIES_PER_SENDER_PER_HOUR),
        (f"instaflow:email:bot:{project_id}", 86400, BOT_REPLIES_PER_MAILBOX_PER_DAY),
    )
    for key, ttl, limit in keys:
        count = int(await redis.incr(key))
        if count == 1:
            await redis.expire(key, ttl)
        if count > limit:
            return False
    return True


def subscriber_id_for(address: str) -> str:
    return SUBSCRIBER_PREFIX + address.strip().lower()[:240]


def mailbox_connected(project: Project) -> bool:
    es = project.email_settings or {}
    has_login = es.get("refresh_enc") if es.get("auth") == "microsoft" else es.get("password_enc")
    return bool(project.email_address and has_login and es.get("status") != "off")


def _set_status(project: Project, status: str, error: str = "") -> None:
    es = dict(project.email_settings or {})
    es["status"] = status
    es["error"] = error[:300]
    es["checked_at_ms"] = int(time.time() * 1000)
    project.email_settings = es


async def _record_error(db: AsyncSession, project: Project, detail: str) -> None:
    """Show the problem in Settings once (not every minute) and keep a log line."""
    was_ok = (project.email_settings or {}).get("status") != "error"
    _set_status(project, "error", detail)
    if was_ok:
        db.add(
            ErrorLog(
                project_id=project.id,
                kind="email",
                ref=project.email_address or "",
                detail=detail[:500],
                created_at_ms=int(time.time() * 1000),
            )
        )
    await db.commit()


# --- Reading --------------------------------------------------------------------------------------


async def check_mailbox(db: AsyncSession, project: Project) -> int:
    """Import new emails from the project's label. Returns how many became messages."""
    if not mailbox_connected(project):
        return 0
    es = dict(project.email_settings or {})
    try:
        cfg, es = await microsoft_mail.mailbox_config(str(project.email_address), es, db)
        project.email_settings = es  # a renewed Microsoft key is saved with the commit below
        result = await mail.fetch_new(
            cfg, int(es.get("last_uid") or 0), int(es.get("uidvalidity") or 0)
        )
    except mail.MailboxError as exc:
        await _record_error(db, project, str(exc))
        return 0
    es = dict(project.email_settings or {})
    es["uidvalidity"] = result.uidvalidity
    es["last_uid"] = result.last_uid
    project.email_settings = es
    _set_status(project, "connected")
    await db.commit()

    imported = 0
    for _uid, raw in result.raws:
        bounce = mail.parse_bounce(raw)
        if bounce is not None:
            try:
                if await apply_bounce(db, project, bounce):
                    continue  # shown on the chat as "not delivered", not as a new chat
            except Exception:  # noqa: BLE001
                await db.rollback()
                logger.exception("Reading a bounce failed (project %s)", project.id)
        parsed = mail.parse_email(raw)
        if parsed is None or parsed.from_email == str(project.email_address).lower():
            continue  # our own sent replies, or an unreadable email
        try:
            if await import_email(db, project, parsed, bot_on=bool(es.get("bot_enabled"))):
                imported += 1
        except Exception:  # noqa: BLE001 - one bad email must not block the rest
            await db.rollback()
            logger.exception("Importing an email failed (project %s)", project.id)
    return imported


async def _store_attachments(
    project: Project, files: list[tuple[str, str, bytes]]
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for name, ctype, data in files:
        kind = "file"
        if ctype.startswith(("image/", "video/")):
            kind = ctype.split("/", 1)[0]
        try:
            url = await upload_bytes_to_cloudinary(
                data,
                folder=f"instaflow/email/{project.id}",
                resource_type="image" if kind == "image" else "video" if kind == "video" else "raw",
                public_id=None if kind != "file" else f"{uuid.uuid4().hex[:10]}-{name[-80:]}",
            )
        except Exception:  # noqa: BLE001 - keep the email even if a file can't be saved
            logger.warning("Email attachment upload failed (project %s)", project.id)
            continue
        out.append({"type": kind, "url": url, "name": name[:200], "size": len(data)})
    return out


def _with_notes(text: str, mail_in: mail.InboundEmail) -> str:
    """What the team should know about parts of the email that weren't imported."""
    if mail_in.blocked_files:
        text = (
            text
            + "\n\n(Not imported for safety, open it in the mailbox: "
            + ", ".join(mail_in.blocked_files)
            + ")"
        ).strip()
    if mail_in.too_large:
        text = (text + "\n\n(This email was too large to import. Open it in the mailbox.)").strip()
    return text


async def _website_chat_replied_to(
    db: AsyncSession, project: Project, mail_in: mail.InboundEmail
) -> Lead | None:
    """The website chat this email answers: it replies to an email we sent about that chat, and
    comes from the address we sent it to. Both must match, so it can't reach anyone else's."""
    refs = reply_keys([i for i in [mail_in.in_reply_to, *(mail_in.references or [])] if i])
    if mail_in.unverified or not refs:
        return None
    chats = await db.scalars(
        select(Lead).where(
            Lead.project_id == project.id,
            Lead.channel == "web",
            func.lower(Lead.email) == mail_in.from_email.lower(),
        )
    )
    for chat in chats:
        if refs & set((chat.metadata_json or {}).get(SENT_IDS_KEY) or []):
            return chat
    return None


async def _import_website_reply(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    mail_in: mail.InboundEmail,
    now_ms: int,
    bot_on: bool,
) -> bool:
    """An email reply to a missed-message email joins its website chat, like a typed message.
    What the bot or an automation answers goes back by email, as they aren't on the website."""
    from app.services.reply_email import SENT_UPTO_KEY, email_missed_replies

    attachments = await _store_attachments(project, mail_in.attachments)
    # They answered it, so they read it.
    read_upto = int((lead.metadata_json or {}).get(SENT_UPTO_KEY) or 0)
    await mark_receipt(db, project.id, lead, read_upto, seen=True)
    await lock_lead(db, lead)
    text = _with_notes(mail_in.text, mail_in)
    lead.last_inbound_at = now_ms
    reopened = reopen_on_message(lead, now_ms)
    ticket_changed = await ticket_svc.on_customer_message(
        db, project.id, lead.subscriber_id, now_ms
    )
    db.add(
        Message(
            project_id=project.id,
            subscriber_id=lead.subscriber_id,
            role="lead",
            text=text,
            mid=mail_in.message_id[:256] or None,
            attachments=attachments,
            created_at_ms=now_ms,
        )
    )
    answerable = bool(mail_in.text) and not mail_in.automated
    if not answerable or not bot_on:
        lead.needs_human = True
    await db.commit()
    await publish_inbox_event(
        project.id,
        lead.subscriber_id,
        "message.created",
        {"role": "lead", "text": text, "created_at_ms": now_ms, "attachments": attachments},
    )
    if reopened:
        await publish_status(lead)
    if ticket_changed is not None:
        await ticket_svc.publish(ticket_changed)
    if not answerable:
        return True  # never answer auto-replies

    from app.services.bot.respond import run_bot
    from app.services.chatbot_rules import apply_chatbot_rules

    rules = await apply_chatbot_rules(
        db, project, lead, trigger="message_contains", text=mail_in.text, now_ms=now_ms
    )
    if bot_on and lead.status == "active" and not rules.get("skip_ai"):
        await run_bot(db, project, lead, mail_in.text, now_ms)
    answered = (now_ms, int(time.time() * 1000))
    sent = await email_missed_replies(db, project, lead, follow_up=answered, answering=True)
    if not sent and not lead.needs_human:
        lead.needs_human = True  # nothing reached them: a person should answer
        await db.commit()
        await publish_inbox_event(
            project.id, lead.subscriber_id, "lead.updated", {"needs_human": True}
        )
    return True


async def import_email(
    db: AsyncSession, project: Project, mail_in: mail.InboundEmail, bot_on: bool
) -> bool:
    """Save one email as a customer message (and let the bot answer). False if skipped."""
    if mail_in.message_id:
        dup = await db.scalar(
            select(Message.id).where(
                Message.project_id == project.id, Message.mid == mail_in.message_id[:256]
            )
        )
        if dup is not None:
            return False
    now_ms = int(time.time() * 1000)
    mailbox = str(project.email_address or "").lower()
    website_chat = await _website_chat_replied_to(db, project, mail_in)
    if website_chat is not None:
        return await _import_website_reply(db, project, website_chat, mail_in, now_ms, bot_on)
    # Someone copied on a conversation answered: keep it in that conversation.
    participant_of = await _conversation_replied_to(db, project, mail_in)
    if participant_of is not None:
        return await _import_participant_reply(db, project, participant_of, mail_in, now_ms)
    subscriber_id = subscriber_id_for(mail_in.from_email)
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == subscriber_id)
    )
    if lead is None:
        lead = Lead(
            project_id=project.id,
            subscriber_id=subscriber_id,
            channel="email",
            first_name=mail_in.from_name or mail_in.from_email.split("@", 1)[0],
            email=mail_in.from_email,
        )
        db.add(lead)
    elif mail_in.from_name and (not lead.first_name or lead.first_name == lead.email):
        lead.first_name = mail_in.from_name

    # Upload attachments first: the contact stays locked from here until the commit.
    attachments = await _store_attachments(project, mail_in.attachments)
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    thread = dict(meta.get("email_thread") or {})
    old_subject = mail.reply_subject(str(thread.get("subject") or "")).lower()
    this_subject = mail.reply_subject(mail_in.subject).lower()
    new_subject = bool(mail_in.subject) and this_subject != old_subject
    if mail_in.subject and (new_subject or not thread.get("subject")):
        thread["subject"] = mail_in.subject
    # A brand-new email (new subject, not a reply) is a fresh request: the bot may answer it,
    # even if a teammate recently answered this person about something else.
    known_ids = set(thread.get("refs") or [])
    is_reply = bool(mail_in.in_reply_to and mail_in.in_reply_to in known_ids)
    if new_subject and mail_in.in_reply_to and not is_reply:
        # The thread only remembers its latest topic: this may answer an email from before it.
        is_reply = (
            await db.scalar(
                select(Message.id)
                .where(
                    Message.project_id == project.id,
                    Message.subscriber_id == subscriber_id,
                    Message.mid == mail_in.in_reply_to[:256],
                )
                .limit(1)
            )
        ) is not None
    new_topic = new_subject and not is_reply
    if new_topic and lead.subscriber_id and thread.get("refs"):
        lead.bot_paused_at = None
        lead.needs_human = False
    if mail_in.message_id:
        thread["last_id"] = mail_in.message_id
        refs = [r for r in (mail_in.references or []) if r]
        refs.append(mail_in.message_id)
        thread["refs"] = refs[-20:]
    # People the customer copied stay copied on our replies (a new topic starts afresh).
    copied = mail.clean_cc(mail_in.others, {mailbox, mail_in.from_email})
    if new_topic:
        thread["cc"] = copied
    else:
        thread["cc"] = mail.clean_cc(
            [*list(thread.get("cc") or []), *copied], {mailbox, mail_in.from_email}
        )
    meta["email_thread"] = thread
    meta.setdefault("entry_source", "Email")
    lead.metadata_json = meta

    text = mail_in.text
    if new_subject and mail_in.subject:
        text = f"Subject: {mail_in.subject}\n\n{text}".strip()
    if mail_in.unverified:
        text = f"{UNVERIFIED_NOTE}\n\n{text}".strip()
    text = _with_notes(text, mail_in)

    lead.last_inbound_at = now_ms
    reopened = reopen_on_message(lead, now_ms)
    ticket_changed = await ticket_svc.on_customer_message(db, project.id, subscriber_id, now_ms)
    prior = await db.scalar(
        select(Message.id).where(
            Message.project_id == project.id,
            Message.subscriber_id == subscriber_id,
            Message.role == "lead",
        )
    )
    db.add(
        Message(
            project_id=project.id,
            subscriber_id=subscriber_id,
            role="lead",
            text=text,
            mid=mail_in.message_id[:256] or None,
            attachments=attachments,
            created_at_ms=now_ms,
        )
    )
    if mail_in.automated or mail_in.unverified or (attachments and not mail_in.text):
        lead.needs_human = True  # an auto-reply or a photo-only email: a person should look
    await db.commit()
    await publish_inbox_event(
        project.id,
        subscriber_id,
        "message.created",
        {"role": "lead", "text": text, "created_at_ms": now_ms, "attachments": attachments},
    )
    if reopened:
        await publish_status(lead)
    if ticket_changed is not None:
        await ticket_svc.publish(ticket_changed)

    if mail_in.automated or mail_in.unverified:
        return True  # never answer auto-replies, newsletters or possibly fake senders
    from app.services.chatbot_rules import apply_chatbot_rules

    skip_ai = False
    if prior is None:
        r_first = await apply_chatbot_rules(
            db, project, lead, trigger="first_message", text=mail_in.text, now_ms=now_ms
        )
        skip_ai = bool(r_first.get("skip_ai"))
    if mail_in.text:
        r_kw = await apply_chatbot_rules(
            db, project, lead, trigger="message_contains", text=mail_in.text, now_ms=now_ms,
            new_topic=new_topic,
        )
        skip_ai = skip_ai or bool(r_kw.get("skip_ai"))
    if (
        bot_on
        and lead.status == "active"
        and mail_in.text
        and not skip_ai
        and await bot_reply_allowed(project.id, mail_in.from_email)
    ):
        from app.services.bot.respond import run_bot

        await run_bot(db, project, lead, mail_in.text, now_ms)
    return True


# --- Sending --------------------------------------------------------------------------------------


def email_text(text: str, sources: list[dict[str, Any]] | None = None) -> str:
    """The bot's answer plus its help-article links (chat buttons don't exist in email)."""
    links = [
        f"- {s.get('label') or 'Read more'}: {s['url']}"
        for s in (sources or [])
        if s.get("type") == "source" and s.get("url")
    ]
    if links:
        text = text.rstrip() + "\n\nMore help:\n" + "\n".join(links[:5])
    return text


async def apply_bounce(db: AsyncSession, project: Project, bounce: mail.Bounce) -> bool:
    """Mark our email as not delivered on its chat. False if the bounce isn't about one of ours."""
    msg = await db.scalar(
        select(Message).where(
            Message.project_id == project.id,
            Message.mid.in_([i[:256] for i in bounce.original_ids]),
            Message.role != "lead",
        )
    )
    if msg is None:
        return False
    if not bounce.final:
        return True  # "still trying": nothing to show yet, and not worth a chat
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == msg.subscriber_id)
    )
    if lead is None:
        return False
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    info = {"at_ms": int(msg.created_at_ms), "reason": bounce.reason, "to": bounce.recipient}
    if int((meta.get("email_bounce") or {}).get("at_ms") or 0) > info["at_ms"]:
        return True  # a newer email already bounced
    meta["email_bounce"] = info
    lead.metadata_json = meta
    lead.needs_human = True  # someone should fix the address or reach them another way
    await db.commit()
    await publish_inbox_event(project.id, lead.subscriber_id, "email.bounced", info)
    return True


async def send_email_reply(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    text: str,
    automated: bool,
    attachment: dict[str, Any] | None = None,
    sender_name: str | None = None,
    bcc: list[str] | None = None,
) -> str:
    """Email `text` to the contact in the same thread. Returns the new Message-ID.

    Teammate replies keep everyone copied (Cc). Bot replies go to the contact only, so the
    bot can never be used to send automatic emails to other addresses.
    """
    if not mailbox_connected(project):
        raise mail.MailboxError("The support mailbox isn't connected.")
    to = (lead.email or lead.subscriber_id.removeprefix(SUBSCRIBER_PREFIX)).strip()
    if "@" not in to:
        raise mail.MailboxError("This contact has no email address.")
    if attachment and attachment.get("url"):
        label = attachment.get("name") or "Attachment"
        text = f"{text}\n\n{label}: {attachment['url']}".strip()
    meta = dict(lead.metadata_json or {})
    thread = dict(meta.get("email_thread") or {})
    try:
        cfg, es = await microsoft_mail.mailbox_config(
            str(project.email_address), dict(project.email_settings or {}), db
        )
    except mail.MailboxError as exc:
        await _record_error(db, project, str(exc))
        raise
    project.email_settings = es
    if not cfg.from_name:
        cfg.from_name = project.name
    signature = str((project.email_settings or {}).get("signature") or "")
    text = mail.with_signature(text, signature, sender_name or cfg.from_name)
    message_id = mail.new_message_id(cfg.address)
    tracked = email_tracking.tracking_on(project)
    msg = mail.build_reply(
        cfg,
        to,
        str(thread.get("subject") or f"Your message to {project.name}"),
        text,
        str(thread.get("last_id") or ""),
        list(thread.get("refs") or []),
        automated,
        cc=[] if automated else list(thread.get("cc") or []),
        bcc=[] if automated else bcc,
        message_id=message_id,
        wrap_link=(
            (lambda url: email_tracking.click_url(project.id, message_id, url))
            if tracked
            else None
        ),
        pixel=email_tracking.open_url(project.id, message_id) if tracked else "",
        powered_by=(project.widget_settings or {}).get("email_powered_by") is not False,
    )
    try:
        await mail.send(cfg, msg)
    except mail.MailboxError as exc:
        await _record_error(db, project, str(exc))
        raise
    sent_id = str(msg["Message-ID"])
    thread["last_id"] = sent_id
    thread["refs"] = [*list(thread.get("refs") or []), sent_id][-20:]
    # Lock only now, after the send: take the latest details and change just the email thread.
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    meta["email_thread"] = thread
    lead.metadata_json = meta
    return sent_id


async def _conversation_replied_to(
    db: AsyncSession, project: Project, mail_in: mail.InboundEmail
) -> Lead | None:
    """The conversation this email answers, when it comes from someone other than its contact.

    Found by the Message-IDs it replies to: only people who received the thread know them.
    """
    ids = [i[:256] for i in [mail_in.in_reply_to, *reversed(mail_in.references or [])] if i]
    if not ids:
        return None
    row = await db.scalar(
        select(Message.subscriber_id)
        .where(Message.project_id == project.id, Message.mid.in_(ids[:20]))
        .order_by(Message.id.desc())
        .limit(1)
    )
    if row is None or row == subscriber_id_for(mail_in.from_email):
        return None
    if not str(row).startswith(SUBSCRIBER_PREFIX):
        return None
    return await db.scalar(
        select(Lead).where(Lead.project_id == project.id, Lead.subscriber_id == row)
    )


async def _import_participant_reply(
    db: AsyncSession, project: Project, lead: Lead, mail_in: mail.InboundEmail, now_ms: int
) -> bool:
    """A copied person's reply: added to the conversation for the team; the bot stays out."""
    await lock_lead(db, lead)
    meta = dict(lead.metadata_json or {})
    thread = dict(meta.get("email_thread") or {})
    contact = (lead.email or lead.subscriber_id.removeprefix(SUBSCRIBER_PREFIX)).lower()
    mailbox = str(project.email_address or "").lower()
    thread["cc"] = mail.clean_cc(
        [*list(thread.get("cc") or []), mail_in.from_email, *mail_in.others], {mailbox, contact}
    )
    if mail_in.message_id:
        thread["last_id"] = mail_in.message_id
        thread["refs"] = [*list(thread.get("refs") or []), mail_in.message_id][-20:]
    meta["email_thread"] = thread
    lead.metadata_json = meta
    who = f"{mail_in.from_name} <{mail_in.from_email}>" if mail_in.from_name else mail_in.from_email
    text = f"From {who} (copied on this email):\n\n{mail_in.text}".strip()
    if mail_in.unverified:
        text = f"{UNVERIFIED_NOTE}\n\n{text}"
    attachments = await _store_attachments(project, mail_in.attachments)
    db.add(
        Message(
            project_id=project.id,
            subscriber_id=lead.subscriber_id,
            role="lead",
            text=text[: mail.MAX_TEXT + 300],
            mid=mail_in.message_id[:256] or None,
            attachments=attachments,
            created_at_ms=now_ms,
        )
    )
    lead.needs_human = True
    lead.last_inbound_at = now_ms
    reopened = reopen_on_message(lead, now_ms)
    ticket_changed = await ticket_svc.on_customer_message(
        db, project.id, lead.subscriber_id, now_ms
    )
    await db.commit()
    await publish_inbox_event(
        project.id,
        lead.subscriber_id,
        "message.created",
        {
            "role": "lead",
            "text": text,
            "mid": mail_in.message_id,
            "created_at_ms": now_ms,
            "attachments": attachments,
        },
    )
    if reopened:
        await publish_status(lead)
    if ticket_changed is not None:
        await ticket_svc.publish(ticket_changed)
    return True
