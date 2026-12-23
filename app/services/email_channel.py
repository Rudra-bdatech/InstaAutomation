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
import ipaddress
import logging
import re
import smtplib
import socket
import ssl
from collections.abc import Callable
from dataclasses import dataclass, field
from email import message_from_bytes, policy
from email.message import EmailMessage
from email.utils import formataddr, getaddresses, make_msgid, parseaddr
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
MAX_CC = 10  # people copied on one conversation
MAX_SIGNATURE = 500
TIMEOUT = 25

# Ready-made server settings, so a brand only types its address and app password.
PROVIDERS: dict[str, dict[str, Any]] = {
    "gmail": {
        "label": "Gmail / Google Workspace",
        "imap": ("imap.gmail.com", 993),
        "smtp": ("smtp.gmail.com", 465),
    },
    "zoho": {"label": "Zoho Mail", "imap": ("imap.zoho.com", 993), "smtp": ("smtp.zoho.com", 465)},
    "zoho_in": {
        "label": "Zoho Mail (India)",
        "imap": ("imap.zoho.in", 993),
        "smtp": ("smtp.zoho.in", 465),
    },
    "yahoo": {
        "label": "Yahoo Mail",
        "imap": ("imap.mail.yahoo.com", 993),
        "smtp": ("smtp.mail.yahoo.com", 465),
    },
    "hostinger": {
        "label": "Hostinger Email",
        "imap": ("imap.hostinger.com", 993),
        "smtp": ("smtp.hostinger.com", 465),
    },
    "outlook": {
        "label": "Outlook / Microsoft 365",
        "imap": ("outlook.office365.com", 993),
        "smtp": ("smtp.office365.com", 587),
    },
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
    # Set for "Sign in with Microsoft" mailboxes: a short-lived key used instead of a password.
    oauth_token: str = ""


def uses_microsoft(es: dict[str, Any]) -> bool:
    return es.get("auth") == "microsoft"


def xoauth2(cfg: MailboxConfig) -> str:
    """The XOAUTH2 login line for IMAP and SMTP (the libraries base64-encode it)."""
    return f"user={cfg.username}\x01auth=Bearer {cfg.oauth_token}\x01\x01"


def config_from_settings(address: str, es: dict[str, Any]) -> MailboxConfig:
    return MailboxConfig(
        address=address,
        username=str(es.get("username") or address),
        password="" if uses_microsoft(es) else decrypt_password(str(es.get("password_enc") or "")),
        imap_host=str(es.get("imap_host") or ""),
        imap_port=int(es.get("imap_port") or 993),
        smtp_host=str(es.get("smtp_host") or ""),
        smtp_port=int(es.get("smtp_port") or 465),
        folder=str(es.get("folder") or DEFAULT_FOLDER),
        from_name=str(es.get("from_name") or ""),
    )


# --- IMAP (reading) -----------------------------------------------------------------------------


def assert_public_host(host: str, port: int) -> None:
    """Mail servers must be on the internet, never inside our own network.

    Stops the "Other" server option from being pointed at our database, Redis or cloud
    metadata addresses.
    """
    try:
        infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except (OSError, UnicodeError) as exc:
        raise MailboxError(f"The mail server {host} doesn't exist.") from exc
    for info in infos:
        ip = ipaddress.ip_address(str(info[4][0]).split("%", 1)[0])
        if not ip.is_global or ip.is_multicast:
            raise MailboxError(f"The mail server {host} isn't a public internet address.")


def _quote_folder(name: str) -> str:
    return '"' + name.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _imap_login(cfg: MailboxConfig) -> imaplib.IMAP4_SSL:
    assert_public_host(cfg.imap_host, cfg.imap_port)
    try:
        imap = imaplib.IMAP4_SSL(
            cfg.imap_host, cfg.imap_port, ssl_context=ssl.create_default_context(), timeout=TIMEOUT
        )
    except (OSError, imaplib.IMAP4.error) as exc:
        raise MailboxError(f"Can't reach the mail server {cfg.imap_host}.") from exc
    try:
        if cfg.oauth_token:
            imap.authenticate("XOAUTH2", lambda _challenge: xoauth2(cfg).encode())
        else:
            imap.login(cfg.username, cfg.password)
    except imaplib.IMAP4.error as exc:
        _safe_logout(imap)
        if cfg.oauth_token:
            raise MailboxError(
                "Microsoft refused the sign-in. Click Sign in with Microsoft again. If it keeps "
                "failing, ask your Microsoft 365 admin to turn on IMAP for this mailbox."
            ) from exc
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
        if _smtp_turned_off(exc):
            raise MailboxError(SMTP_OFF_MESSAGE) from exc
        if cfg.oauth_token:
            raise MailboxError(
                "Microsoft refused to let us send. Click Sign in with Microsoft again."
            ) from exc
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
    unverified: bool = False  # failed the mailbox's sender checks: may be a fake sender
    blocked_files: list[str] = field(default_factory=list)  # attachments left out for safety
    # Everyone else on the email (To + Cc), lower-cased, without the sender.
    others: list[str] = field(default_factory=list)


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
    for header in (
        "List-Id",
        "List-Unsubscribe",
        "X-Autoreply",
        "X-Autorespond",
        "X-Auto-Response-Suppress",
    ):
        if msg.get(header):
            return True
    return bool(_NOREPLY.match(sender.split("@", 1)[0]))


def _failed_sender_checks(msg: Any) -> bool:
    """True when the receiving mail server says the From address is probably fake.

    Gmail, Zoho, Outlook and others add an Authentication-Results header with the results
    of their SPF, DKIM and DMARC checks. The top one is from the brand's own mail server.
    """
    header = msg.get("Authentication-Results")
    if not header:
        return False  # no verdict: don't guess
    text = str(header).lower()
    if re.search(r"\bdmarc=fail", text):
        return True
    spf_bad = re.search(r"\bspf=(fail|softfail)", text) is not None
    dkim_ok = re.search(r"\bdkim=pass", text) is not None
    return spf_bad and not dkim_ok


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


# Files customers may send. Anything else (programs, scripts, web pages, SVG images, archives)
# stays in the mailbox: it could be harmful, and it would be hosted on our Cloudinary.
SAFE_EXTENSIONS = {
    "jpg",
    "jpeg",
    "png",
    "gif",
    "webp",
    "heic",
    "heif",
    "bmp",
    "mp4",
    "mov",
    "webm",
    "m4v",
    "pdf",
    "txt",
    "csv",
    "rtf",
    "doc",
    "docx",
    "xls",
    "xlsx",
    "ppt",
    "pptx",
    "odt",
    "ods",
    "odp",
    "mp3",
    "m4a",
    "wav",
    "ogg",
}


def safe_filename(name: str) -> str:
    """A tidy file name: letters, digits, dots, dashes and underscores only."""
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    base = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    if "." in base:
        stem, ext = base.rsplit(".", 1)
        base = f"{stem[:70]}.{ext[:8]}"
    return base[:80] or "attachment"


def attachment_allowed(filename: str, content_type: str) -> bool:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in SAFE_EXTENSIONS:
        return False
    return "svg" not in content_type.lower() and "html" not in content_type.lower()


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
    blocked: list[str] = []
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
            filename = safe_filename(str(part.get_filename() or "attachment"))
            if not attachment_allowed(filename, part.get_content_type()):
                blocked.append(filename)
                continue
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
            attachments.append((filename, part.get_content_type(), data))
    else:
        too_large = True
    message_id = (_ids(msg.get("Message-ID")) or [""])[0]
    others: list[str] = []
    for _, other in getaddresses(
        [str(v) for v in (msg.get_all("To") or []) + (msg.get_all("Cc") or [])]
    ):
        other = other.strip().lower()
        if valid_address(other) and other != addr and other not in others:
            others.append(other)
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
        unverified=_failed_sender_checks(msg),
        blocked_files=blocked[:10],
        others=others[:30],
        too_large=too_large
        or (
            not body_text
            and not attachments
            and not msg.is_multipart()
            and len(raw) >= MAX_EMAIL_BYTES
        ),
    )


