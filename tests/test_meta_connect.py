"""Tests for connecting Instagram via Meta login and routing Graph API calls by token type."""

from typing import Any

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import create_oauth_state
from app.models.project import Project
from app.models.setting import ErrorLog
from app.services.meta import client as meta_client

_RealAsyncClient = httpx.AsyncClient


def _fake_meta(responses: dict[str, Any], calls: list[httpx.Request]) -> type:
    """httpx.AsyncClient stand-in answering Meta URLs from `responses` (keyed by path)."""

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        body = responses.get(request.url.path)
        if callable(body):
            return body(request)
        return httpx.Response(200, json=body if body is not None else {})

    class FakeClient(_RealAsyncClient):
        def __init__(self, **kwargs: Any) -> None:
            super().__init__(transport=httpx.MockTransport(handler))

    return FakeClient


async def _login(api_client: AsyncClient) -> None:
    s = get_settings()
    resp = await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert resp.status_code == 200


async def _new_project(db: AsyncSession, name: str = "Client") -> Project:
    project = Project(name=name)
    db.add(project)
    await db.commit()
    return project


async def _settings(db: AsyncSession, project: Project) -> dict[str, str]:
    await db.refresh(project)
    fields = {
        "ig_token": project.ig_token,
        "ig_user_id": project.ig_user_id,
        "ig_handle": project.ig_handle,
    }
    return {k: v for k, v in fields.items() if v}


def _callback(project: Project) -> str:
    return f"/auth/meta/callback?code=abc&state={create_oauth_state(project.id)}"


