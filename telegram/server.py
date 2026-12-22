"""HelpAssist Telegram service: links Telegram accounts (like Telegram Desktop) and relays chats.

One Telethon client per project, logged in with a login code or a QR code. New private
messages go to the api (/api/internal/telegram/event); the api asks us to send replies.
Only the api may call us: every request carries TELEGRAM_SERVICE_SECRET.

Sessions live in DATA_DIR (a Docker volume): session-p<project>.session. They are full access
to the account, so they never leave this container.
"""

from __future__ import annotations

import asyncio
import hmac
import logging
import os
import time
from pathlib import Path
from typing import Any

import aiohttp
import segno
from aiohttp import web
from telethon import TelegramClient, events, errors
from telethon.tl import types

from lib import media_placeholder, person_name, safe_phone

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logging.getLogger("telethon").setLevel(logging.WARNING)
log = logging.getLogger("telegram")

# Own names only: Coolify hands every container the app's whole environment (PORT=8000...).
PORT = int(os.environ.get("TELEGRAM_PORT") or 4200)
SECRET = os.environ.get("TELEGRAM_SERVICE_SECRET", "")
API_ID = int(os.environ.get("TELEGRAM_API_ID") or 0)
API_HASH = os.environ.get("TELEGRAM_API_HASH", "")
API_URL = (os.environ.get("API_URL") or "http://api:8000").rstrip("/")
DATA_DIR = Path(os.environ.get("DATA_DIR") or "/data")

QR_SECONDS = 25  # a login QR lasts about 30 seconds; a fresh one is made before that
MAX_KNOWN = 5000


class Session:
    """One project's Telegram login and its live state."""

    def __init__(self, pid: int) -> None:
        self.pid = pid
        self.client: TelegramClient | None = None
        self.status = "off"  # off | starting | code | password | qr | linked | error
        self.qr: str | None = None
        self.phone = ""
        self.self_id = ""
        self.self_number = ""
        self.self_name = ""
        self.error = ""
        self.import_contacts = False
        self.qr_task: asyncio.Task[None] | None = None
        self.listening = False
        self.sent_ids: set[int] = set()
        # (chat, text) -> time: our own sends, so their echo isn't saved as "sent from phone".
        self.sending: dict[tuple[str, str], float] = {}

    def view(self) -> dict[str, Any]:
        return {
            "ready": bool(API_ID and API_HASH),
            "status": self.status,
            "qr": self.qr if self.status == "qr" else None,
            "self_number": self.self_number,
            "self_name": self.self_name,
            "error": self.error,
        }


sessions: dict[int, Session] = {}
http: aiohttp.ClientSession | None = None


def session_path(pid: int) -> str:
    return str(DATA_DIR / f"session-p{pid}")


def get(pid: int) -> Session:
    if pid not in sessions:
        sessions[pid] = Session(pid)
    return sessions[pid]


async def report(payload: dict[str, Any]) -> None:
    """Tell the api about a status change or a message (retried a few times)."""
    assert http is not None
    for attempt in range(4):
        try:
            async with http.post(
                f"{API_URL}/api/internal/telegram/event",
                json=payload,
                headers={"x-telegram-secret": SECRET},
                timeout=aiohttp.ClientTimeout(total=20),
            ) as res:
                if res.status < 500:
                    return
        except (aiohttp.ClientError, asyncio.TimeoutError):
            pass
        await asyncio.sleep(1 + attempt * 2)
    log.warning("p%s: could not reach the api for a %s event", payload.get("project_id"), payload.get("type"))


async def report_status(s: Session) -> None:
    await report(
        {
            "type": "status",
            "project_id": s.pid,
            "status": s.status,
            "self_number": s.self_number,
            "self_name": s.self_name,
            "error": s.error,
        }
    )


async def new_client(s: Session) -> TelegramClient:
    if s.client is not None:
        return s.client
    client = TelegramClient(
        session_path(s.pid),
        API_ID,
        API_HASH,
        device_model="HelpAssist",
        system_version="Server",
        app_version="1.0",
        flood_sleep_threshold=30,
    )
    await client.connect()
    s.client = client
    return client


