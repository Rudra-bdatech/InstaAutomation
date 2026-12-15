"""Custom fields on chats and tickets: definitions, values, reports and the chats CSV."""

import time

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket
from app.services import custom_fields as cf

ISSUE = {"label": "Issue type", "type": "select", "options": ["Delivery", "Refund"],
         "applies_to": "chat"}
ORDER = {"label": "Order ID", "type": "text", "applies_to": "chat"}
VIP = {"label": "Priority customer", "type": "yesno", "applies_to": "ticket"}


async def _admin(client: AsyncClient, project: Project) -> None:
    s = get_settings()
    resp = await client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert resp.status_code == 200
    client.headers["X-Project-Id"] = str(project.id)


def test_values_are_checked_against_the_field_type() -> None:
    fields = cf.clean_definitions([
        ISSUE, ORDER, VIP, {"label": "Amount", "type": "number", "applies_to": "chat"},
    ])
    by = {f["label"]: f for f in fields}
    assert cf.clean_value(by["Issue type"], "refund") == "Refund"
    assert cf.clean_value(by["Amount"], "1,499") == 1499
    assert cf.clean_value(by["Amount"], "2.5") == 2.5
    assert cf.clean_value(by["Priority customer"], "yes") is True
    assert cf.clean_value(by["Order ID"], "  A-1  ") == "A-1"
    assert cf.clean_value(by["Order ID"], "  ") is None
    for field, bad in [("Issue type", "Other"), ("Amount", "lots"), ("Priority customer", "maybe")]:
        with pytest.raises(cf.FieldError):
            cf.clean_value(by[field], bad)
    with pytest.raises(cf.FieldError, match="add at least one choice"):
        cf.clean_definitions([{"label": "Empty", "type": "select", "applies_to": "chat"}])
    with pytest.raises(cf.FieldError, match="two chat fields"):
        cf.clean_definitions([ORDER, {**ORDER, "label": "order id"}])
    # The same name is fine once for chats and once for tickets.
    assert len(cf.clean_definitions([ORDER, {**ORDER, "applies_to": "ticket"}])) == 2


async def test_admin_defines_fields_and_team_fills_them_in(
    api_client: AsyncClient, project: Project, db_session: AsyncSession
) -> None:
    await _admin(api_client, project)
    saved = await api_client.put("/api/custom-fields", json={"fields": [ISSUE, ORDER, VIP]})
    assert saved.status_code == 200
    fields = saved.json()["fields"]
    ids = {f["label"]: f["id"] for f in fields}
    assert all(ids.values())
    assert (await api_client.get("/api/custom-fields")).json()["fields"] == fields

    bad = await api_client.put("/api/custom-fields", json={"fields": [{"label": ""}]})
    assert bad.status_code == 400

    lead = Lead(project_id=project.id, subscriber_id="web:1", channel="web", first_name="Asha")
    db_session.add(lead)
    await db_session.commit()

    resp = await api_client.post("/api/inbox/threads/web:1/fields", json={
        "values": {ids["Issue type"]: "refund", ids["Order ID"]: "A-77"},
    })
    assert resp.status_code == 200
    assert resp.json()["fields"] == {ids["Issue type"]: "Refund", ids["Order ID"]: "A-77"}
    wrong = await api_client.post("/api/inbox/threads/web:1/fields", json={
        "values": {ids["Issue type"]: "Lost"},
    })
    assert wrong.status_code == 400 and "isn't one of the choices" in wrong.json()["detail"]
    ticket_field = await api_client.post("/api/inbox/threads/web:1/fields", json={
        "values": {ids["Priority customer"]: True},  # a ticket field can't go on a chat
    })
    assert ticket_field.status_code == 400

    threads = (await api_client.get("/api/inbox/threads")).json()
    assert threads[0]["fields"][ids["Order ID"]] == "A-77"
    detail = (await api_client.get("/api/inbox/threads/web:1")).json()
    assert detail["lead"]["fields"][ids["Issue type"]] == "Refund"

    cleared = await api_client.post("/api/inbox/threads/web:1/fields", json={
        "values": {ids["Order ID"]: ""},
    })
    assert cleared.json()["fields"] == {ids["Issue type"]: "Refund"}

    # Renaming keeps the values; changing a field's type starts it afresh.
    renamed = (await api_client.put("/api/custom-fields", json={"fields": [
        {**ISSUE, "id": ids["Issue type"], "label": "Problem"},
        {**ORDER, "id": ids["Order ID"], "type": "number"},
        {**VIP, "id": ids["Priority customer"]},
    ]})).json()["fields"]
    assert renamed[0]["id"] == ids["Issue type"] and renamed[0]["label"] == "Problem"
    assert renamed[1]["id"] != ids["Order ID"]