async def test_facebook_login_saves_page_token_and_subscribes(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = await _new_project(db_session)
    v = get_settings().META_GRAPH_VERSION
    monkeypatch.setattr(get_settings(), "META_APP_ID", "app1")
    monkeypatch.setattr(get_settings(), "META_LOGIN_CONFIG_ID", "cfg1")
    calls: list[httpx.Request] = []

    def token(request: httpx.Request) -> httpx.Response:
        if request.url.params.get("grant_type") == "fb_exchange_token":
            return httpx.Response(200, json={"access_token": "EAAlong"})
        return httpx.Response(200, json={"access_token": "EAAshort"})

    responses = {
        f"/{v}/oauth/access_token": token,
        f"/{v}/me/accounts": {
            "data": [
                {"id": "p0", "name": "No IG", "access_token": "EAApage0"},
                {
                    "id": "p1",
                    "name": "BDA",
                    "access_token": "EAApage1",
                    "instagram_business_account": {"id": "17841", "username": "bda"},
                },
            ]
        },
        f"/{v}/p1/subscribed_apps": {"success": True},
    }
    await _login(api_client)
    monkeypatch.setattr("app.api.routes.auth.httpx.AsyncClient", _fake_meta(responses, calls))

    resp = await api_client.get(_callback(project))

    assert resp.status_code == 302
    assert resp.headers["location"] == "/settings/channels?connected=1"
    assert project.ig_page_id == "p1"
    assert await _settings(db_session, project) == {
        "ig_token": "EAApage1",
        "ig_user_id": "17841",
        "ig_handle": "bda",
    }
    sub = next(c for c in calls if c.url.path.endswith("/subscribed_apps"))
    assert sub.url.params["access_token"] == "EAApage1"
    assert "messages" in sub.url.params["subscribed_fields"]
    accounts = next(c for c in calls if c.url.path.endswith("/me/accounts"))
    assert accounts.url.params["access_token"] == "EAAlong"


async def test_facebook_login_without_instagram_page_is_rejected(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = await _new_project(db_session)
    v = get_settings().META_GRAPH_VERSION
    monkeypatch.setattr(get_settings(), "META_LOGIN_CONFIG_ID", "cfg1")
    responses = {
        f"/{v}/oauth/access_token": {"access_token": "EAAuser"},
        f"/{v}/me/accounts": {"data": [{"id": "p0", "access_token": "EAApage0"}]},
    }
    await _login(api_client)
    monkeypatch.setattr("app.api.routes.auth.httpx.AsyncClient", _fake_meta(responses, []))

    resp = await api_client.get(_callback(project))

    assert resp.status_code == 400
    assert "Instagram" in resp.json()["detail"]
    assert await _settings(db_session, project) == {}


async def test_facebook_login_logs_failed_page_subscription(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = await _new_project(db_session)
    v = get_settings().META_GRAPH_VERSION
    monkeypatch.setattr(get_settings(), "META_LOGIN_CONFIG_ID", "cfg1")
    responses = {
        f"/{v}/oauth/access_token": {"access_token": "EAAuser"},
        f"/{v}/me/accounts": {
            "data": [
                {
                    "id": "p1",
                    "access_token": "EAApage1",
                    "instagram_business_account": {"id": "17841"},
                }
            ]
        },
        f"/{v}/p1/subscribed_apps": lambda r: httpx.Response(403, json={"error": "nope"}),
    }
    await _login(api_client)
    monkeypatch.setattr("app.api.routes.auth.httpx.AsyncClient", _fake_meta(responses, []))

    resp = await api_client.get(_callback(project))

    assert resp.status_code == 302
    assert (await _settings(db_session, project))["ig_user_id"] == "17841"
    assert [e.kind for e in await db_session.scalars(select(ErrorLog))] == ["meta_subscribe"]


async def test_instagram_login_exchanges_for_long_lived_token(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = await _new_project(db_session)
    v = get_settings().META_GRAPH_VERSION
    monkeypatch.setattr(get_settings(), "META_LOGIN_CONFIG_ID", "")
    responses = {
        "/oauth/access_token": {"access_token": "IGshort"},
        "/access_token": {"access_token": "IGlong"},
        f"/{v}/me": {"user_id": "999", "username": "brand"},
    }
    await _login(api_client)
    monkeypatch.setattr("app.api.routes.auth.httpx.AsyncClient", _fake_meta(responses, []))

    resp = await api_client.get(_callback(project))

    assert resp.status_code == 302
    assert await _settings(db_session, project) == {
        "ig_token": "IGlong",
        "ig_user_id": "999",
        "ig_handle": "brand",
    }


@pytest.mark.parametrize(
    ("token", "host", "path"),
    [
        ("IGabc", "graph.instagram.com", "/17841/messages"),
        ("EAAabc", "graph.facebook.com", "/me/messages"),
    ],
)
async def test_send_dm_uses_server_matching_token(
    fake_redis: Any, monkeypatch: pytest.MonkeyPatch, token: str, host: str, path: str
) -> None:
    calls: list[httpx.Request] = []
    responses = {f"/{get_settings().META_GRAPH_VERSION}{path}": {"message_id": "m1"}}
    monkeypatch.setattr(meta_client.httpx, "AsyncClient", _fake_meta(responses, calls))

    assert await meta_client.send_dm(token, "17841", "user1", "hi") == "m1"
    assert calls[0].url.host == host
    assert calls[0].url.path.endswith(path)


async def test_page_token_refresh_is_a_no_op() -> None:
    assert await meta_client.refresh_long_lived_token("EAApage") == "EAApage"


async def test_callback_rejects_forged_state(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    project = await _new_project(db_session)
    await _login(api_client)

    resp = await api_client.get("/auth/meta/callback?code=abc&state=forged")
    assert resp.status_code == 400
    assert await _settings(db_session, project) == {}


async def test_start_puts_project_state_in_meta_link(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from urllib.parse import parse_qs, urlsplit

    from app.core.security import verify_oauth_state

    project = await _new_project(db_session)
    monkeypatch.setattr(get_settings(), "META_APP_ID", "app1")
    monkeypatch.setattr(get_settings(), "META_LOGIN_CONFIG_ID", "cfg1")
    await _login(api_client)

    resp = await api_client.get(f"/auth/meta/start?project_id={project.id}")

    assert resp.status_code == 307
    state = parse_qs(urlsplit(resp.headers["location"]).query)["state"][0]
    assert verify_oauth_state(state) == project.id


async def test_instagram_already_on_another_project_is_refused(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    v = get_settings().META_GRAPH_VERSION
    db_session.add(Project(name="Owner", ig_token="EAAx", ig_user_id="17841"))
    project = await _new_project(db_session)
    monkeypatch.setattr(get_settings(), "META_LOGIN_CONFIG_ID", "cfg1")
    responses = {
        f"/{v}/oauth/access_token": {"access_token": "EAAuser"},
        f"/{v}/me/accounts": {
            "data": [
                {
                    "id": "p1",
                    "access_token": "EAApage1",
                    "instagram_business_account": {"id": "17841"},
                }
            ]
        },
    }
    await _login(api_client)
    monkeypatch.setattr("app.api.routes.auth.httpx.AsyncClient", _fake_meta(responses, []))

    resp = await api_client.get(_callback(project))

    assert resp.status_code == 302
    assert "already+connected+to+project+Owner" in resp.headers["location"]
    assert await _settings(db_session, project) == {}


async def test_connect_with_instagram_uses_instagram_login_even_with_facebook_login_set(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The "Connect with Instagram" button (no Facebook Page) always uses Instagram Login,
    with the Instagram app ID / secret when they are set."""
    from urllib.parse import parse_qs, urlsplit

    project = await _new_project(db_session)
    s = get_settings()
    monkeypatch.setattr(s, "META_APP_ID", "fbapp")
    monkeypatch.setattr(s, "META_APP_SECRET", "fbsecret")
    monkeypatch.setattr(s, "META_LOGIN_CONFIG_ID", "cfg1")
    monkeypatch.setattr(s, "INSTAGRAM_APP_ID", "igapp")
    monkeypatch.setattr(s, "INSTAGRAM_APP_SECRET", "igsecret")
    await _login(api_client)

    resp = await api_client.get(f"/auth/meta/start?project_id={project.id}&via=instagram")
    assert resp.status_code == 307
    link = urlsplit(resp.headers["location"])
    assert link.netloc == "www.instagram.com"
    query = parse_qs(link.query)
    assert query["client_id"] == ["igapp"]
    state = query["state"][0]

    v = s.META_GRAPH_VERSION
    calls: list[httpx.Request] = []
    responses = {
        "/oauth/access_token": {"access_token": "IGshort"},
        "/access_token": {"access_token": "IGlong"},
        f"/{v}/me": {"user_id": "555", "username": "nopage"},
    }
    monkeypatch.setattr("app.api.routes.auth.httpx.AsyncClient", _fake_meta(responses, calls))
    resp = await api_client.get(f"/auth/meta/callback?code=abc&state={state}")

    assert resp.status_code == 302
    assert (await _settings(db_session, project))["ig_user_id"] == "555"
    exchange = calls[0].content.decode()
    assert "client_id=igapp" in exchange and "client_secret=igsecret" in exchange
    # The normal Connect button still goes to Facebook Login.
    resp = await api_client.get(f"/auth/meta/start?project_id={project.id}")
    assert "facebook.com" in resp.headers["location"]


async def test_start_without_meta_app_explains_instead_of_erroring(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = await _new_project(db_session)
    monkeypatch.setattr(get_settings(), "META_APP_ID", "")
    monkeypatch.setattr(get_settings(), "INSTAGRAM_APP_ID", "")
    await _login(api_client)
    resp = await api_client.get(f"/auth/meta/start?project_id={project.id}&via=instagram")
    assert resp.status_code == 302
    assert resp.headers["location"].startswith("/settings/channels?meta_error=")
