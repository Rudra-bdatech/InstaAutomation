"""Email a website visitor the teammate replies they missed, like Intercom does.

A teammate's reply that the visitor hasn't read a few minutes later goes to their email, with a
"Reply" button that reopens the same conversation on any device. The same goes for a message an
automation sends after a wait, when the visitor has usually left the website.
"""

import html
import logging
import re
import time
from dataclasses import dataclass

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redis import get_redis, publish_inbox_event
from app.core.security import WidgetVisitor, create_email_optout_token, create_widget_token
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.setting import AppSetting
from app.models.team import TeamUser
from app.services import email_tracking
from app.services import tickets as ticket_svc
from app.services.bot.citations import strip_citations
from app.services.conversations import lock_lead
from app.services.email import domain_accepts_mail, email_configured, send_email
from app.services.email_inbox import SENT_IDS_KEY, bot_reply_allowed, mailbox_connected
from app.services.media.small_photo import small_photo

logger = logging.getLogger(__name__)

SENT_UPTO_KEY = "email_sent_upto_ms"
OPTOUT_KEY = "email_optout"
NOT_READ = "Please use the button to answer. Replies to this email aren't read."
# Automatic follow-ups go out with no person involved, and visitors type their email themselves:
# a cap, so nobody can use the chat to fill someone else's mailbox.
FOLLOW_UPS_PER_ADDRESS_PER_DAY = 3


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
    files = m.attachments or []
    if m.role == "bot":
        # The chat shows these as buttons; the email has to spell them out.
        extra = []
        for f in files:
            if not isinstance(f, dict):
                continue
            if f.get("type") == "actions":
                extra += [f"• {option}" for option in f.get("options") or []]
                links = [x for x in f.get("links") or [] if x.get("url")]
                extra += [f"{x.get('title')}: {x['url']}" for x in links]
            elif f.get("type") == "source" and str(f.get("url") or "").startswith("http"):
                extra.append(f"{f.get('label') or 'Read more'}: {f['url']}")
        text = "\n".join([strip_citations(text), *extra]).strip()
    if text:
        return text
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
            f'<img src="{html.escape(small_photo(sender.avatar_url), quote=True)}" width="{size}" '
            f'height="{size}" alt="" style="display:block;width:{size}px;height:{size}px;'
            f'border-radius:50%;object-fit:cover;border:0">'
        )
    return (
        f'<div style="width:{size}px;height:{size}px;border-radius:50%;background:{color};'
        f"color:#fff;font-size:{size * 0.4:.0f}px;font-weight:600;line-height:{size}px;"
        f'text-align:center">{html.escape(_initials(sender.name))}</div>'
    )


_CONTACT_DETAIL = re.compile(r"^\s*(?:[^@\s]+@[^@\s]+\.[^@\s]+|\+?[\d\s().-]{6,20})\s*$")


def _button_text(color: str) -> str:
    """White, or near-black when the brand colour is too light for white to be read."""
    h = color.lstrip("#")
    h = "".join(c * 2 for c in h) if len(h) in (3, 4) else h
    if len(h) not in (6, 8):
        return "#ffffff"
    r, g, b = (int(h[i : i + 2], 16) for i in (0, 2, 4))
    return "#111827" if (r * 299 + g * 587 + b * 114) / 1000 > 170 else "#ffffff"