async def on_linked(s: Session) -> None:
    """Logged in: remember who we are, listen for messages, and tell the api."""
    client = s.client
    assert client is not None
    me = await client.get_me()
    s.self_id = str(me.id)
    s.self_number = safe_phone(getattr(me, "phone", "") or "")
    s.self_name = person_name(me)
    s.status, s.qr, s.error = "linked", None, ""
    if not s.listening:
        s.listening = True
        client.add_event_handler(lambda e: handle_message(s, e), events.NewMessage())
    log.info("p%s: linked as %s", s.pid, s.self_id)
    await report_status(s)
    if s.import_contacts:
        s.import_contacts = False
        asyncio.create_task(import_contacts(s))


async def import_contacts(s: Session) -> None:
    """"Import existing chats": people already in this account's chats, whom the bot never answers."""
    client = s.client
    if client is None:
        return
    ids: list[str] = []
    try:
        async for dialog in client.iter_dialogs(limit=MAX_KNOWN):
            entity = dialog.entity
            if isinstance(entity, types.User) and not entity.bot and not entity.is_self:
                ids.append(str(entity.id))
    except Exception as exc:  # noqa: BLE001 - best effort, never breaks the login
        log.warning("p%s: listing chats failed: %s", s.pid, exc)
    await report({"type": "contacts", "project_id": s.pid, "ids": ids})


async def handle_message(s: Session, event: events.NewMessage.Event) -> None:
    try:
        if not event.is_private:
            return  # groups and channels: never
        msg = event.message
        chat = str(event.chat_id)
        if chat == s.self_id:
            return  # Saved Messages
        text = (msg.message or "").strip()
        if not text:
            text = media_placeholder(msg)
        if not text:
            return
        if event.out:
            if msg.id in s.sent_ids:
                s.sent_ids.discard(msg.id)
                return
            key = (chat, text)
            if key in s.sending:
                s.sending.pop(key, None)
                return
            await report(
                {"type": "message", "project_id": s.pid, "id": f"tg{chat}_{msg.id}", "chat": chat, "text": text, "from_me": True}
            )
            return
        sender = await event.get_sender()
        if not isinstance(sender, types.User) or sender.bot:
            return
        await report(
            {
                "type": "message",
                "project_id": s.pid,
                "id": f"tg{chat}_{msg.id}",
                "chat": chat,
                "name": person_name(sender),
                "username": sender.username or "",
                "number": safe_phone(sender.phone or ""),
                "text": text[:4000],
                "from_me": False,
            }
        )
    except Exception as exc:  # noqa: BLE001 - one bad message must not stop the listener
        log.warning("p%s: message skipped: %s", s.pid, exc)


async def qr_loop(s: Session) -> None:
    """Keep a fresh login QR on screen until it's scanned (or given up after ~5 minutes)."""
    client = s.client
    assert client is not None
    try:
        qr = await client.qr_login()
        for _ in range(12):
            s.qr = segno.make(qr.url, error="m").png_data_uri(scale=8, border=2, dark="#000", light="#fff")
            s.status = "qr"
            try:
                await qr.wait(QR_SECONDS)
                await on_linked(s)
                return
            except asyncio.TimeoutError:
                await qr.recreate()
        s.status, s.qr, s.error = "off", None, "The QR code wasn't scanned in time. Start again."
        await report_status(s)
    except errors.SessionPasswordNeededError:
        s.status, s.qr = "password", None
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        s.status, s.qr, s.error = "error", None, f"Telegram login failed: {exc}"
        await report_status(s)


