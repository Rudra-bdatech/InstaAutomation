"""Integration tests for admin auth, flows CRUD, contacts CRM, and legal endpoints."""

from httpx import AsyncClient

from app.core.config import get_settings


async def test_legal_pages_return_200(api_client: AsyncClient) -> None:
    for path in ["/privacy", "/terms", "/data-deletion"]:
        resp = await api_client.get(path)
        assert resp.status_code == 200


async def test_admin_login_and_flow_lifecycle(api_client: AsyncClient) -> None:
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