def _render(
    project: Project,
    sender: Sender,
    question: str | None,
    lines: list[str],
    reply: str,
    stop: str,
    reply_time: str | None,
    follow_up: bool = False,
    replies_read: bool = False,
    pixel: str = "",
) -> tuple[str, str, str]:
    """Subject, plain text and HTML. It looks like the chat they left: bubbles and a button."""
    name = project.name or "Support"
    e = html.escape
    if sender.is_team:
        subject = f"New {'message' if follow_up else 'reply'} from {name}"
        who_text = name
    else:
        subject = f"{sender.name} replied to your conversation with {name}"
        who_text = f"{sender.name} from {name}"
    show_brand = (project.widget_settings or {}).get("email_powered_by") is not False

    text = "\n\n".join(
        part
        for part in [
            f'You asked: "{_short(question)}"' if question else "",
            f"{who_text} {'wrote' if follow_up else 'replied'}:",
            *lines,
            f"Reply in chat: {reply}",
            "" if replies_read else NOT_READ.replace("button", "link above"),
            f"You got this because you chatted with {name}. Stop these emails: {stop}",
            "Powered by HelpAssist" if show_brand else "",
        ]
        if part
    )

    raw = str((project.widget_settings or {}).get("color") or "")
    color = raw if re.fullmatch(r"#[0-9a-fA-F]{3,8}", raw) else "#007aff"
    btn_color = "#007aff" if color.lower() in ("#0000ff", "#00f") else color
    font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
    on_brand = _button_text(btn_color)
    brand = Sender(name, _https((project.widget_settings or {}).get("avatar_url")), True)
    # A quiet "Powered by" line, like Intercom's; each project can turn it off.
    powered = (
        '<br>Powered by <span style="font-weight:600;color:#7c7c86">HelpAssist</span>'
        if show_brand
        else ""
    )
    not_read = "" if replies_read else f"{e(NOT_READ, quote=False)}<br>"
    subtitle = (
        f'<div style="font-size:13px;line-height:18px;color:#8e8e93">Usually {e(reply_time)}</div>'
        if reply_time
        else ""
    )
    bubble = (
        "display:inline-block;padding:11px 16px;font-size:15px;line-height:22px;text-align:left;"
        "white-space:pre-wrap;word-break:break-word"
    )
    asked = (
        '<tr><td align="right" style="padding:0 0 18px 48px">'
        f'<div style="{bubble};background:{btn_color};color:{on_brand};'
        f'border-radius:18px 18px 5px 18px">{e(_short(question))}</div>'
        '<div style="padding:5px 4px 0 0;font-size:11px;line-height:16px;color:#9a9aa3">You</div>'
        "</td></tr>"
        if question
        else ""
    )
    bubbles = "".join(
        f'<div style="padding:{"6px" if n else "0"} 0 0"><div style="{bubble};background:#eff0f4;'
        f'color:#1c1c1e;border-radius:18px 18px 18px {"5px" if n == len(lines) - 1 else "18px"}">'
        f"{e(line)}</div></div>"
        for n, line in enumerate(lines)
    )
    seen_image = (
        f'<img src="{e(pixel, quote=True)}" width="1" height="1" alt="" style="border:0">'
        if pixel
        else ""
    )
    table = '<table role="presentation" cellpadding="0" cellspacing="0"'
    body = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>{e(subject)}</title></head>
<body style="margin:0;padding:0;background:#f1f2f6;font-family:{font}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">{e(_short(lines[0], 120))}</div>
{table} width="100%" bgcolor="#f1f2f6" style="background:#f1f2f6">
<tr><td align="center" style="padding:28px 12px;font-family:{font}">
{table} width="100%" bgcolor="#ffffff"
 style="max-width:520px;background:#ffffff;border-radius:20px;border-collapse:separate">
