"""Integration tests for admin auth, flows CRUD, contacts CRM, and legal endpoints."""

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.flow import Flow
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project


async def test_legal_pages_return_200(api_client: AsyncClient) -> None:
    for path in ["/privacy", "/terms", "/data-deletion"]:
        resp = await api_client.get(path)
        assert resp.status_code == 200


async def test_admin_login_and_flow_lifecycle(api_client: AsyncClient, project: Project) -> None:
    settings = get_settings()

    # Unauthenticated request rejected
    unauth = await api_client.get("/api/flows")
    assert unauth.status_code == 401

    # Login
    login_resp = await api_client.post(
        "/api/auth/login",
        json={"username": settings.ADMIN_USERNAME, "password": settings.ADMIN_PASSWORD},
    )
    assert login_resp.status_code == 200

    # Project-scoped routes need a selected project
    assert (await api_client.get("/api/flows")).status_code == 400
    api_client.headers["X-Project-Id"] = str(project.id)

    # Create flow
    create_resp = await api_client.post(
        "/api/flows",
        json={
            "name": "Reel Guide",
            "trigger_type": "comment",
            "keyword": "GUIDE",
            "public_replies": ["Check DMs!"],
        },
    )
    assert create_resp.status_code == 201
    flow_id = create_resp.json()["id"]

    # Publish flow
    pub_resp = await api_client.post(f"/api/flows/{flow_id}/publish")
    assert pub_resp.status_code == 200
    assert pub_resp.json()["status"] == "published"

    # List contacts & summary
    contacts_resp = await api_client.get("/api/contacts")
    assert contacts_resp.status_code == 200
    summary_resp = await api_client.get("/api/analytics/summary")
    assert summary_resp.status_code == 200
    assert summary_resp.json()["flows"] == 1


async def _login(api_client: AsyncClient) -> None:
    s = get_settings()
    resp = await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    assert resp.status_code == 200


async def test_routes_only_return_selected_project_data(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    a = Project(name="A")
    b = Project(name="B")
    db_session.add_all([a, b])
    await db_session.flush()
    db_session.add_all(
        [
            # The same Instagram user can be a contact of both projects.
            Lead(project_id=a.id, subscriber_id="same", username="alice_a"),
            Lead(project_id=b.id, subscriber_id="same", username="alice_b"),
            Flow(project_id=a.id, name="A flow"),
        ]
    )
    await db_session.flush()
    db_session.add(
        Message(project_id=b.id, subscriber_id="same", role="lead", text="hi b", created_at_ms=1)
    )
    await db_session.commit()
    await _login(api_client)

    api_client.headers["X-Project-Id"] = str(b.id)
    assert (await api_client.get("/api/flows")).json() == []
    threads = (await api_client.get("/api/inbox/threads")).json()
    assert [(t["username"], t["last_message"]) for t in threads] == [("alice_b", "hi b")]

    api_client.headers["X-Project-Id"] = str(a.id)
    flows = (await api_client.get("/api/flows")).json()
    assert [f["name"] for f in flows] == ["A flow"]
    thread = (await api_client.get("/api/inbox/threads/same")).json()
    assert thread["lead"]["username"] == "alice_a"
    assert thread["messages"] == []

    # A flow of project A is invisible from project B.
    api_client.headers["X-Project-Id"] = str(b.id)
    assert (await api_client.get(f"/api/flows/{flows[0]['id']}")).status_code == 404


async def test_project_crud_and_last_project_guard(
    api_client: AsyncClient, project: Project
) -> None:
    await _login(api_client)

    created = (await api_client.post("/api/projects", json={"name": "Client X"})).json()
    assert created["widget_key"]
    names = [p["name"] for p in (await api_client.get("/api/projects")).json()]
    assert names == ["Default", "Client X"]

    resp = await api_client.patch(
        f"/api/projects/{created['id']}",
        json={"widget_origins": ["clientx.com", "https://shop.clientx.com/page"]},
    )
    assert resp.json()["widget_origins"] == ["https://clientx.com", "https://shop.clientx.com"]

    # Same Instagram account can't be connected to two projects.
    resp = await api_client.patch(f"/api/projects/{created['id']}", json={"ig_user_id": "me"})
    assert resp.status_code == 409

    resp = await api_client.post(f"/api/projects/{project.id}/disconnect-instagram")
    assert resp.json()["ig_connected"] is False

    assert (await api_client.delete(f"/api/projects/{created['id']}")).status_code == 204
    assert (await api_client.delete(f"/api/projects/{project.id}")).status_code == 400


async def test_privacy_page_explains_mailbox_limits_and_contact(api_client: AsyncClient) -> None:
    settings = get_settings()
    page = (await api_client.get("/privacy")).text
    assert settings.LEGAL_COMPANY in page
    assert settings.LEGAL_CONTACT_EMAIL in page
    assert "Only one folder is opened" in page
    assert "Gemini" in page
    terms = (await api_client.get("/terms")).text
    assert settings.LEGAL_COMPANY in terms


async def test_analytics_summary_excludes_test_leads(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    db_session.add_all(
        [
            Lead(project_id=project.id, subscriber_id="real_1", username="real_user", is_test=False),
            Lead(project_id=project.id, subscriber_id="test_1", username="test_user", is_test=True),
            Message(
                project_id=project.id,
                subscriber_id="real_1",
                role="lead",
                text="real msg",
                created_at_ms=100,
            ),
            Message(
                project_id=project.id,
                subscriber_id="test_1",
                role="lead",
                text="test msg",
                created_at_ms=200,
            ),
        ]
    )
    await db_session.commit()
    await _login(api_client)

    resp = await api_client.get("/api/analytics/summary", headers={"X-Project-Id": str(project.id)})
    assert resp.status_code == 200
    data = resp.json()
    assert data["leads"] == 1
    assert data["messages"] == 1


async def test_contacts_at_username_search(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    db_session.add_all(
        [
            Lead(project_id=project.id, subscriber_id="s1", username="alice_dev"),
            Lead(project_id=project.id, subscriber_id="s2", username="bob_user"),
        ]
    )
    await db_session.commit()
    await _login(api_client)

    resp = await api_client.get(
        "/api/contacts", params={"q": "@alice"}, headers={"X-Project-Id": str(project.id)}
    )
    assert resp.status_code == 200
    assert [c["username"] for c in resp.json()] == ["alice_dev"]