# --- SMTP (sending) -----------------------------------------------------------------------------


def _smtp(cfg: MailboxConfig) -> smtplib.SMTP:
    assert_public_host(cfg.smtp_host, cfg.smtp_port)
    context = ssl.create_default_context()
    smtp: smtplib.SMTP
    if cfg.smtp_port == 465:
        smtp = smtplib.SMTP_SSL(cfg.smtp_host, cfg.smtp_port, timeout=TIMEOUT, context=context)
    else:
        smtp = smtplib.SMTP(cfg.smtp_host, cfg.smtp_port, timeout=TIMEOUT)
        smtp.starttls(context=context)
    if cfg.oauth_token:
        smtp.ehlo()
        smtp.auth("XOAUTH2", lambda challenge=None: xoauth2(cfg), initial_response_ok=True)
    else:
        smtp.login(cfg.username, cfg.password)
    return smtp


# Microsoft 365 answers this when the company has switched off sending from apps.
_SMTP_OFF_MARKERS = (b"5.7.139", b"SmtpClientAuthentication")
SMTP_OFF_MESSAGE = (
    "This mailbox isn't allowed to send from apps. Ask your Microsoft 365 admin to turn on "
    "Authenticated SMTP for it (Microsoft 365 admin center → Users → Mail → Manage email apps)."
)


