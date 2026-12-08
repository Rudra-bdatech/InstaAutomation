"""The Inbox shows where a website visitor is (city, country, local time zone)."""

from typing import Any

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.project import Project
from app.services import geo

KOLKATA = {
    "city": "Kolkata",
    "region": "West Bengal",
    "country": "India",
    "country_code": "IN",
    "timezone": "Asia/Kolkata",
}


async def _open_chat(client: AsyncClient, db: AsyncSession, ip: str) -> dict[str, Any]:
    project = Project(name="Shop")
    db.add(project)
    await db.flush()
    db.add(Lead(project_id=project.id, subscriber_id="web:1", channel="web", metadata_json={"ip": ip}))
    await db.commit()
    s = get_settings()
    await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    client.headers["X-Project-Id"] = str(project.id)
    res = await client.get("/api/inbox/threads/web:1")
    assert res.status_code == 200
    lead: dict[str, Any] = res.json()["lead"]
    return lead


async def test_opening_a_chat_shows_the_visitor_location_once(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []

    async def ipapi(_client: httpx.AsyncClient, ip: str) -> dict[str, str]:
        calls.append(ip)
        return KOLKATA

    monkeypatch.setattr(geo, "_ipapi_co", ipapi)
    lead = await _open_chat(api_client, db_session, "49.37.1.10")
    assert lead["location"] == KOLKATA

    again = (await api_client.get("/api/inbox/threads/web:1")).json()["lead"]
    assert again["location"] == KOLKATA
    assert calls == ["49.37.1.10"]  # saved on the chat, not looked up on every open


async def test_falls_back_to_the_second_service(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def down(_client: httpx.AsyncClient, _ip: str) -> dict[str, str]:
        raise httpx.ConnectTimeout("slow")

    async def ipwho(_client: httpx.AsyncClient, _ip: str) -> dict[str, str]:
        return KOLKATA

    monkeypatch.setattr(geo, "_ipapi_co", down)
    monkeypatch.setattr(geo, "_ipwho_is", ipwho)
    lead = await _open_chat(api_client, db_session, "49.37.1.10")
    assert lead["location"]["city"] == "Kolkata"


async def test_private_addresses_are_never_sent_out(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fail(_client: httpx.AsyncClient, _ip: str) -> dict[str, str]:
        raise AssertionError("should not look up a private address")

    monkeypatch.setattr(geo, "_ipapi_co", fail)
    monkeypatch.setattr(geo, "_ipwho_is", fail)
    lead = await _open_chat(api_client, db_session, "172.18.0.1")
    assert lead["location"] is None
