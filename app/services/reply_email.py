"""Email a website visitor the teammate replies they missed, like Intercom does.

A teammate's reply that the visitor hasn't read a few minutes later goes to their email, with a
"Reply" button that reopens the same conversation on any device.
"""

import html
import logging
import re
import time
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import get_redis
from app.core.security import WidgetVisitor, create_email_optout_token, create_widget_token
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import AppSetting
from app.models.team import TeamUser
from app.services import tickets as ticket_svc
from app.services.conversations import lock_lead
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


@dataclass(frozen=True)
class Sender:
    """Who the email shows as replying: a teammate, or the project itself."""

    name: str
    avatar_url: str | None
    is_team: bool


def _https(url: object) -> str | None:
    # Mail apps block plain-http images, and only https URLs can't be tampered with in transit.
    value = str(url or "").strip()
    return value if value.startswith("https://") and len(value) <= 1000 else None


def _initials(name: str) -> str:
    parts = [p for p in re.split(r"\s+", name.strip()) if p]
    return ("".join(p[0] for p in parts[:2]) or "?").upper()


async def _sender(db: AsyncSession, project: Project, username: str) -> Sender:
    project_face = _https((project.widget_settings or {}).get("avatar_url"))
    team = Sender(project.name or "Support", project_face, True)
    if not username:
        return team
    if username == get_settings().ADMIN_USERNAME:
        # The admin replies as the team, with their own photo if they set one.
        photo = await db.scalar(
            select(AppSetting.value).where(AppSetting.key == f"user_avatar:{username}")
        )
        return Sender(team.name, _https(photo) or project_face, True)
    row = (
        await db.execute(
            select(TeamUser.display_name, TeamUser.avatar_url).where(TeamUser.username == username)
        )
    ).first()
    if row is None:
        return Sender(username, None, False)
    return Sender(row[0] or username, _https(row[1]), False)


def _line(m: Message) -> str:
    text = (m.text or "").strip()
    if text:
        return text
    files = m.attachments or []
    for f in files:
        if isinstance(f, dict) and f.get("type") == "article":
            return f"[Article] {f.get('title') or ''}".strip()
    if any(isinstance(f, dict) and f.get("type") == "image" for f in files):
        return "[Photo]"
    return "[File]" if files else ""


def _short(text: str, limit: int = 280) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _avatar(sender: Sender, color: str, size: int = 36) -> str:
    if sender.avatar_url:
        return (
            f'<img src="{html.escape(sender.avatar_url, quote=True)}" width="{size}" '
            f'height="{size}" alt="" style="display:block;width:{size}px;height:{size}px;'
            f'border-radius:50%;object-fit:cover;border:0">'
        )
    return (
        f'<div style="width:{size}px;height:{size}px;border-radius:50%;background:{color};'
        f"color:#fff;font-size:{size * 0.4:.0f}px;font-weight:600;line-height:{size}px;"
        f'text-align:center">{html.escape(_initials(sender.name))}</div>'
    )


def _render(
    project: Project,
    lead: Lead,
    sender: Sender,
    question: str | None,
    lines: list[str],
    reply: str,
    stop: str,
    reply_time: str | None,
) -> tuple[str, str, str]:
    name = project.name or "Support"
    e = html.escape
    if sender.is_team:
        subject = f"New reply from {name}"
        who_text = name
        who_html = f'<b style="color:#111827">{e(name)}</b>'
    else:
        subject = f"{sender.name} replied to your conversation with {name}"
        who_text = f"{sender.name} from {name}"
        who_html = f'<b style="color:#111827">{e(sender.name)}</b> from {e(name)}'
    first = (lead.first_name or "").strip()
    greeting = (
        f"Hi {first},"
        if first and not first.lower().startswith("website visitor")
        else "Hi there,"
    )
    usually = f"{name} usually {reply_time}." if reply_time else ""

    text = "\n\n".join(
        part
        for part in [
            greeting,
            f'You asked: "{_short(question)}"' if question else "",
            f"{who_text} replied:",
            *lines,
            f"Continue the conversation: {reply}",
            usually,
            f"Stop these emails: {stop}",
            "Powered by HelpAssist"
            if (project.widget_settings or {}).get("email_powered_by") is not False
            else "",
        ]
        if part
    )

    raw = str((project.widget_settings or {}).get("color") or "")
    color = raw if re.fullmatch(r"#[0-9a-fA-F]{3,8}", raw) else "#007aff"
    btn_color = "#007aff" if color.lower() in ("#0000ff", "#00f") else color
    font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
    brand_face = Sender(name, _https((project.widget_settings or {}).get("avatar_url")), True)
    preheader = e(_short(lines[0], 120))
    # A quiet "Powered by" line, like Intercom's; each project can turn it off.
    show_brand = (project.widget_settings or {}).get("email_powered_by") is not False
    powered = (
        '<div style="margin-top:10px;font-size:11px;color:#c0c4cc">Powered by '
        '<b style="font-weight:600;color:#a3a8b3">HelpAssist</b></div>'
        if show_brand
        else ""
    )
    asked = (
        f"""<tr><td align="right" style="padding:0 0 14px">
<div style="font-size:11px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;
color:#9ca3af;margin:0 0 5px">You asked</div>
<div style="display:inline-block;max-width:84%;box-sizing:border-box;background:#e9e9eb;
border-radius:18px 18px 6px 18px;padding:10px 14px;font-size:14.5px;line-height:1.45;
color:#111827;text-align:left;word-break:break-word">{e(_short(question))}</div></td></tr>"""
        if question
        else ""
    )
    bubbles = "".join(
        '<div style="display:inline-block;max-width:100%;box-sizing:border-box;background:#ffffff;'
        "border:1px solid #e5e7eb;border-radius:6px 18px 18px 18px;padding:10px 15px;"
        "margin:0 0 6px;font-size:14.5px;line-height:1.45;color:#111827;"
        'white-space:pre-wrap;word-break:break-word;box-shadow:0 1px 2px rgba(0,0,0,0.03)">'
        f"{e(line)}</div><br>"
        for line in lines
    )
    body = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>{e(subject)}</title></head>
