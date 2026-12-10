"""Sign in with Microsoft for Outlook / Microsoft 365 support mailboxes."""

import base64
import json
import smtplib
import time
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.project import Project
from app.services import email_channel as mail
from app.services import microsoft_mail
from app.services.email_inbox import mailbox_connected

_RealAsyncClient = httpx.AsyncClient


def _id_token(claims: dict[str, Any]) -> str:
    def part(data: dict[str, Any]) -> str:
        return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")

    return f"{part({'alg': 'none'})}.{part(claims)}.sig"


def _fake_microsoft(handler: Any, calls: list[httpx.Request]) -> type:
    def record(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return handler(request)  # type: ignore[no-any-return]

    class FakeClient(_RealAsyncClient):
        def __init__(self, **kwargs: Any) -> None:
            super().__init__(transport=httpx.MockTransport(record))

    return FakeClient


@pytest.fixture
def ms_app(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "MS_CLIENT_ID", "client-1")
    monkeypatch.setattr(get_settings(), "MS_CLIENT_SECRET", "secret-1")


async def _login(api_client: AsyncClient) -> None:
    s = get_settings()
    resp = await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert resp.status_code == 200


def _form(request: httpx.Request) -> dict[str, str]:
    return {k: v[0] for k, v in parse_qs(request.content.decode()).items()}


# --- Sign-in link and keys ------------------------------------------------------------------------


def test_state_is_signed_and_tamper_proof() -> None:
    state = microsoft_mail.make_state(7, "HelpAssist", True, "Brand")
    data = microsoft_mail.read_state(state)
    assert data is not None and data["pid"] == 7 and data["bot"] is True
    assert microsoft_mail.read_state(state[:-2] + "xx") is None
    assert microsoft_mail.read_state("") is None


def test_authorize_url_asks_only_for_mail_permissions(ms_app: None) -> None:
    url = urlparse(microsoft_mail.authorize_url("st", "client-1"))
    q = {k: v[0] for k, v in parse_qs(url.query).items()}
    assert url.netloc == "login.microsoftonline.com"
    assert q["client_id"] == "client-1" and q["state"] == "st"
    assert q["redirect_uri"].endswith("/auth/microsoft/callback")
    scopes = set(q["scope"].split())
    assert scopes == {
        "offline_access",
        "openid",
        "email",
        "https://outlook.office.com/IMAP.AccessAsUser.All",
        "https://outlook.office.com/SMTP.Send",
    }


async def test_exchange_code_reads_the_mailbox_address(
    ms_app: None, monkeypatch: pytest.MonkeyPatch, db_session: AsyncSession
) -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "access_token": "AT1",
                "refresh_token": "RT1",
                "expires_in": 3600,
                "id_token": _id_token(
                    {"email": "Support@Brand.com", "tid": microsoft_mail.PERSONAL_TENANT}
                ),
            },
        )

    monkeypatch.setattr(microsoft_mail.httpx, "AsyncClient", _fake_microsoft(handler, calls))
    tokens = await microsoft_mail.exchange_code("code-1", db_session)

    assert tokens.address == "support@brand.com"
    assert tokens.personal is True
    sent = _form(calls[0])
    assert sent["grant_type"] == "authorization_code" and sent["code"] == "code-1"
    assert sent["client_secret"] == "secret-1"
    saved = microsoft_mail.settings_from_tokens(tokens)
    assert saved["smtp_host"] == "smtp-mail.outlook.com"  # personal Outlook.com account
    assert mail.decrypt_password(saved["refresh_enc"]) == "RT1"
    assert "RT1" not in json.dumps(saved)  # keys are only stored encrypted


async def test_expired_sign_in_says_sign_in_again(
    ms_app: None, monkeypatch: pytest.MonkeyPatch, db_session: AsyncSession
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "invalid_grant"})

    monkeypatch.setattr(microsoft_mail.httpx, "AsyncClient", _fake_microsoft(handler, []))
    with pytest.raises(mail.MailboxError, match="Sign in with Microsoft again"):
        await microsoft_mail.exchange_code("old", db_session)


def _ms_settings(access_exp_ms: int) -> dict[str, Any]:
    return {
        **microsoft_mail.settings_from_tokens(
            microsoft_mail.Tokens("AT-old", "RT-old", access_exp_ms, "support@brand.com")
        ),
        "folder": "HelpAssist",
        "status": "connected",
    }


