"""Email channel: read a project's support mailbox and reply from it.

The brand connects its own mailbox (Gmail, Zoho, ...) with an app password. HelpAssist reads
only one folder of it (a Gmail label, "HelpAssist" by default) over IMAP, and sends replies
over the mailbox's own SMTP, so customers see a normal email from support@brand.com.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import html
import imaplib
import logging
import re
import smtplib
import ssl
from dataclasses import dataclass, field
from email import message_from_bytes, policy
from email.message import EmailMessage
from email.utils import formataddr, make_msgid, parseaddr
from typing import Any

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import get_settings

logger = logging.getLogger(__name__)

DEFAULT_FOLDER = "HelpAssist"
MAX_PER_CHECK = 25  # emails imported per mailbox per minute
MAX_EMAIL_BYTES = 15 * 1024 * 1024
MAX_ATTACHMENTS = 5
MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
MAX_TEXT = 6000
TIMEOUT = 25

# Ready-made server settings, so a brand only types its address and app password.
PROVIDERS: dict[str, dict[str, Any]] = {
    "gmail": {"label": "Gmail / Google Workspace", "imap": ("imap.gmail.com", 993),
              "smtp": ("smtp.gmail.com", 465)},
    "zoho": {"label": "Zoho Mail", "imap": ("imap.zoho.com", 993), "smtp": ("smtp.zoho.com", 465)},
    "zoho_in": {"label": "Zoho Mail (India)", "imap": ("imap.zoho.in", 993),
                "smtp": ("smtp.zoho.in", 465)},
    "yahoo": {"label": "Yahoo Mail", "imap": ("imap.mail.yahoo.com", 993),
              "smtp": ("smtp.mail.yahoo.com", 465)},
    "hostinger": {"label": "Hostinger Email", "imap": ("imap.hostinger.com", 993),
                  "smtp": ("smtp.hostinger.com", 465)},
    "outlook": {"label": "Outlook / Microsoft 365", "imap": ("outlook.office365.com", 993),
                "smtp": ("smtp.office365.com", 587)},
}


class MailboxError(Exception):
    """Something the team can fix (wrong password, missing label...), in plain words."""


# --- Password encryption ------------------------------------------------------------------------


def _fernet() -> Fernet:
    secret = get_settings().SESSION_SECRET.encode()
    key = base64.urlsafe_b64encode(hashlib.sha256(b"helpassist-mailbox:" + secret).digest())
    return Fernet(key)


def encrypt_password(password: str) -> str:
    return _fernet().encrypt(password.encode()).decode()


def decrypt_password(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode()).decode()
    except (InvalidToken, ValueError) as exc:
        raise MailboxError("Saved password can't be read. Please reconnect the mailbox.") from exc


# --- Settings -----------------------------------------------------------------------------------


@dataclass
class MailboxConfig:
    address: str
    username: str
    password: str
    imap_host: str
    imap_port: int
    smtp_host: str
    smtp_port: int
    folder: str = DEFAULT_FOLDER
    from_name: str = ""


def config_from_settings(address: str, es: dict[str, Any]) -> MailboxConfig:
    return MailboxConfig(
        address=address,
        username=str(es.get("username") or address),
        password=decrypt_password(str(es.get("password_enc") or "")),
        imap_host=str(es.get("imap_host") or ""),
        imap_port=int(es.get("imap_port") or 993),
        smtp_host=str(es.get("smtp_host") or ""),
        smtp_port=int(es.get("smtp_port") or 465),
        folder=str(es.get("folder") or DEFAULT_FOLDER),
        from_name=str(es.get("from_name") or ""),
    )


# --- IMAP (reading) -----------------------------------------------------------------------------


def _quote_folder(name: str) -> str:
    return '"' + name.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _imap_login(cfg: MailboxConfig) -> imaplib.IMAP4_SSL:
    try:
        imap = imaplib.IMAP4_SSL(
            cfg.imap_host, cfg.imap_port, ssl_context=ssl.create_default_context(), timeout=TIMEOUT
        )
    except (OSError, imaplib.IMAP4.error) as exc:
        raise MailboxError(f"Can't reach the mail server {cfg.imap_host}.") from exc
    try:
        imap.login(cfg.username, cfg.password)
    except imaplib.IMAP4.error as exc:
        _safe_logout(imap)
        raise MailboxError(
            "The mailbox rejected the login. Check the address and app password "
            "(a normal password won't work)."
        ) from exc
    return imap


def _safe_logout(imap: imaplib.IMAP4) -> None:
    with contextlib.suppress(Exception):  # closing a broken connection
        imap.logout()


def _select(imap: imaplib.IMAP4_SSL, folder: str) -> tuple[int, int]:
    """Open the folder read-only (emails stay unread) and return (uidvalidity, uidnext)."""
    typ, _ = imap.select(_quote_folder(folder), readonly=True)
    if typ != "OK":
        raise MailboxError(
            f'The label "{folder}" wasn\'t found in this mailbox. Create it (and a filter that '
            "puts support emails in it), then try again."
        )
    validity = _status_number(imap, folder, "UIDVALIDITY")
    uidnext = _status_number(imap, folder, "UIDNEXT")
    return validity, uidnext


def _status_number(imap: imaplib.IMAP4_SSL, folder: str, item: str) -> int:
    typ, data = imap.status(_quote_folder(folder), f"({item})")
    if typ == "OK" and data and data[0]:
        raw = data[0].decode() if isinstance(data[0], bytes) else str(data[0])
        found = re.search(rf"{item}\s+(\d+)", raw)
        if found:
            return int(found.group(1))
    return 0


def _smtp_login_check(cfg: MailboxConfig) -> None:
    try:
        with _smtp(cfg):
            pass
    except smtplib.SMTPAuthenticationError as exc:
        raise MailboxError(
            "The mail server refused to let us send. Check the app password."
        ) from exc
    except (OSError, smtplib.SMTPException) as exc:
        raise MailboxError(f"Can't reach the sending server {cfg.smtp_host}.") from exc


def check_connection_sync(cfg: MailboxConfig) -> tuple[int, int]:
    """Log in to read and to send. Returns (uidvalidity, uidnext) of the folder."""
    imap = _imap_login(cfg)
    try:
        result = _select(imap, cfg.folder)
    finally:
        _safe_logout(imap)
    _smtp_login_check(cfg)
    return result


async def check_connection(cfg: MailboxConfig) -> tuple[int, int]:
    return await asyncio.to_thread(check_connection_sync, cfg)


@dataclass
class FetchResult:
    uidvalidity: int
    last_uid: int
    raws: list[tuple[int, bytes]] = field(default_factory=list)


def fetch_new_sync(cfg: MailboxConfig, last_uid: int, uidvalidity: int) -> FetchResult:
    """Emails that arrived in the folder after `last_uid`, oldest first."""
    imap = _imap_login(cfg)
    try:
        validity, uidnext = _select(imap, cfg.folder)
        if uidvalidity and validity != uidvalidity:
            # The folder was recreated: start over from now rather than re-import old mail.
            return FetchResult(validity, max(0, uidnext - 1))
        if uidnext and uidnext - 1 <= last_uid:
            return FetchResult(validity, last_uid)
        typ, data = imap.uid("search", f"UID {last_uid + 1}:*")
        if typ != "OK":
            return FetchResult(validity, last_uid)
        uids = sorted(int(x) for x in (data[0] or b"").split() if int(x) > last_uid)
        result = FetchResult(validity, last_uid)
        for uid in uids[:MAX_PER_CHECK]:
            result.raws.append((uid, _fetch_one(imap, uid)))
            result.last_uid = uid
        return result
    finally:
        _safe_logout(imap)


def _fetch_one(imap: imaplib.IMAP4_SSL, uid: int) -> bytes:
    typ, data = imap.uid("fetch", str(uid), "(RFC822.SIZE)")
    size = 0
    if typ == "OK" and data and data[0]:
        raw = data[0].decode() if isinstance(data[0], bytes) else str(data[0])
        found = re.search(r"RFC822\.SIZE\s+(\d+)", raw)
        size = int(found.group(1)) if found else 0
    part = "BODY.PEEK[HEADER]" if size > MAX_EMAIL_BYTES else "BODY.PEEK[]"
    typ, data = imap.uid("fetch", str(uid), f"({part})")
    for item in data or []:
        if isinstance(item, tuple) and len(item) == 2 and isinstance(item[1], bytes):
            return item[1]
    return b""


async def fetch_new(cfg: MailboxConfig, last_uid: int, uidvalidity: int) -> FetchResult:
    return await asyncio.to_thread(fetch_new_sync, cfg, last_uid, uidvalidity)


# --- Parsing ------------------------------------------------------------------------------------


@dataclass
class InboundEmail:
    message_id: str
    from_email: str
    from_name: str
    subject: str
    text: str
    in_reply_to: str
    references: list[str]
    attachments: list[tuple[str, str, bytes]]  # (filename, content type, bytes)
    automated: bool
    too_large: bool = False


_NOREPLY = re.compile(r"^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce)", re.I)
_QUOTE_HEADERS = [
    re.compile(r"\n[^\n]*On [^\n]{0,300}(?:\n[^\n]{0,200})?wrote:\s*\n", re.I),
    re.compile(r"\n-{2,}\s*Original Message\s*-{2,}", re.I),
    re.compile(r"\n_{5,}\s*\nFrom: ", re.I),
    re.compile(r"\nFrom: [^\n]+\n(?:Sent|Date): [^\n]+\n", re.I),
]


def _is_automated(msg: Any, sender: str) -> bool:
    """Auto-replies, newsletters and bounces: never answer them (no reply loops)."""
    auto = str(msg.get("Auto-Submitted") or "").strip().lower()
    if auto and auto != "no":
        return True
    if str(msg.get("Precedence") or "").strip().lower() in {"bulk", "list", "junk", "auto_reply"}:
        return True
    for header in ("List-Id", "List-Unsubscribe", "X-Autoreply", "X-Autorespond",
                   "X-Auto-Response-Suppress"):
        if msg.get(header):
            return True
    return bool(_NOREPLY.match(sender.split("@", 1)[0]))


def strip_quoted(text: str) -> str:
    """Keep only what the customer just wrote, not the earlier emails quoted below it."""
    text = text.replace("\r\n", "\n")
    cut = len(text)
    for pattern in _QUOTE_HEADERS:
        found = pattern.search("\n" + text)
        if found:
            cut = min(cut, max(0, found.start() - 1))
    lines = [ln for ln in text[:cut].split("\n") if not ln.lstrip().startswith(">")]
    out = "\n".join(lines).strip()
    out = re.sub(r"\n{3,}", "\n\n", out)
    return out or text.strip()


def _ids(value: Any) -> list[str]:
    return re.findall(r"<[^<>\s]+>", str(value or ""))


def parse_email(raw: bytes) -> InboundEmail | None:
    try:
        msg = message_from_bytes(raw, policy=policy.default)
    except Exception:  # noqa: BLE001 - a broken email is skipped, not fatal
        return None
    name, addr = parseaddr(str(msg.get("From") or ""))
    addr = addr.strip().lower()
    if "@" not in addr:
        return None
    body_text = ""
    attachments: list[tuple[str, str, bytes]] = []
    too_large = False
    if msg.is_multipart() or msg.get_content_maintype() == "text":
        body = msg.get_body(preferencelist=("plain", "html"))
        if body is not None:
            try:
                content = body.get_content()
            except (LookupError, ValueError):
                content = ""
            if body.get_content_subtype() == "html":
                from app.services.help_center import html_to_text

                content = html_to_text(str(content))
            body_text = strip_quoted(str(content))
        for part in msg.iter_attachments():
            if len(attachments) >= MAX_ATTACHMENTS:
                break
            try:
                payload = part.get_payload(decode=True)
                data = payload if isinstance(payload, bytes) else b""
            except (LookupError, ValueError):
                continue
            # Tiny inline images are usually signature logos: leave them out.
            if not data or len(data) > MAX_ATTACHMENT_BYTES:
                continue
            is_logo = part.get_content_maintype() == "image" and len(data) < 20_000
            if part.get("Content-ID") and is_logo:
                continue
            attachments.append(
                (str(part.get_filename() or "attachment"), part.get_content_type(), data)
            )
    else:
        too_large = True
    message_id = (_ids(msg.get("Message-ID")) or [""])[0]
    return InboundEmail(
        message_id=message_id,
        from_email=addr,
        from_name=" ".join(str(name or "").split())[:120],
        subject=" ".join(str(msg.get("Subject") or "").split())[:300],
        text=body_text[:MAX_TEXT],
        in_reply_to=(_ids(msg.get("In-Reply-To")) or [""])[0],
        references=_ids(msg.get("References"))[-20:],
        attachments=attachments,
        automated=_is_automated(msg, addr),
        too_large=too_large or (not body_text and not attachments and not msg.is_multipart()
                                and len(raw) >= MAX_EMAIL_BYTES),
    )


# --- SMTP (sending) -----------------------------------------------------------------------------


def _smtp(cfg: MailboxConfig) -> smtplib.SMTP:
    context = ssl.create_default_context()
    smtp: smtplib.SMTP
    if cfg.smtp_port == 465:
        smtp = smtplib.SMTP_SSL(cfg.smtp_host, cfg.smtp_port, timeout=TIMEOUT, context=context)
    else:
        smtp = smtplib.SMTP(cfg.smtp_host, cfg.smtp_port, timeout=TIMEOUT)
        smtp.starttls(context=context)
    smtp.login(cfg.username, cfg.password)
    return smtp


def reply_subject(subject: str) -> str:
    subject = subject.strip() or "Your message"
    return subject if re.match(r"^\s*re\s*:", subject, re.I) else f"Re: {subject}"


_URL = re.compile(r"(https?://[^\s<>\"]+)")


_BOLD = re.compile(r"\*\*(.+?)\*\*")
_BULLET = re.compile(r"^(\s*)[*-]\s+", re.M)


def plain_text(text: str) -> str:
    """Chat formatting (**bold**, * bullets) as tidy plain text for the email."""
    return _BULLET.sub(r"\1• ", _BOLD.sub(r"\1", text))


def _html_body(text: str) -> str:
    escaped = _BULLET.sub(r"\1• ", html.escape(text))
    escaped = _BOLD.sub(r"<strong>\1</strong>", escaped)
    linked = _URL.sub(r'<a href="\1">\1</a>', escaped)
    return (
        "<div style=\"font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;"
        "color:#111\">" + linked.replace("\n", "<br>") + "</div>"
    )


def build_reply(
    cfg: MailboxConfig,
    to: str,
    subject: str,
    text: str,
    in_reply_to: str,
    references: list[str],
    automated: bool,
) -> EmailMessage:
    msg = EmailMessage()
    name = " ".join((cfg.from_name or "").split())[:80]
    msg["From"] = formataddr((name, cfg.address)) if name else cfg.address
    msg["To"] = to
    msg["Subject"] = reply_subject(subject)[:250]
    msg["Message-ID"] = make_msgid(domain=cfg.address.rsplit("@", 1)[-1])
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
    refs = [r for r in references if r][-20:]
    if in_reply_to and in_reply_to not in refs:
        refs.append(in_reply_to)
    if refs:
        msg["References"] = " ".join(refs)
    if automated:
        # Tells other mail robots this is an automatic answer, so they don't answer back.
        msg["Auto-Submitted"] = "auto-replied"
    msg.set_content(plain_text(text))
    msg.add_alternative(_html_body(text), subtype="html")
    return msg


def send_sync(cfg: MailboxConfig, msg: EmailMessage) -> None:
    try:
        with _smtp(cfg) as smtp:
            smtp.send_message(msg)
    except smtplib.SMTPAuthenticationError as exc:
        raise MailboxError("The mail server refused to send. Reconnect the mailbox.") from exc
    except (OSError, smtplib.SMTPException) as exc:
        raise MailboxError(f"Sending the email failed: {exc.__class__.__name__}.") from exc


async def send(cfg: MailboxConfig, msg: EmailMessage) -> None:
    await asyncio.to_thread(send_sync, cfg, msg)
