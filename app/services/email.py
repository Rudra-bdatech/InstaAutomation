"""Sending email over SMTP (Amazon SES in production, SocketLabs in development)."""

import asyncio
import logging
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formataddr, make_msgid

import dns.asyncresolver
import dns.exception

from app.core.config import get_settings

logger = logging.getLogger(__name__)


def email_configured() -> bool:
    s = get_settings()
    return bool(s.SMTP_HOST and s.SES_FROM_EMAIL)


async def domain_accepts_mail(email: str) -> bool:
    """True when the address's domain has mail servers.

    Bounces from made-up domains count against the shared SES account, so we only send
    where mail can actually be delivered.
    """
    domain = email.rsplit("@", 1)[-1].strip().lower()
    if not domain:
        return False
    try:
        answer = await dns.asyncresolver.resolve(domain, "MX", lifetime=5)
    except dns.exception.DNSException as exc:
        logger.info("No mail servers for %s: %s", domain, exc.__class__.__name__)
        return False
    # A "null MX" (a single record pointing at ".") means the domain takes no mail.
    return any(str(r.exchange).rstrip(".") for r in answer)


def _send_sync(msg: EmailMessage) -> None:
    s = get_settings()
    context = ssl.create_default_context()
    if s.SMTP_PORT == 465:
        with smtplib.SMTP_SSL(s.SMTP_HOST, s.SMTP_PORT, timeout=20, context=context) as smtp:
            if s.SMTP_USER:
                smtp.login(s.SMTP_USER, s.SMTP_PASS)
            smtp.send_message(msg)
    else:
        with smtplib.SMTP(s.SMTP_HOST, s.SMTP_PORT, timeout=20) as smtp:
            smtp.starttls(context=context)
            if s.SMTP_USER:
                smtp.login(s.SMTP_USER, s.SMTP_PASS)
            smtp.send_message(msg)


async def send_email(
    to: str,
    subject: str,
    text: str,
    html: str,
    from_name: str,
    headers: dict[str, str] | None = None,
) -> None:
    """Send one email. Raises on SMTP errors."""
    s = get_settings()
    msg = EmailMessage()
    safe_name = " ".join(from_name.split())[:80] or "HelpAssist"
    msg["From"] = formataddr((safe_name, s.SES_FROM_EMAIL))
    msg["To"] = to
    msg["Subject"] = " ".join(subject.split())[:200]
    msg["Message-ID"] = make_msgid(domain=s.SES_FROM_EMAIL.rsplit("@", 1)[-1])
    for name, value in (headers or {}).items():
        msg[name] = value
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")
    await asyncio.to_thread(_send_sync, msg)