<body style="margin:0;padding:0;background:#f2f2f7;font-family:{font}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">{preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f2f7">
<tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
 style="max-width:560px;background:#ffffff;border-radius:22px;border:1px solid #e5e7eb">
<tr><td style="padding:20px 26px;border-bottom:1px solid #f0f0f3">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="padding-right:10px;vertical-align:middle">{_avatar(brand_face, btn_color, 32)}</td>
<td style="vertical-align:middle;font-size:16px;font-weight:600;color:#111827;
letter-spacing:-0.01em">{e(name)}</td>
</tr></table></td></tr>
<tr><td style="padding:22px 26px 14px;font-size:15px;color:#111827">{e(greeting)}</td></tr>
<tr><td style="padding:0 26px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
 style="background:#f8f9fb;border:1px solid #eceef2;border-radius:18px;padding:16px 16px 10px">
{asked}
<tr><td>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td width="34" style="vertical-align:top;padding-right:10px">{_avatar(sender, btn_color, 34)}</td>
<td style="vertical-align:top">
<div style="font-size:12px;color:#6b7280;margin:0 0 6px">{who_html} replied</div>
{bubbles}</td></tr></table></td></tr>
</table></td></tr>
<tr><td style="padding:22px 26px 26px">
<a href="{e(reply, quote=True)}" style="display:inline-block;background:{btn_color};color:#ffffff;
text-decoration:none;font-weight:600;font-size:14.5px;padding:11px 24px;border-radius:999px">
Continue the conversation</a></td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="padding:16px 12px 0;font-size:12px;line-height:1.6;color:#9ca3af;text-align:center">
{e(usually) + "<br>" if usually else ""}You got this because you chatted with {e(name)}.
<a href="{e(stop, quote=True)}" style="color:#9ca3af">Stop these emails</a>{powered}</td></tr>
</table>
</td></tr></table>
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
        sender = await _sender(db, project, unread[-1].author or "")
        # The visitor's own last question, so they remember what the reply is about.
        asked = await db.scalar(
            select(Message.text)
            .where(
                Message.project_id == project.id,
                Message.subscriber_id == lead.subscriber_id,
                Message.role == "lead",
                Message.created_at_ms < unread[0].created_at_ms,
            )
            .order_by(Message.created_at_ms.desc())
            .limit(1)
        )
        sent_at = now_ms or int(time.time() * 1000)
        reply_time = await ticket_svc.reply_time(db, project.id, sent_at)
        reply, stop = continue_url(project, lead), stop_url(project, lead)
        subject, text, body = _render(
            project, lead, sender, (asked or "").strip() or None, lines, reply, stop, reply_time
        )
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
        # Lock only now, after the send: take the latest details and change just these keys.
        await lock_lead(db, lead)
        meta = dict(lead.metadata_json or {})
        meta[SENT_UPTO_KEY] = max(m.created_at_ms for m in unread)
        meta["email_sent_at_ms"] = sent_at
        lead.metadata_json = meta
        await db.commit()
        return True
    finally:
        await get_redis().delete(lock)