<tr><td style="padding:18px 24px;border-bottom:1px solid #eeeef2">
{table}><tr>
<td style="padding-right:12px;vertical-align:middle">{_avatar(brand, btn_color, 42)}</td>
<td style="vertical-align:middle">
<div style="font-size:16px;line-height:22px;font-weight:600;color:#1c1c1e">{e(name)}</div>
{subtitle}</td></tr></table></td></tr>
<tr><td style="padding:24px 24px 4px">
{table} width="100%">{asked}<tr><td>
{table}><tr>
<td style="padding:0 10px 4px 0;vertical-align:bottom">{_avatar(sender, btn_color, 30)}</td>
<td style="vertical-align:bottom">{bubbles}</td></tr>
<tr><td></td><td style="padding:3px 0 0 4px;font-size:11px;line-height:16px;color:#9a9aa3">
{e(sender.name)}</td></tr></table></td></tr></table></td></tr>
<tr><td style="padding:18px 24px 24px">
<a href="{e(reply, quote=True)}" style="display:block;background:{btn_color};color:{on_brand};
text-decoration:none;text-align:center;font-weight:600;font-size:15px;line-height:20px;
padding:14px 24px;border-radius:12px">Reply in chat</a></td></tr>
</table>
<div style="max-width:520px;padding:18px 10px 0;font-size:12px;line-height:20px;color:#9a9aa3;
text-align:center">{not_read}You got this because you chatted with {e(name)}.
<a href="{e(stop, quote=True)}" style="color:#7c7c86">Stop these emails</a>{powered}</div>
</td></tr></table>{seen_image}
</body></html>"""
    return subject, text, body


async def _follow_up_allowed(project: Project, address: str) -> bool:
    redis = get_redis()
    key = f"instaflow:{project.id}:follow-up-email:{address.strip().lower()}"
    count = int(await redis.incr(key))
    if count == 1:
        await redis.expire(key, 86400)
    return count <= FOLLOW_UPS_PER_ADDRESS_PER_DAY


def can_email(project: Project, lead: Lead) -> bool:
    """Whether a reply this website visitor misses can reach them by email."""
    return bool(
        email_configured()
        and lead.channel == "web"
        and lead.email
        and not (lead.metadata_json or {}).get(OPTOUT_KEY)
        and project.widget_key
    )


async def email_missed_replies(
    db: AsyncSession,
    project: Project,
    lead: Lead,
    now_ms: int | None = None,
    follow_up: tuple[int, int] | None = None,
    answering: bool = False,
) -> bool:
    """Email the visitor every teammate reply they haven't read yet. True if one was sent.

    `follow_up`: when an automation carried on after a wait (from, to). What it sent then is
    included; its instant answers and the bot's are not, as the visitor was there for those.
    `answering`: they wrote by email, so what answered them then goes back by email at once.
    """
    meta = dict(lead.metadata_json or {})
    if not lead.email or not can_email(project, lead):
        return False
    # Two queued jobs for one chat must not both send.
    lock = f"instaflow:{project.id}:reply-email:{lead.subscriber_id}"
    if not await get_redis().set(lock, "1", nx=True, ex=120):
        return False
    try:
        after = max(int(meta.get("visitor_seen_at_ms") or 0), int(meta.get(SENT_UPTO_KEY) or 0))
        wanted = Message.role == "agent"
        if follow_up:
            wanted = or_(
                wanted, and_(Message.role == "bot", Message.created_at_ms.between(*follow_up))
            )
        unread = list(
            (
                await db.scalars(
                    select(Message)
                    .where(
                        Message.project_id == project.id,
                        Message.subscriber_id == lead.subscriber_id,
                        wanted,
                        Message.created_at_ms > after,
                    )
                    .order_by(Message.created_at_ms)
                    .limit(10)
                )
            ).all()
        )
        emailed = [m for m in unread if _line(m)]
        lines = [_line(m) for m in emailed]
        if not lines:
            return False
        if not await domain_accepts_mail(lead.email):
            return False
        automatic = all(m.role == "bot" for m in unread)
        if answering and not await bot_reply_allowed(project.id, lead.email.lower()):
            lead.needs_human = True  # too many automatic emails: a person should answer
            await db.commit()
            return False
        if automatic and not answering and not await _follow_up_allowed(project, lead.email):
            return False
        author = next((m.author for m in reversed(unread) if m.author), "")
        sender = await _sender(db, project, author)
        # The visitor's own last question, so they remember what the reply is about. A follow-up
        # speaks for itself, and an email or phone number they typed is not a question.
        said = [] if automatic and not answering else (
            await db.scalars(
                select(Message.text)
                .where(
                    Message.project_id == project.id,
                    Message.subscriber_id == lead.subscriber_id,
                    Message.role == "lead",
                    Message.created_at_ms <= unread[0].created_at_ms,
                )
                .order_by(Message.created_at_ms.desc())
                .limit(5)
            )
        ).all()
        asked = next((s for s in said if s and s.strip() and not _CONTACT_DETAIL.match(s)), None)
        sent_at = now_ms or int(time.time() * 1000)
        reply_time = await ticket_svc.reply_time(db, project.id, sent_at)
        reply, stop = continue_url(project, lead), stop_url(project, lead)
        tracked = mailbox_connected(project) and email_tracking.tracking_on(project)
        subject, text, body = _render(
            project, sender, asked, lines, reply, stop, reply_time,
            follow_up=automatic and not answering, replies_read=mailbox_connected(project),
            pixel=email_tracking.chat_open_url(project.id, emailed[-1]) if tracked else "",
        )
        headers = {
            "List-Unsubscribe": f"<{stop}>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        }
        if mailbox_connected(project):
            # Our sending address has no inbox: an ordinary reply goes to the support mailbox.
            headers["Reply-To"] = str(project.email_address)
        try:
            sent_ids = await send_email(
                lead.email,
                subject,
                text,
                body,
                from_name=project.name or "HelpAssist",
                headers=headers,
            )
        except Exception:  # noqa: BLE001 - a failed email must not break the worker
            logger.exception("Reply email to project %s chat failed", project.id)
            return False
        # Lock only now, after the send: take the latest details and change just these keys.
        await lock_lead(db, lead)
        meta = dict(lead.metadata_json or {})
        meta[SENT_UPTO_KEY] = max(m.created_at_ms for m in unread)
        meta["email_sent_at_ms"] = sent_at
        # An ordinary reply to this email finds its way back to this chat by these.
        meta[SENT_IDS_KEY] = [*(meta.get(SENT_IDS_KEY) or []), *(sent_ids or [])][-40:]
        lead.metadata_json = meta
        for m in emailed:
            m.emailed_at_ms = sent_at
        await db.commit()
        # The Inbox marks these replies "Emailed".
        await publish_inbox_event(
            project.id, lead.subscriber_id, "message.emailed", {"at_ms": sent_at}
        )
        return True
    finally:
        await get_redis().delete(lock)
