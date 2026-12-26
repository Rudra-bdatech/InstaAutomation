"""The Manager level: runs the whole of their own project and nothing outside it."""

import re
from typing import Any

import pytest
from fastapi.routing import APIRoute
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SESSION_COOKIE_NAME, get_current_admin, get_main_admin
from app.core.security import create_session_token, hash_password
from app.main import app
from app.models.flow import Flow
from app.models.help import HelpArticle
from app.models.lead import Lead
from app.models.project import Project
from app.models.team import ProjectMember, TeamUser


async def _person(
    db: AsyncSession, name: str, scopes: dict[int, str], admin: bool = False
) -> dict[str, str]:
    user = TeamUser(
        username=name, display_name=name.title(), password_hash=hash_password("x" * 10),
        is_admin=admin,
    )
    db.add(user)
    await db.flush()
    for pid, scope in scopes.items():
        db.add(ProjectMember(user_id=user.id, project_id=pid, scope=scope))
    await db.commit()
    token = create_session_token(
        name, role="agent", user_id=user.id, password_hash=user.password_hash
    )
    return {"Cookie": f"{SESSION_COOKIE_NAME}={token}"}


@pytest.fixture
async def other(db_session: AsyncSession) -> Project:
    p = Project(name="Other")
    db_session.add(p)
    await db_session.commit()
    return p


def _needs(route: APIRoute) -> set[Any]:
    found: set[Any] = set()
    todo = [route.dependant]
    while todo:
        d = todo.pop()
        found.add(d.call)
        todo.extend(d.dependencies)
    return found


def _routes() -> list[tuple[str, APIRoute]]:
    out = []
    todo = list(app.routes)
    while todo:
        r = todo.pop()
        if isinstance(r, APIRoute):
            out += [(m, r) for m in sorted(r.methods - {"HEAD", "OPTIONS"})]
        else:  # newer FastAPI keeps an included router as one entry
            inner = getattr(r, "original_router", None) or getattr(r, "router", None)
            todo.extend(getattr(inner, "routes", None) or [])
    return out


# A signed-in person's own things, and pages for visitors: no project's data behind them.
PERSONAL = re.compile(
    r"^/(api/auth/|api/push/|api/notifications|api/media/upload|api/inbox/away|api/projects$"
    r"|api/projects/overview$|health|api/widget|widget|help|auth/|meta|r/|l/|e/|legal|privacy|terms"
    r"|data-deletion|webhook|internal|unsubscribe|assets)"
)


async def test_manager_of_one_project_cannot_touch_another(
    api_client: AsyncClient, db_session: AsyncSession, project: Project, other: Project
) -> None:
    """Every address in the app, aimed at a project they aren't on."""
    me = await _person(db_session, "asha", {project.id: "manager"})
    tried = 0
    leaks = []
    for method, route in _routes():
        needs = {getattr(c, "__name__", "") for c in _needs(route)}
        guarded = needs & {
            "get_project", "get_inbox_project", "get_project_manager", "get_current_admin",
            "get_main_admin", "get_current_user",
        }
        if not guarded or PERSONAL.match(route.path):
            continue
        path = route.path.replace("{project_id}", str(other.id))
        path = re.sub(r"\{[^}]+\}", "1", path)
        res = await api_client.request(
            method, path, params={"project_id": other.id},
            headers={**me, "X-Project-Id": str(other.id)}, json={"widget_settings": {}},
        )
        tried += 1
        # 422 is only the form being refused: then the project check has to be there as well.
        if res.status_code not in (403, 404) and not (
            res.status_code == 422 and guarded - {"get_current_user"}
        ):
            leaks.append((method, route.path, res.status_code))
    assert not leaks
    assert tried > 120, tried


