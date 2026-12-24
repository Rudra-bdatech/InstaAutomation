"""CSV exports (contacts, chats) and one-chat transcripts."""

import csv
import io
import time

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead, LeadTag
from app.models.message import Message
from app.models.project import Project


async def _login(api_client: AsyncClient, project: Project) -> None:
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    api_client.headers["X-Project-Id"] = str(project.id)


def _rows(body: str) -> list[list[str]]:
    assert body.startswith("﻿")  # Excel needs the BOM for non-English names
    return list(csv.reader(io.StringIO(body[1:])))


async def test_exports(api_client: AsyncClient, db_session: AsyncSession) -> None:
    shop = Project(name="Shop")
    db_session.add(shop)
    await db_session.commit()
    now = int(time.time() * 1000)
    db_session.add_all(
        [
            Lead(
                project_id=shop.id,
                subscriber_id="web:1",
                channel="web",
                first_name="रिया",
                email="riya@example.com",
                metadata_json={
                    "assigned_to": "alice",
                    "conversation_rating": {"rating": 5, "comment": "Great"},
                    "notes": [{"author": "Alice", "text": "secret note"}],
                },
            ),
            Lead(
                project_id=shop.id, subscriber_id="ig:2", channel="instagram",
                first_name="=SUM(A1)",
            ),
            Lead(
                project_id=shop.id, subscriber_id="wa:3", channel="whatsapp",
                first_name="Udo", metadata_json={"phone": "+910000000003"},
            ),
            LeadTag(project_id=shop.id, subscriber_id="web:1", tag="refund"),
        ]
    )
    db_session.add_all(
        Message(
            project_id=shop.id, subscriber_id="web:1", role=r, text=t, author=a,
            created_at_ms=at,
        )
        for r, t, a, at in [
            ("lead", "Where is my refund?", None, now - 10 * 60000),
            ("bot", "Let me get a person.", None, now - 9 * 60000),
            ("agent", "On its way!", "Alice", now - 4 * 60000),
        ]
    )
    await db_session.commit()
    await _login(api_client, shop)

    contacts = _rows((await api_client.get("/api/exports/contacts.csv")).text)
    assert contacts[0][:3] == ["Name", "Username", "Email"]
    by_name = {r[0]: r for r in contacts[1:]}
    assert by_name["रिया"][5] == "refund"
    assert "'=SUM(A1)" in by_name  # a formula can't run when opened in Excel
    only_ig = _rows((await api_client.get("/api/exports/contacts.csv?channel=instagram")).text)
    assert len(only_ig) == 2
    for channel, name in (("whatsapp", "Udo"), ("web", "रिया")):
        only = _rows((await api_client.get(f"/api/exports/contacts.csv?channel={channel}")).text)
        assert [r[0] for r in only[1:]] == [name]
    for tag, found in (("refund", ["रिया"]), ("nobody", [])):
        only = _rows((await api_client.get(f"/api/exports/contacts.csv?tag={tag}")).text)
        assert [r[0] for r in only[1:]] == found
    listed = (await api_client.get("/api/contacts", headers={"X-Project-Id": str(shop.id)})).json()
    assert {c["channel"]: c["phone"] for c in listed}["whatsapp"] == "+910000000003"

    chats = _rows((await api_client.get("/api/exports/chats.csv?days=7")).text)
    row = dict(zip(chats[0], chats[1], strict=True))
    assert row["Contact"] == "रिया" and row["Assigned to"] == "alice"
    assert row["First reply (minutes)"] == "6.0"
    assert row["Messages"] == "3" and row["Rating (1-5)"] == "5"

    r = await api_client.get("/api/exports/transcript/web:1.txt")
    assert r.status_code == 200
    assert 'filename="chat-visitor.txt"' in r.headers["content-disposition"]
    assert "रिया: Where is my refund?" in r.text
    assert "Bot: Let me get a person." in r.text and "Alice: On its way!" in r.text
    assert "secret note" not in r.text


async def test_export_chats_team_filter_and_excludes_test_leads(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    shop = Project(name="TeamShop")
    db_session.add(shop)
    await db_session.commit()
    await _login(api_client, shop)

    billing = (await api_client.post("/api/inbox/teams", json={"name": "Billing"})).json()
    now = int(time.time() * 1000)
    db_session.add_all([
        Lead(
            project_id=shop.id, subscriber_id="web:b1", channel="web",
            first_name="BillingLead", metadata_json={"team_id": billing["id"]},
        ),
        Lead(
            project_id=shop.id, subscriber_id="web:n1", channel="web",
            first_name="NoTeamLead", metadata_json={},
        ),
        Lead(
            project_id=shop.id, subscriber_id="web:t1", channel="web",
            first_name="TestLead", is_test=True,
        ),
        Message(project_id=shop.id, subscriber_id="web:b1", role="lead", text="hi", created_at_ms=now - 1000),
        Message(project_id=shop.id, subscriber_id="web:n1", role="lead", text="hi", created_at_ms=now - 1000),
        Message(project_id=shop.id, subscriber_id="web:t1", role="lead", text="hi", created_at_ms=now - 1000),
    ])
    await db_session.commit()

    all_chats = _rows((await api_client.get("/api/exports/chats.csv?days=7")).text)
    all_names = {r[0] for r in all_chats[1:]}
    assert all_names == {"BillingLead", "NoTeamLead"}

    billing_chats = _rows((await api_client.get(f"/api/exports/chats.csv?days=7&team={billing['id']}")).text)
    assert [r[0] for r in billing_chats[1:]] == ["BillingLead"]

    none_chats = _rows((await api_client.get("/api/exports/chats.csv?days=7&team=none")).text)
    assert [r[0] for r in none_chats[1:]] == ["NoTeamLead"]

    assert (await api_client.get("/api/exports/chats.csv?days=7&team=bad")).status_code == 422
