"""Email a website visitor the teammate replies they missed, like Intercom does.

A teammate's reply that the visitor hasn't read a few minutes later goes to their email, with a
"Reply" button that reopens the same conversation on any device.
"""

import html
import logging
import re
import time

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import get_redis
from app.core.security import WidgetVisitor, create_email_optout_token, create_widget_token
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.team import TeamUser
from app.services.email import domain_accepts_mail, email_configured, send_email

logger = logging.getLogger(__name__)

SENT_UPTO_KEY = "email_sent_upto_ms"
OPTOUT_KEY = "email_optout"


def continue_url(project: Project, lead: Lead) -> str:
    """A link that reopens this visitor's conversation on our hosted chat page."""
    visitor = WidgetVisitor(
        project.id,
        lead.subscriber_id.removeprefix("web:"),
        lead.first_name,
        lead.email,
        bool(lead.identity_verified),
    )
    base = get_settings().BASE_URL.rstrip("/")
    # The token goes after "#", so it never reaches server or proxy logs.
    return f"{base}/chat/{project.widget_key}#t={create_widget_token(visitor)}"


def stop_url(project: Project, lead: Lead) -> str:
    base = get_settings().BASE_URL.rstrip("/")
    return f"{base}/email/stop/{create_email_optout_token(project.id, lead.subscriber_id)}"


async def _sender_names(db: AsyncSession, usernames: set[str]) -> dict[str, str]:
    if not usernames:
        return {}
    rows = await db.execute(
        select(TeamUser.username, TeamUser.display_name).where(TeamUser.username.in_(usernames))
    )
    return {u: d for u, d in rows.all() if d}


def _line(m: Message) -> str:
    text = (m.text or "").strip()
    if text:
        return text
    files = m.attachments or []
    if any(isinstance(f, dict) and f.get("type") == "image" for f in files):
        return "[Photo]"
    return "[File]" if files else ""


def _render(
    project: Project, lead: Lead, who: str, lines: list[str], reply: str, stop: str
) -> tuple[str, str, str]:
    name = project.name or "Support"
    # A teammate: "Rudra from Magnets replied". The team itself: just "Magnets replied".
    if who:
        subject = f"{who} replied to your conversation with {name}"
        sender_html = f'<b style="color:#111">{html.escape(who)}</b> from {html.escape(name)}'
        sender_text = f"{who} from {name}"
    else:
        subject = f"New reply from {name}"
        sender_html = f'<b style="color:#111">{html.escape(name)}</b>'
        sender_text = name
    greeting = f"Hi {lead.first_name}," if lead.first_name else "Hi,"
    text = "\n\n".join(
        [greeting, f"{sender_text} replied:", *lines, f"Reply here: {reply}",
         f"Stop these emails: {stop}"]
    )
    bubbles = "".join(
        '<div style="background:#f2f3f5;border-radius:14px;padding:12px 14px;margin:0 0 8px;'
        'font-size:15px;line-height:1.45;color:#111;white-space:pre-wrap;word-break:break-word">'
        f"{html.escape(line)}</div>"
        for line in lines
    )
    raw = str((project.widget_settings or {}).get("color") or "")
    color = raw if re.fullmatch(r"#[0-9a-fA-F]{3,8}", raw) else "#111827"
    body = f"""<!doctype html><html><body style="margin:0;background:#f6f6f8;padding:24px 12px;
font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:18px;padding:24px;
border:1px solid #ececf0">
<p style="margin:0 0 4px;font-size:15px;color:#111">{html.escape(greeting)}</p>
<p style="margin:0 0 16px;font-size:15px;color:#555">{sender_html} replied:</p>
{bubbles}
<p style="margin:20px 0 0"><a href="{html.escape(reply, quote=True)}" style="display:inline-block;
background:{color};color:#fff;text-decoration:none;font-weight:600;font-size:15px;
padding:11px 22px;border-radius:10px">Reply</a></p>
</div>
<p style="max-width:520px;margin:14px auto 0;font-size:12px;color:#999;text-align:center">
You got this because you chatted with {html.escape(name)}.
<a href="{html.escape(stop, quote=True)}" style="color:#999">Stop these emails</a></p>
</body></html>"""
    return subject, text, body


async def email_missed_replies(
    db: AsyncSession, project: Project, lead: Lead, now_ms: int | None = None
) -> bool:
    """Email the visitor every teammate reply they haven't read yet. True if one was sent."""
    meta = dict(lead.metadata_json or {})
    if (
        not email_configured()
        or lead.channel != "web"
        or not lead.email
        or meta.get(OPTOUT_KEY)
        or not project.widget_key
    ):
        return False
    # Two queued jobs for one chat must not both send.
    lock = f"instaflow:{project.id}:reply-email:{lead.subscriber_id}"
    if not await get_redis().set(lock, "1", nx=True, ex=120):
        return False
    try:
        after = max(int(meta.get("visitor_seen_at_ms") or 0), int(meta.get(SENT_UPTO_KEY) or 0))
        unread = list(
            (
                await db.scalars(
                    select(Message)
                    .where(
                        Message.project_id == project.id,
                        Message.subscriber_id == lead.subscriber_id,
                        Message.role == "agent",
                        Message.created_at_ms > after,
                    )
                    .order_by(Message.created_at_ms)
                    .limit(10)
                )
            ).all()
        )
        lines = [line for line in (_line(m) for m in unread) if line]
        if not lines:
            return False
        if not await domain_accepts_mail(lead.email):
            return False
        names = await _sender_names(db, {m.author for m in unread if m.author})
        last_author = unread[-1].author or ""
        if last_author == get_settings().ADMIN_USERNAME or not last_author:
            who = ""
        else:
            who = names.get(last_author, last_author)
        reply, stop = continue_url(project, lead), stop_url(project, lead)
        subject, text, body = _render(project, lead, who, lines, reply, stop)
        try:
            await send_email(
                lead.email,
                subject,
                text,
                body,
                from_name=project.name or "HelpAssist",
                headers={
                    "List-Unsubscribe": f"<{stop}>",
                    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
                },
            )
        except Exception:  # noqa: BLE001 - a failed email must not break the worker
            logger.exception("Reply email to project %s chat failed", project.id)
            return False
        meta[SENT_UPTO_KEY] = max(m.created_at_ms for m in unread)
        meta["email_sent_at_ms"] = now_ms or int(time.time() * 1000)
        lead.metadata_json = meta
        await db.commit()
        return True
    finally:
        await get_redis().delete(lock)