def _smtp_turned_off(exc: smtplib.SMTPAuthenticationError) -> bool:
    detail = exc.smtp_error if isinstance(exc.smtp_error, bytes) else str(exc.smtp_error).encode()
    return any(marker in detail for marker in _SMTP_OFF_MARKERS)


def reply_subject(subject: str) -> str:
    subject = subject.strip() or "Your message"
    return subject if re.match(r"^\s*re\s*:", subject, re.I) else f"Re: {subject}"


_URL = re.compile(r"(https?://[^\s<>\"]+)")


_BOLD = re.compile(r"\*\*(.+?)\*\*")
_ITALIC = re.compile(r"(?<![\w*])_([^_\n]+?)_(?!\w)")
_LINK = re.compile(r"\[([^\]\n]+)\]\((https?://[^\s)]+)\)")
_BULLET = re.compile(r"^(\s*)[*-]\s+", re.M)


def plain_text(text: str) -> str:
    """Chat formatting (**bold**, _italic_, [links](url), * bullets) as tidy plain text."""
    text = _LINK.sub(r"\1 (\2)", text)
    return _BULLET.sub(r"\1• ", _ITALIC.sub(r"\1", _BOLD.sub(r"\1", text)))


POWERED_BY = "Powered by HelpAssist"
# The space keeps it apart from the message in Gmail's one-line preview, which joins blocks.
_POWERED_BY_HTML = (
    '&nbsp;<div style="margin-top:18px;font-size:11px;color:#9ca3af">Powered by '
    '<b style="font-weight:600;color:#8b909c">HelpAssist</b></div>'
)


def _html_body(
    text: str,
    wrap_link: Callable[[str], str] | None = None,
    pixel: str = "",
    powered_by: bool = False,
) -> str:
    """The reply as simple HTML. `wrap_link` routes links through click tracking, and
    `pixel` is the "opened" image's address (both only when tracking is on)."""
    escaped = _BULLET.sub(r"\1• ", html.escape(text, quote=False))
    # Links are set aside first, so bold/italic rules never touch their addresses.
    links: list[str] = []

    def keep(html_link: str) -> str:
        links.append(html_link)
        return f"\x00{len(links) - 1}\x00"

    def href(raw: str) -> str:
        target = html.unescape(raw)
        return html.escape(wrap_link(target) if wrap_link else target, quote=True)

    def named(m: re.Match[str]) -> str:
        return keep(f'<a href="{href(m.group(2))}">{m.group(1)}</a>')

    def bare(m: re.Match[str]) -> str:
        return keep(f'<a href="{href(m.group(1))}">{m.group(1)}</a>')

    escaped = _URL.sub(bare, _LINK.sub(named, escaped))
    escaped = _ITALIC.sub(r"<em>\1</em>", _BOLD.sub(r"<strong>\1</strong>", escaped))
    linked = re.sub(r"\x00(\d+)\x00", lambda m: links[int(m.group(1))], escaped)
    image = (
        f'<img src="{html.escape(pixel, quote=True)}" width="1" height="1" alt="" '
        'style="display:block;width:1px;height:1px;border:0">'
        if pixel
        else ""
    )
    return (
        '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;'
        'color:#111">' + linked.replace("\n", "<br>")
        + (_POWERED_BY_HTML if powered_by else "") + image + "</div>"
    )