async def start(s: Session, mode: str, phone: str, import_contacts_flag: bool, restart: bool) -> None:
    if restart or s.status in ("off", "error"):
        await stop_login(s)
    s.import_contacts = import_contacts_flag
    s.error = ""
    client = await new_client(s)
    if await client.is_user_authorized():
        if s.status != "linked":
            await on_linked(s)
        return
    if mode == "qr":
        if s.qr_task is None or s.qr_task.done():
            s.status = "starting"
            s.qr_task = asyncio.create_task(qr_loop(s))
            for _ in range(40):  # wait briefly so the first QR comes back with this call
                await asyncio.sleep(0.1)
                if s.status != "starting":
                    break
        return
    s.phone = phone
    try:
        await client.send_code_request(phone)
        s.status = "code"
    except errors.PhoneNumberInvalidError:
        s.status, s.error = "off", "That phone number isn't valid. Check the country code."
    except errors.FloodWaitError as exc:
        s.status, s.error = "off", f"Telegram asks to wait {exc.seconds} seconds before trying again."
    except errors.RPCError as exc:
        s.status, s.error = "off", f"Telegram refused: {exc.message}"


async def submit_code(s: Session, code: str) -> None:
    client = s.client
    if client is None or s.status != "code":
        s.error = "Start again: the login code request expired."
        return
    try:
        await client.sign_in(phone=s.phone, code=code)
        await on_linked(s)
    except errors.SessionPasswordNeededError:
        s.status, s.error = "password", ""
    except (errors.PhoneCodeInvalidError, errors.PhoneCodeEmptyError):
        s.error = "That code isn't right. Check the code Telegram sent and try again."
    except errors.PhoneCodeExpiredError:
        s.status, s.error = "off", "That code expired. Send a new one."
    except errors.RPCError as exc:
        s.error = f"Telegram refused: {exc.message}"


async def submit_password(s: Session, password: str) -> None:
    """The account's two-step verification password: passed to Telegram, never stored."""
    client = s.client
    if client is None or s.status != "password":
        s.error = "Start again: the login expired."
        return
    try:
        await client.sign_in(password=password)
        await on_linked(s)
    except errors.PasswordHashInvalidError:
        s.error = "That password isn't right."
    except errors.RPCError as exc:
        s.error = f"Telegram refused: {exc.message}"


async def stop_login(s: Session) -> None:
    if s.qr_task and not s.qr_task.done():
        s.qr_task.cancel()
    s.qr_task = None
    s.qr = None


async def logout(s: Session) -> None:
    await stop_login(s)
    if s.client is not None:
        try:
            if await s.client.is_user_authorized():
                await s.client.log_out()  # also ends the session in the phone's Active Sessions
            else:
                await s.client.disconnect()
        except Exception:  # noqa: BLE001
            pass
    s.client = None
    s.listening = False
    for suffix in (".session", ".session-journal"):
        Path(session_path(s.pid) + suffix).unlink(missing_ok=True)
    s.status, s.self_id, s.self_number, s.self_name, s.error = "off", "", "", "", ""


async def send(s: Session, chat: str, text: str) -> dict[str, Any]:
    if s.client is None or s.status != "linked":
        return {"ok": False, "reason": "Telegram is not connected."}
    key = (chat, text)
    s.sending[key] = time.time()
    try:
        msg = await s.client.send_message(int(chat), text)
    except (ValueError, TypeError):
        s.sending.pop(key, None)
        return {"ok": False, "reason": "This Telegram chat can't be found. They may need to message again."}
    except errors.FloodWaitError as exc:
        s.sending.pop(key, None)
        return {"ok": False, "reason": f"Telegram asks to wait {exc.seconds} seconds before sending more."}
    except errors.RPCError as exc:
        s.sending.pop(key, None)
        return {"ok": False, "reason": f"Telegram refused: {exc.message}"}
    s.sent_ids.add(msg.id)
    # Forget old markers so the maps stay small.
    cutoff = time.time() - 15
    for k, at in list(s.sending.items()):
        if at < cutoff:
            s.sending.pop(k, None)
    if len(s.sent_ids) > 500:
        s.sent_ids = set(sorted(s.sent_ids)[-200:])
    return {"ok": True, "id": f"tg{chat}_{msg.id}"}


# --- HTTP ---------------------------------------------------------------------------------------


def authorized(request: web.Request) -> bool:
    given = request.headers.get("x-telegram-secret", "")
    return bool(SECRET) and hmac.compare_digest(given.encode(), SECRET.encode())