async def test_fresh_key_is_reused_without_calling_microsoft(
    ms_app: None, monkeypatch: pytest.MonkeyPatch, db_session: AsyncSession
) -> None:
    calls: list[httpx.Request] = []
    monkeypatch.setattr(
        microsoft_mail.httpx, "AsyncClient", _fake_microsoft(lambda r: httpx.Response(500), calls)
    )
    es = _ms_settings(int(time.time() * 1000) + 30 * 60 * 1000)
    cfg, new = await microsoft_mail.mailbox_config("support@brand.com", es, db_session)
    assert cfg.oauth_token == "AT-old" and cfg.password == ""
    assert new is es and calls == []


async def test_old_key_is_renewed_and_new_keys_returned(
    ms_app: None, monkeypatch: pytest.MonkeyPatch, db_session: AsyncSession
) -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json={"access_token": "AT-new", "refresh_token": "RT-new", "expires_in": 3600}
        )

    monkeypatch.setattr(microsoft_mail.httpx, "AsyncClient", _fake_microsoft(handler, calls))
    es = _ms_settings(int(time.time() * 1000) + 60 * 1000)  # ends within 5 minutes
    cfg, new = await microsoft_mail.mailbox_config("support@brand.com", es, db_session)

    assert cfg.oauth_token == "AT-new"
    assert _form(calls[0])["refresh_token"] == "RT-old"
    assert mail.decrypt_password(new["refresh_enc"]) == "RT-new"
    assert new["access_exp_ms"] > int(time.time() * 1000) + 50 * 60 * 1000


# --- Logging in to the mail servers ---------------------------------------------------------------


def _oauth_cfg() -> mail.MailboxConfig:
    return mail.MailboxConfig(
        address="support@brand.com",
        username="support@brand.com",
        password="",
        imap_host="outlook.office365.com",
        imap_port=993,
        smtp_host="smtp.office365.com",
        smtp_port=587,
        oauth_token="AT1",
    )


def test_imap_signs_in_with_xoauth2(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, Any] = {}

    class FakeImap:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        def authenticate(self, mechanism: str, callback: Any) -> None:
            seen["mechanism"] = mechanism
            seen["line"] = callback(b"")

        def login(self, *args: Any) -> None:
            raise AssertionError("a Microsoft mailbox must not use a password")

    monkeypatch.setattr(mail, "assert_public_host", lambda host, port: None)
    monkeypatch.setattr(mail.imaplib, "IMAP4_SSL", FakeImap)
    mail._imap_login(_oauth_cfg())

    assert seen["mechanism"] == "XOAUTH2"
    assert seen["line"] == b"user=support@brand.com\x01auth=Bearer AT1\x01\x01"


def test_company_that_blocks_app_sending_gets_a_clear_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class FakeSmtp:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        def starttls(self, **kwargs: Any) -> None:
            pass

        def ehlo(self) -> None:
            pass

        def auth(self, *args: Any, **kwargs: Any) -> None:
            raise smtplib.SMTPAuthenticationError(
                535, b"5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled"
            )

    monkeypatch.setattr(mail, "assert_public_host", lambda host, port: None)
    monkeypatch.setattr(mail.smtplib, "SMTP", FakeSmtp)
    with pytest.raises(mail.MailboxError, match="Authenticated SMTP"):
        mail._smtp_login_check(_oauth_cfg())


# --- Sign-in pages --------------------------------------------------------------------------------


async def test_start_sends_admin_to_microsoft(
    api_client: AsyncClient, project: Project, ms_app: None
) -> None:
    await _login(api_client)
    resp = await api_client.get(
        f"/auth/microsoft/start?project_id={project.id}&folder=Support&bot=true"
    )
    assert resp.status_code == 302
    url = urlparse(resp.headers["location"])
    assert url.netloc == "login.microsoftonline.com"
    state = parse_qs(url.query)["state"][0]
    data = microsoft_mail.read_state(state)
    assert data is not None and data["pid"] == project.id and data["folder"] == "Support"


async def test_start_needs_a_signed_in_admin(
    api_client: AsyncClient, project: Project, ms_app: None
) -> None:
    resp = await api_client.get(f"/auth/microsoft/start?project_id={project.id}")
    assert resp.status_code == 401


async def test_start_explains_when_microsoft_is_not_set_up(
    api_client: AsyncClient, project: Project
) -> None:
    await _login(api_client)
    resp = await api_client.get(f"/auth/microsoft/start?project_id={project.id}")
    assert resp.status_code == 302
    assert "email_error=" in resp.headers["location"]