_EMAIL = re.compile(
    r"^[^@\s<>\"(),;:]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9-]+)+$"
)


def valid_address(value: str) -> bool:
    return len(value) <= 254 and bool(_EMAIL.match(value))


def clean_cc(values: list[str], skip: set[str]) -> list[str]:
    """Valid, unique, lower-cased addresses, leaving out `skip` (the mailbox, the customer)."""
    out: list[str] = []
    for v in values:
        v = str(v).strip().lower()
        if valid_address(v) and v not in skip and v not in out:
            out.append(v)
    return out[:MAX_CC]


def with_signature(text: str, signature: str, name: str) -> str:
    """Add the mailbox's signature under the reply; {name} becomes who sent it."""
    sig = (signature or "").strip()
    if not sig:
        return text
    sig = sig.replace("{name}", name or "").strip()
    return f"{text.rstrip()}\n\n{sig}" if sig else text


def build_reply(
    cfg: MailboxConfig,
    to: str,
    subject: str,
    text: str,
    in_reply_to: str,
    references: list[str],
    automated: bool,
    cc: list[str] | None = None,
    bcc: list[str] | None = None,
    message_id: str = "",
    wrap_link: Callable[[str], str] | None = None,
    pixel: str = "",
    powered_by: bool = False,
) -> EmailMessage:
    msg = EmailMessage()
    name = " ".join((cfg.from_name or "").split())[:80]
    msg["From"] = formataddr((name, cfg.address)) if name else cfg.address
    msg["To"] = to
    copies = clean_cc(cc or [], {to.lower(), cfg.address.lower()})
    if copies:
        msg["Cc"] = ", ".join(copies)
    # smtplib delivers to Bcc addresses and strips the header, so nobody else sees them.
    hidden = clean_cc(bcc or [], {to.lower(), cfg.address.lower(), *copies})
    if hidden:
        msg["Bcc"] = ", ".join(hidden)
    msg["Subject"] = reply_subject(subject)[:250]
    msg["Message-ID"] = message_id or new_message_id(cfg.address)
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
    msg.set_content(plain_text(text) + (f"\n\n{POWERED_BY}" if powered_by else ""))
    msg.add_alternative(_html_body(text, wrap_link, pixel, powered_by), subtype="html")
    return msg


def new_message_id(address: str) -> str:
    return make_msgid(domain=address.rsplit("@", 1)[-1])


# --- Bounces ("Mail delivery failed") ------------------------------------------------------------


@dataclass
class Bounce:
    original_ids: list[str]  # Message-IDs of the email that couldn't be delivered
    recipient: str
    reason: str
    final: bool  # False: only delayed, the server keeps trying


_BOUNCE_SUBJECT = re.compile(
    r"undeliver|delivery status|delivery (has )?fail|failure notice|returned mail|"
    r"mail delivery|could not be delivered|not delivered",
    re.I,
)
_DAEMON = re.compile(r"^(mailer-daemon|postmaster|mail-daemon|bounces?)\b", re.I)


_STATUS_REASONS = {
    "5.1.1": "The address doesn't exist",
    "5.1.0": "The address doesn't exist",
    "5.1.6": "The address doesn't exist",
    "5.1.10": "The address doesn't exist",
    "5.1.2": "The email domain doesn't exist",
    "5.4.4": "The email domain doesn't exist",
    "5.2.2": "Their mailbox is full",
    "4.2.2": "Their mailbox is full",
    "5.2.1": "Their mailbox is turned off",
    "5.2.3": "The email was too large",
    "5.3.4": "The email was too large",
}


