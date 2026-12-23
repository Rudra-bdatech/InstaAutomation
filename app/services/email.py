"""Sending email over SMTP (Amazon SES in production, SocketLabs in development)."""

import asyncio
import logging
import re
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


class _KeepsAnswer:
    """Remembers what the mail server said when it accepted the email."""

    accepted = ""

    def data(self, msg):  # type: ignore[no-untyped-def]
        code, said = super().data(msg)  # type: ignore[misc]
        self.accepted = said.decode("utf-8", "replace") if isinstance(said, bytes) else str(said)
        return code, said


class _Smtp(_KeepsAnswer, smtplib.SMTP):
    pass


class _SmtpSsl(_KeepsAnswer, smtplib.SMTP_SSL):
    pass


def reply_keys(message_ids: list[str]) -> set[str]:
    """What to look for in `send_email`'s ids, given the ids an incoming email answers."""
    keys = set()
    for raw in message_ids:
        full = raw.strip().strip("<>")
        name, _, host = full.partition("@")
        keys.add(name if host.lower().endswith("amazonses.com") else full)
    return keys - {""}


def _send_sync(msg: EmailMessage) -> str:
    s = get_settings()
    context = ssl.create_default_context()
    if s.SMTP_PORT == 465:
        with _SmtpSsl(s.SMTP_HOST, s.SMTP_PORT, timeout=20, context=context) as smtp:
            if s.SMTP_USER:
                smtp.login(s.SMTP_USER, s.SMTP_PASS)
            smtp.send_message(msg)
            return smtp.accepted
    else:
        with _Smtp(s.SMTP_HOST, s.SMTP_PORT, timeout=20) as smtp:
            smtp.starttls(context=context)
            if s.SMTP_USER:
                smtp.login(s.SMTP_USER, s.SMTP_PASS)
            smtp.send_message(msg)
            return smtp.accepted


async def send_email(
    to: str,
    subject: str,
    text: str,
    html: str,
    from_name: str,
    headers: dict[str, str] | None = None,
) -> list[str]:
    """Send one email. Raises on SMTP errors.

    Returns the ids a reply can refer to it by: ours, and the one Amazon SES puts in its place
    (it answers "Ok <id>" and the email arrives as <id@region.amazonses.com>).
    """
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
    accepted = await asyncio.to_thread(_send_sync, msg)
    given = re.match(r"ok\s+([\w-]{20,})\s*$", accepted.strip(), re.I)
    return [str(msg["Message-ID"]).strip("<>"), *([given.group(1)] if given else [])]