def _fake_sign_in(monkeypatch: pytest.MonkeyPatch, address: str = "support@brand.com") -> None:
    async def exchange(code: str, db: AsyncSession) -> microsoft_mail.Tokens:
        assert code == "code-1"
        return microsoft_mail.Tokens(
            "AT1", "RT1", int(time.time() * 1000) + 3600_000, address, False
        )

    async def check(cfg: mail.MailboxConfig) -> tuple[int, int]:
        assert cfg.oauth_token == "AT1" and cfg.username == address
        return 5, 42

    monkeypatch.setattr(microsoft_mail, "exchange_code", exchange)
    monkeypatch.setattr(mail, "check_connection", check)


async def test_callback_connects_the_mailbox(
    api_client: AsyncClient,
    db_session: AsyncSession,
    project: Project,
    ms_app: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_sign_in(monkeypatch)
    await _login(api_client)
    state = microsoft_mail.make_state(project.id, "HelpAssist", True, "Brand Support")

    resp = await api_client.get(f"/auth/microsoft/callback?code=code-1&state={state}")

    assert resp.status_code == 302
    assert "email_connected=support%40brand.com" in resp.headers["location"]
    await db_session.refresh(project)
    es = project.email_settings
    assert project.email_address == "support@brand.com"
    assert es["auth"] == "microsoft" and "password_enc" not in es
    assert es["smtp_host"] == "smtp.office365.com"  # work / school account
    assert es["bot_enabled"] is True and es["from_name"] == "Brand Support"
    assert es["status"] == "connected" and es["last_uid"] == 41
    assert mailbox_connected(project)


async def test_callback_rejects_a_forged_state(
    api_client: AsyncClient, project: Project, ms_app: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_sign_in(monkeypatch)
    await _login(api_client)
    resp = await api_client.get("/auth/microsoft/callback?code=code-1&state=forged")
    assert "email_error=" in resp.headers["location"]


async def test_callback_needs_the_admin_session(
    api_client: AsyncClient, project: Project, ms_app: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_sign_in(monkeypatch)
    state = microsoft_mail.make_state(project.id, "HelpAssist", False, "")
    resp = await api_client.get(f"/auth/microsoft/callback?code=code-1&state={state}")
    assert resp.status_code == 401


async def test_same_mailbox_cannot_join_two_projects(
    api_client: AsyncClient,
    db_session: AsyncSession,
    project: Project,
    ms_app: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db_session.add(Project(name="Other", email_address="support@brand.com"))
    await db_session.commit()
    _fake_sign_in(monkeypatch)
    await _login(api_client)
    state = microsoft_mail.make_state(project.id, "HelpAssist", False, "")

    resp = await api_client.get(f"/auth/microsoft/callback?code=code-1&state={state}")

    assert "already+connected" in resp.headers["location"]
    await db_session.refresh(project)
    assert project.email_address is None


async def test_cancelled_sign_in_changes_nothing(
    api_client: AsyncClient, project: Project, ms_app: None
) -> None:
    await _login(api_client)
    state = microsoft_mail.make_state(project.id, "HelpAssist", False, "")
    resp = await api_client.get(
        f"/auth/microsoft/callback?error=access_denied&state={state}"
    )
    assert "cancelled" in resp.headers["location"]


# --- Settings ------------------------------------------------------------------------------------


async def test_microsoft_mailbox_settings_change_without_a_password(
    api_client: AsyncClient, db_session: AsyncSession, project: Project, ms_app: None
) -> None:
    project.email_address = "support@brand.com"
    project.email_settings = _ms_settings(int(time.time() * 1000) + 3600_000)
    await db_session.commit()
    await _login(api_client)

    resp = await api_client.put(
        "/api/email/settings",
        headers={"X-Project-Id": str(project.id)},
        json={
            "address": "support@brand.com",
            "provider": "outlook",
            "folder": "HelpAssist",
            "bot_enabled": True,
            "signature": "Thanks,\n{name}",
        },
    )

    assert resp.status_code == 200, resp.text
    view = resp.json()
    assert view["auth"] == "microsoft" and view["bot_enabled"] is True
    assert "refresh_enc" not in view and "access_enc" not in view  # keys never leave the server
    await db_session.refresh(project)
    assert mail.decrypt_password(project.email_settings["refresh_enc"]) == "RT-old"


async def test_outlook_with_an_app_password_is_refused(
    api_client: AsyncClient, project: Project
) -> None:
    await _login(api_client)
    resp = await api_client.put(
        "/api/email/settings",
        headers={"X-Project-Id": str(project.id)},
        json={"address": "support@brand.com", "provider": "outlook", "password": "x" * 16},
    )
    assert resp.status_code == 400
    assert "Sign in with Microsoft" in resp.json()["detail"]


# --- Outlook sign-in setup inside HelpAssist ------------------------------------------------------

CLIENT_ID = "1a2b3c4d-1234-5678-9abc-1234567890ab"


def _token_error(error: str, codes: list[int] | None = None) -> Any:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": error, "error_codes": codes or [70000]})

    return handler


@pytest.mark.parametrize(
    ("error", "codes", "message"),
    [
        ("unauthorized_client", [700016], "can't find an app"),
        ("invalid_client", [7000215], "didn't accept the secret"),
        ("invalid_grant", [9002313], "clear answer"),  # malformed: app never checked
    ],
)
async def test_check_app_explains_what_is_wrong(
    monkeypatch: pytest.MonkeyPatch, error: str, codes: list[int], message: str
) -> None:
    monkeypatch.setattr(
        microsoft_mail.httpx, "AsyncClient", _fake_microsoft(_token_error(error, codes), [])
    )
    with pytest.raises(mail.MailboxError, match=message):
        await microsoft_mail.check_app(CLIENT_ID, "a-secret")


async def test_check_app_accepts_right_app(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[httpx.Request] = []
    monkeypatch.setattr(
        microsoft_mail.httpx, "AsyncClient", _fake_microsoft(_token_error("invalid_grant"), calls)
    )
    await microsoft_mail.check_app(CLIENT_ID, "right-secret")  # only the fake code is refused
    form = _form(calls[0])
    assert form["client_secret"] == "right-secret" and form["code"].startswith("M.C5_")


async def test_admin_saves_microsoft_app_and_outlook_becomes_ready(
    api_client: AsyncClient,
    db_session: AsyncSession,
    project: Project,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        microsoft_mail.httpx, "AsyncClient", _fake_microsoft(_token_error("invalid_grant"), [])
    )
    await _login(api_client)
    headers = {"X-Project-Id": str(project.id)}
    before = await api_client.get("/api/email/settings", headers=headers)
    assert before.json()["microsoft_ready"] is False

    resp = await api_client.put(
        "/api/email/microsoft-app",
        json={"client_id": CLIENT_ID, "client_secret": "the-secret-value-123"},
    )

    assert resp.status_code == 200, resp.text
    view = resp.json()
    assert view["configured"] and view["source"] == "helpassist"
    assert view["redirect_uri"].endswith("/auth/microsoft/callback")
    assert "the-secret-value-123" not in resp.text  # the secret is never sent back
    after = await api_client.get("/api/email/settings", headers=headers)
    assert after.json()["microsoft_ready"] is True
    creds = await microsoft_mail.credentials(db_session)
    assert creds is not None and creds.secret == "the-secret-value-123"

    gone = await api_client.delete("/api/email/microsoft-app")
    assert gone.json()["configured"] is False


async def test_saved_app_wins_over_server_settings(
    db_session: AsyncSession, ms_app: None
) -> None:
    creds = await microsoft_mail.credentials(db_session)
    assert creds is not None and creds.source == "server"
    await microsoft_mail.save_app(db_session, CLIENT_ID, "saved-secret")
    creds = await microsoft_mail.credentials(db_session)
    assert creds is not None and creds.source == "helpassist" and creds.client_id == CLIENT_ID


async def test_setup_catches_common_copy_mistakes(api_client: AsyncClient) -> None:
    await _login(api_client)
    wrong_id = await api_client.put(
        "/api/email/microsoft-app",
        json={"client_id": "HelpAssist", "client_secret": "the-secret-value-123"},
    )
    assert wrong_id.status_code == 400 and "client) ID" in wrong_id.json()["detail"]
    secret_id = await api_client.put(
        "/api/email/microsoft-app", json={"client_id": CLIENT_ID, "client_secret": CLIENT_ID}
    )
    assert secret_id.status_code == 400 and "Value" in secret_id.json()["detail"]


async def test_setup_is_for_admins_only(api_client: AsyncClient) -> None:
    resp = await api_client.get("/api/email/microsoft-app")
    assert resp.status_code == 401