def _bounce_reason(status: str, diagnostic: str) -> str:
    """A short, plain reason. The status code is exact; the server's words are a fallback."""
    s, d = status.strip(), diagnostic.lower()
    if s in _STATUS_REASONS:
        return _STATUS_REASONS[s]
    if s.startswith("5.7"):
        return "Their mail server blocked it"
    if re.search(r"quota|mailbox (is )?full", d):
        return "Their mailbox is full"
    if re.search(
        r"does not exist|doesn't exist|user unknown|no such user|unknown user|"
        r"invalid recipient|recipient rejected|address rejected|unrouteable",
        d,
    ):
        return "The address doesn't exist"
    if re.search(r"block|spam|policy|denied", d):
        return "Their mail server blocked it"
    return "Their mail server refused it"


def parse_bounce(raw: bytes) -> Bounce | None:
    """A "Mail delivery failed" report about an email we sent, or None for normal email."""
    try:
        msg = message_from_bytes(raw, policy=policy.default)
    except Exception:  # noqa: BLE001
        return None
    sender = parseaddr(str(msg.get("From") or ""))[1].lower()
    is_report = (
        msg.get_content_type() == "multipart/report"
        and str(msg.get_param("report-type", "", header="content-type")).lower()
        == "delivery-status"
    )
    looks_like = bool(_DAEMON.match(sender.split("@", 1)[0])) and bool(
        _BOUNCE_SUBJECT.search(str(msg.get("Subject") or ""))
    )
    if not (is_report or looks_like):
        return None
    ids: list[str] = []
    recipient = status = diagnostic = ""
    actions: list[str] = []
    texts: list[str] = []
    for part in msg.walk():
        ctype = part.get_content_type()
        if ctype == "message/delivery-status":
            for block in part.get_payload() or []:
                if not hasattr(block, "get"):
                    continue
                action = str(block.get("Action") or "").strip().lower()
                if action:
                    actions.append(action)
                if block.get("Final-Recipient") and not recipient:
                    recipient = str(block.get("Final-Recipient")).split(";")[-1].strip().lower()
                if block.get("Status") and not status:
                    status = str(block.get("Status")).strip()
                if block.get("Diagnostic-Code") and not diagnostic:
                    diagnostic = " ".join(str(block.get("Diagnostic-Code")).split())[:300]
        elif ctype == "message/rfc822":
            for inner in part.get_payload() or []:
                if hasattr(inner, "get"):
                    ids += _ids(inner.get("Message-ID"))
        elif ctype in ("text/rfc822-headers", "text/plain"):
            try:
                texts.append(str(part.get_content()))
            except (LookupError, ValueError):
                pass
    for text in texts:  # the original's headers, quoted in the report
        for found in re.findall(r"^Message-ID:\s*(<[^<>\s]+>)", text, re.I | re.M):
            ids.append(found)
    ids += _ids(msg.get("In-Reply-To")) + _ids(msg.get("References"))
    own = set(_ids(msg.get("Message-ID")))
    ids = [i for i in dict.fromkeys(ids) if i not in own]
    if not ids:
        return None
    final = not actions or "failed" in actions
    return Bounce(
        original_ids=ids[:10],
        recipient=recipient[:254],
        reason=_bounce_reason(status, diagnostic),
        final=final,
    )


def send_sync(cfg: MailboxConfig, msg: EmailMessage) -> None:
    try:
        with _smtp(cfg) as smtp:
            smtp.send_message(msg)
    except smtplib.SMTPAuthenticationError as exc:
        if _smtp_turned_off(exc):
            raise MailboxError(SMTP_OFF_MESSAGE) from exc
        raise MailboxError("The mail server refused to send. Reconnect the mailbox.") from exc
    except (OSError, smtplib.SMTPException) as exc:
        raise MailboxError(f"Sending the email failed: {exc.__class__.__name__}.") from exc


async def send(cfg: MailboxConfig, msg: EmailMessage) -> None:
    await asyncio.to_thread(send_sync, cfg, msg)