async def test_ticket_fields_reports_and_csv(
    api_client: AsyncClient, project: Project, db_session: AsyncSession
) -> None:
    await _admin(api_client, project)
    fields = (await api_client.put(
        "/api/custom-fields", json={"fields": [ISSUE, ORDER, VIP]}
    )).json()["fields"]
    ids = {f["label"]: f["id"] for f in fields}
    now = int(time.time() * 1000)
    for i, issue in enumerate(["Delivery", "Delivery", "Refund", None]):
        sid = f"web:{i}"
        db_session.add(Lead(
            project_id=project.id, subscriber_id=sid, channel="web", first_name=f"C{i}",
            metadata_json={"fields": {ids["Issue type"]: issue}} if issue else {},
        ))
        db_session.add(Message(
            project_id=project.id, subscriber_id=sid, role="lead", text="hi",
            created_at_ms=now - 1000,
        ))
    await db_session.flush()
    ticket = Ticket(
        project_id=project.id, subscriber_id="web:0", subject="Late", source="agent",
        channel="web", due_at_ms=now, created_at_ms=now, updated_at_ms=now,
    )
    db_session.add(ticket)
    await db_session.commit()

    resp = await api_client.patch(
        f"/api/tickets/{ticket.id}", json={"fields": {ids["Priority customer"]: "yes"}}
    )
    assert resp.status_code == 200
    assert resp.json()["fields"] == {ids["Priority customer"]: True}
    bad = await api_client.patch(
        f"/api/tickets/{ticket.id}", json={"fields": {ids["Issue type"]: "Refund"}}
    )
    assert bad.status_code == 400  # a chat field can't go on a ticket

    report = (await api_client.get("/api/reports?days=7")).json()["fields"]
    issue = next(r for r in report if r["label"] == "Issue type")
    assert (issue["total"], issue["filled"]) == (4, 3)
    assert issue["values"] == [{"value": "Delivery", "count": 2}, {"value": "Refund", "count": 1}]
    vip = next(r for r in report if r["label"] == "Priority customer")
    assert vip["values"] == [{"value": "Yes", "count": 1}, {"value": "No", "count": 0}]
    assert all(r["label"] != "Order ID" for r in report)  # text fields aren't counted

    csv = (await api_client.get("/api/exports/chats.csv?days=7")).text
    header = csv.splitlines()[0]
    assert header.endswith("Issue type,Order ID")
    assert "Refund" in csv


async def test_only_admins_define_fields(
    api_client: AsyncClient, project: Project
) -> None:
    await _admin(api_client, project)
    await api_client.post("/api/team", json={
        "username": "priya", "display_name": "Priya", "password": "secret-password",
        "project_ids": [project.id],
    })
    await api_client.post("/api/auth/logout")
    await api_client.post(
        "/api/auth/login", json={"username": "priya", "password": "secret-password"}
    )
    assert (await api_client.get("/api/custom-fields")).status_code == 200
    assert (await api_client.put("/api/custom-fields", json={"fields": []})).status_code == 403


async def test_views_can_filter_by_fields(api_client: AsyncClient, project: Project) -> None:
    await _admin(api_client, project)
    resp = await api_client.post("/api/inbox/views", json={
        "name": "Refunds", "filters": {"fields": {"abc": " Refund ", "empty": "  "}},
    })
    assert resp.status_code == 201
    assert resp.json()["filters"]["fields"] == {"abc": "Refund"}
    old = await api_client.post("/api/inbox/views", json={"name": "Old", "filters": {}})
    assert old.json()["filters"]["fields"] == {}