async def test_every_admin_address_is_still_closed_to_a_manager(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    me = await _person(db_session, "asha", {project.id: "manager"})
    admin_only = [
        (m, r) for m, r in _routes() if _needs(r) & {get_current_admin, get_main_admin}
    ]
    names = {r.path for _, r in admin_only}
    assert {"/api/team", "/api/team/{user_id}", "/api/audit", "/api/email/microsoft-app"} <= names
    for method, route in admin_only:
        path = route.path.replace("{project_id}", str(project.id))
        path = re.sub(r"\{[^}]+\}", "1", path)
        res = await api_client.request(
            method, path, headers={**me, "X-Project-Id": str(project.id)},
            params={"project_id": project.id, "username": "x"}, json={},
        )
        assert res.status_code == 403, (method, route.path, res.status_code)
    # Making and deleting projects is among them.
    assert ("POST", "/api/projects") in {(m, r.path) for m, r in admin_only}
    assert ("DELETE", "/api/projects/{project_id}") in {(m, r.path) for m, r in admin_only}


async def test_manager_runs_their_own_project(
    api_client: AsyncClient, db_session: AsyncSession, project: Project, other: Project
) -> None:
    me = await _person(db_session, "asha", {project.id: "manager", other.id: "all"})
    here = {**me, "X-Project-Id": str(project.id)}
    there = {**me, "X-Project-Id": str(other.id)}
    pages = [
        "/api/analytics/summary", "/api/contacts", "/api/flows", "/api/inbox/teams/people",
        "/api/inbox/threads", "/api/tickets",
    ]
    for page in pages:
        assert (await api_client.get(page, headers=here)).status_code == 200, page
    # In the other project they only answer chats.
    for page in pages[:4]:
        assert (await api_client.get(page, headers=there)).status_code == 403, page
    assert (await api_client.get("/api/inbox/threads", headers=there)).status_code == 200

    res = await api_client.patch(
        f"/api/projects/{project.id}", headers=me, json={"handoff_message": "Hi from Asha"}
    )
    assert res.status_code == 200
    res = await api_client.patch(
        f"/api/projects/{other.id}", headers=me, json={"handoff_message": "nope"}
    )
    assert res.status_code == 403
    assert (await api_client.get(f"/api/projects/{other.id}", headers=me)).status_code == 403
    # The Chat Editor doesn't need its switch here, and still does in the other project.
    assert (
        await api_client.get(f"/api/projects/{project.id}/chat-editor", headers=me)
    ).status_code == 200
    assert (
        await api_client.get(f"/api/projects/{other.id}/chat-editor", headers=me)
    ).status_code == 403

    listed = (await api_client.get("/api/projects", headers=me)).json()
    assert {p["id"]: p["can_manage"] for p in listed} == {project.id: True, other.id: False}
    overview = (await api_client.get("/api/projects/overview", headers=me)).json()
    assert [p["id"] for p in overview] == [project.id]


async def test_things_of_another_project_cannot_be_reached_by_number(
    api_client: AsyncClient, db_session: AsyncSession, project: Project, other: Project
) -> None:
    """Their own project selected, but the number of something in another one."""
    me = await _person(db_session, "asha", {project.id: "manager"})
    here = {**me, "X-Project-Id": str(project.id)}
    flow = Flow(project_id=other.id, name="Secret flow", trigger_type="message_contains")
    article = HelpArticle(
        project_id=other.id, slug="secret", title="Secret", body_html="<p>x</p>",
        created_at_ms=1, updated_at_ms=1,
    )
    db_session.add_all([flow, article])
    await db_session.commit()
    for method, path in [
        ("GET", f"/api/flows/{flow.id}"), ("DELETE", f"/api/flows/{flow.id}"),
        ("GET", f"/help-preview/{article.id}"),
    ]:
        res = await api_client.request(method, path, headers=here)
        assert res.status_code == 404, path
    assert await db_session.scalar(select(func.count()).select_from(Flow)) == 1


async def test_agent_gets_none_of_it(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    for name, scope in (("abe", "all"), ("bea", "teams")):
        me = await _person(db_session, name, {project.id: scope})
        here = {**me, "X-Project-Id": str(project.id)}
        for page in ("/api/flows", "/api/contacts", "/api/analytics/summary"):
            assert (await api_client.get(page, headers=here)).status_code == 403
        for path in (f"/api/projects/{project.id}", "/api/projects/overview"):
            assert (await api_client.get(path, headers=me)).status_code == 403
        assert (await api_client.get("/api/projects", headers=me)).json()[0]["can_manage"] is False


async def test_losing_the_manager_level_works_at_once(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    boss = await _person(db_session, "boss", {}, admin=True)
    me = await _person(db_session, "asha", {project.id: "manager"})
    here = {**me, "X-Project-Id": str(project.id)}
    assert (await api_client.get("/api/flows", headers=here)).status_code == 200
    uid = await db_session.scalar(select(TeamUser.id).where(TeamUser.username == "asha"))
    res = await api_client.patch(
        f"/api/team/{uid}", headers=boss, json={"project_scopes": {project.id: "all"}}
    )
    assert res.json()["project_scopes"] == {str(project.id): "all"}
    assert (await api_client.get("/api/flows", headers=here)).status_code == 403


async def test_manager_cannot_bring_people_in(
    api_client: AsyncClient, db_session: AsyncSession, project: Project, other: Project
) -> None:
    me = await _person(db_session, "asha", {project.id: "manager"})
    await _person(db_session, "abe", {project.id: "all"})
    await _person(db_session, "zed", {other.id: "all"})
    here = {**me, "X-Project-Id": str(project.id)}
    people = (await api_client.get("/api/inbox/teams/people", headers=here)).json()
    assert "zed" not in {p["username"] for p in people}  # not even the name
    res = await api_client.post(
        "/api/inbox/teams", headers=here,
        json={"name": "Billing", "members": ["zed"], "grant_access": ["zed"]},
    )
    assert res.status_code == 403
    res = await api_client.post(
        "/api/inbox/teams", headers=here, json={"name": "Billing", "members": ["abe"]}
    )
    assert res.status_code == 201
    team = {p["username"]: p["role"] for p in
            (await api_client.get("/api/inbox/team", headers=here)).json()}
    assert team["asha"] == "manager" and team["abe"] == "agent"


async def test_only_admin_or_manager_deletes_a_chat(
    api_client: AsyncClient, db_session: AsyncSession, project: Project
) -> None:
    db_session.add(Lead(project_id=project.id, subscriber_id="web:1", channel="web"))
    await db_session.commit()
    agent = await _person(db_session, "abe", {project.id: "all"})
    boss = await _person(db_session, "asha", {project.id: "manager"})
    pid = {"X-Project-Id": str(project.id)}
    url = "/api/inbox/threads/web:1"
    assert (await api_client.delete(url, headers={**agent, **pid})).status_code == 403
    assert (await api_client.delete(url, headers={**boss, **pid})).status_code == 204


async def test_connecting_instagram_checks_the_project(
    api_client: AsyncClient, db_session: AsyncSession, project: Project, other: Project
) -> None:
    from app.core.security import create_oauth_state

    me = await _person(db_session, "asha", {project.id: "manager"})
    res = await api_client.get(f"/auth/meta/start?project_id={other.id}", headers=me)
    assert res.status_code == 403
    res = await api_client.get(f"/auth/microsoft/start?project_id={other.id}", headers=me)
    assert res.status_code == 403
    state = create_oauth_state(other.id, "instagram")
    res = await api_client.get(f"/auth/meta/callback?code=x&state={state}", headers=me)
    assert res.status_code == 403