@web.middleware
async def guard(request: web.Request, handler: Any) -> web.StreamResponse:
    if request.path != "/health" and not authorized(request):
        return web.json_response({"ok": False}, status=401)
    return await handler(request)


def pid_of(request: web.Request) -> int:
    return int(request.match_info["pid"])


async def h_health(_: web.Request) -> web.Response:
    return web.json_response({"ok": True, "sessions": len(sessions)})


async def h_status(request: web.Request) -> web.Response:
    return web.json_response(get(pid_of(request)).view())


async def h_start(request: web.Request) -> web.Response:
    s = get(pid_of(request))
    if not (API_ID and API_HASH):
        s.error = "Telegram isn't set up on this server yet (TELEGRAM_API_ID and TELEGRAM_API_HASH)."
        return web.json_response(s.view())
    body = await request.json()
    mode = "code" if body.get("mode") == "code" else "qr"
    phone = "+" + "".join(ch for ch in str(body.get("phone") or "") if ch.isdigit())
    await start(s, mode, phone, bool(body.get("import_contacts")), bool(body.get("restart")))
    return web.json_response(s.view())


async def h_code(request: web.Request) -> web.Response:
    s = get(pid_of(request))
    body = await request.json()
    await submit_code(s, "".join(ch for ch in str(body.get("code") or "") if ch.isdigit())[:10])
    return web.json_response(s.view())


async def h_password(request: web.Request) -> web.Response:
    s = get(pid_of(request))
    body = await request.json()
    await submit_password(s, str(body.get("password") or "")[:256])
    return web.json_response(s.view())


async def h_send(request: web.Request) -> web.Response:
    s = get(pid_of(request))
    body = await request.json()
    chat = "".join(ch for ch in str(body.get("chat") or "") if ch.isdigit() or ch == "-")
    text = str(body.get("text") or "")[:4096]
    if not chat or not text:
        return web.json_response({"ok": False, "reason": "Nothing to send."})
    return web.json_response(await send(s, chat, text))


async def h_logout(request: web.Request) -> web.Response:
    s = get(pid_of(request))
    await logout(s)
    return web.json_response(s.view())


async def resume_all() -> None:
    """After a restart, log back in every saved session."""
    if not (API_ID and API_HASH):
        log.warning("TELEGRAM_API_ID / TELEGRAM_API_HASH not set: logins are off")
        return
    for path in sorted(DATA_DIR.glob("session-p*.session")):
        try:
            pid = int(path.stem.removeprefix("session-p"))
        except ValueError:
            continue
        s = get(pid)
        try:
            client = await new_client(s)
            if await client.is_user_authorized():
                await on_linked(s)
            else:
                await client.disconnect()
                s.client = None
        except Exception as exc:  # noqa: BLE001
            s.status, s.error = "error", f"Couldn't reconnect to Telegram: {exc}"
            await report_status(s)


async def on_startup(_: web.Application) -> None:
    global http
    http = aiohttp.ClientSession()
    asyncio.create_task(resume_all())


async def on_cleanup(_: web.Application) -> None:
    for s in sessions.values():
        if s.client is not None:
            await s.client.disconnect()
    if http is not None:
        await http.close()


def make_app() -> web.Application:
    app = web.Application(middlewares=[guard], client_max_size=256 * 1024)
    app.add_routes(
        [
            web.get("/health", h_health),
            web.get(r"/sessions/{pid:\d+}", h_status),
            web.post(r"/sessions/{pid:\d+}/start", h_start),
            web.post(r"/sessions/{pid:\d+}/code", h_code),
            web.post(r"/sessions/{pid:\d+}/password", h_password),
            web.post(r"/sessions/{pid:\d+}/send", h_send),
            web.post(r"/sessions/{pid:\d+}/logout", h_logout),
        ]
    )
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


if __name__ == "__main__":
    if not SECRET:
        raise SystemExit("TELEGRAM_SERVICE_SECRET is not set: refusing to start.")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    log.info("telegram service on :%s", PORT)
    web.run_app(make_app(), host="0.0.0.0", port=PORT, print=None)
