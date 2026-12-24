"""Handing over open chats and tickets, taking them back, and everything that can go wrong."""

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.handover import HandedOver
from app.models.inbox_team import InboxTeam
from app.models.lead import Lead
from app.models.notification import Notification
from app.models.project import Project
from app.models.ticket import Ticket
from app.services import handover as svc
from app.services.conversations import apply_status

URL = "/api/inbox/handover"
PASSWORD = "secret-password"


async def _login(client: AsyncClient, username: str) -> None:
    s = get_settings()
    secret = s.ADMIN_PASSWORD if username == "boss" else PASSWORD
    name = s.ADMIN_USERNAME if username == "boss" else username
    await client.post("/api/auth/logout")
    resp = await client.post("/api/auth/login", json={"username": name, "password": secret})
    assert resp.status_code == 200


class World:
    """One project with priya, ravi and sam (team chats only); omar is in another project."""

    def __init__(self, client: AsyncClient, db: AsyncSession, project: Project, other: Project):
        self.client, self.db, self.pid, self.other = client, db, project.id, other.id
        self.at = 1

    async def chat(self, sub: str, owner: str | None = "priya", **more: Any) -> None:
        meta = {"assigned_to": owner} if owner else {}
        meta.update(more.pop("meta", {}))
        pid = more.pop("pid", self.pid)
        self.db.add(Lead(
            project_id=pid, subscriber_id=sub, channel="web", metadata_json=meta, **more
        ))
        await self.db.commit()

    async def ticket(self, sub: str, owner: str | None = "priya", **more: Any) -> int:
        row = Ticket(
            project_id=self.pid, subscriber_id=sub, subject="Help", assignee=owner, source="agent",
            channel="web", due_at_ms=1, created_at_ms=1, updated_at_ms=1, **more,
        )
        self.db.add(row)
        await self.db.commit()
        return row.id

    async def team(self, name: str, members: list[str]) -> int:
        row = InboxTeam(project_id=self.pid, name=name, members=members, created_at_ms=1)
        self.db.add(row)
        await self.db.commit()
        return row.id

    async def lead(self, sub: str) -> Lead:
        row = await self.db.scalar(
            select(Lead).where(Lead.project_id == self.pid, Lead.subscriber_id == sub)
            .execution_options(populate_existing=True)
        )
        assert row is not None
        return row

    async def owner(self, sub: str) -> str | None:
        return (await self.lead(sub)).metadata_json.get("assigned_to")

    async def tk(self, ticket_id: int) -> Ticket:
        row = await self.db.get(Ticket, ticket_id, populate_existing=True)
        assert row is not None
        return row

    async def give(self, owner: str = "priya", code: int = 200, **body: Any) -> dict[str, Any]:
        resp = await self.client.post(URL, json={"owner": owner, **body})
        assert resp.status_code == code, resp.text
        return dict(resp.json())

    async def back(self, owner: str = "priya") -> dict[str, int]:
        resp = await self.client.post(f"{URL}/take-back", json={"owner": owner})
        assert resp.status_code == 200, resp.text
        return dict(resp.json())

    async def undo(self, undo_id: str, code: int = 200) -> dict[str, Any]:
        resp = await self.client.post(f"{URL}/{undo_id}/undo")
        assert resp.status_code == code, resp.text
        return dict(resp.json())

    async def lent(self, owner: str = "priya") -> dict[str, Any] | None:
        found = (await self.client.get(URL)).json()["lent"].get(owner)
        return dict(found) if found else None

    async def bells(self, username: str) -> list[str]:
        rows = await self.db.scalars(
            select(Notification.title).where(Notification.username == username)
            .order_by(Notification.id)
        )
        return list(rows.all())


@pytest.fixture
async def world(
    api_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> World:
    project, other = Project(name="Brand"), Project(name="Other")
    db_session.add_all([project, other])
    await db_session.commit()
    api_client.headers["X-Project-Id"] = str(project.id)
    await _login(api_client, "boss")
    people = (("priya", project), ("ravi", project), ("sam", project), ("omar", other))
    for name, where in people:
        made = await api_client.post("/api/team", json={
            "username": name, "display_name": name.title(), "password": PASSWORD,
            "project_ids": [where.id],
            "project_scopes": {where.id: "teams" if name == "sam" else "all"},
        })
        assert made.status_code == 201
    w = World(api_client, db_session, project, other)

    def tick() -> int:  # every action happens a moment after the one before
        w.at += 1000
        return w.at

    monkeypatch.setattr("app.api.routes.handover._now_ms", tick)
    return w


async def test_moves_exactly_the_open_work(world: World) -> None:
    await world.chat("web:open")
    await world.chat("web:snoozed", conversation_status="snoozed", snoozed_until=9)
    await world.chat("web:closed", conversation_status="closed")
    await world.chat("web:blocked", status="blocked")
    await world.chat("web:ravi", "ravi")
    await world.chat("web:free", None)
    await world.chat("web:elsewhere", pid=world.other)
    active = [await world.ticket("web:open"), await world.ticket("web:ravi", status="pending")]
    done = await world.ticket("web:closed", status="resolved")

    moved = await world.give(to_user="ravi")
    assert (moved["chats"], moved["tickets"]) == (2, 2)
    assert await world.owner("web:open") == await world.owner("web:snoozed") == "ravi"
    snoozed = await world.lead("web:snoozed")
    assert (snoozed.conversation_status, snoozed.snoozed_until) == ("snoozed", 9)
    assert await world.owner("web:closed") == await world.owner("web:blocked") == "priya"
    assert await world.owner("web:free") is None
    assert [(await world.tk(t)).assignee for t in active] == ["ravi", "ravi"]
    assert (await world.tk(done)).assignee == "priya"
    elsewhere = await world.db.get(Lead, (world.other, "web:elsewhere"), populate_existing=True)
    assert elsewhere is not None and elsewhere.metadata_json["assigned_to"] == "priya"
    # The history says what happened, and there is one bell, not four.
    note = (await world.lead("web:open")).metadata_json["notes"][0]
    assert (note["kind"], note["text"]) == ("system", "Handed over from Priya to Ravi")
    assert await world.bells("ravi") == ["Admin handed you 2 chats and 2 tickets"]
    # Doing it again finds nothing, and says so.
    assert await world.give(to_user="ravi") == {"chats": 0, "tickets": 0, "undo_id": None}
    assert len(await world.bells("ravi")) == 1


async def test_only_chats_or_only_tickets(world: World) -> None:
    await world.chat("web:a")
    ticket = await world.ticket("web:a")
    moved = await world.give(to_user="ravi", tickets=False)
    assert (moved["chats"], moved["tickets"]) == (1, 0)
    assert (await world.tk(ticket)).assignee == "priya"
    moved = await world.give(to_user="ravi", chats=False)
    assert (moved["chats"], moved["tickets"]) == (0, 1)
    await world.give(to_user="ravi", chats=False, tickets=False, code=400)


async def test_who_may_and_to_whom(world: World) -> None:
    await world.chat("web:a")
    for bad in (
        {"to_user": "priya"}, {"to_user": "omar"}, {"to_user": "nobody-here"}, {"to_team": 999},
        {"to_user": "ravi", "to_team": 1},
    ):
        await world.give(code=400, **bad)
    people = (await world.client.get("/api/team")).json()
    ravi = next(p for p in people if p["username"] == "ravi")
    await world.client.patch(f"/api/team/{ravi['id']}", json={"is_active": False})
    await world.give(to_user="ravi", code=400)
    await world.client.patch(f"/api/team/{ravi['id']}", json={"is_active": True})
    assert await world.owner("web:a") == "priya"

    # An agent moves their own work only, and sees only their own numbers.
    await _login(world.client, "ravi")
    await world.give(to_user="ravi", code=403)
    for path in ("take-back", "leave"):
        resp = await world.client.post(f"{URL}/{path}", json={"owner": "priya"})
        assert resp.status_code == 403
    assert (await world.client.get(URL)).json()["work"] == {}
    everywhere = await world.client.get(f"{URL}/everywhere", params={"username": "priya"})
    assert everywhere.status_code == 403
    await _login(world.client, "priya")
    assert (await world.client.get(URL)).json()["work"] == {"priya": {"chats": 1, "tickets": 0}}
    undo_id = (await world.give(to_user="ravi"))["undo_id"]
    # Somebody else can't undo it, and trying doesn't use it up.
    await _login(world.client, "ravi")
    await world.undo(undo_id, code=409)
    await _login(world.client, "priya")
    assert await world.undo(undo_id) == {"chats": 1, "tickets": 0}
    await _login(world.client, "omar")
    assert (await world.client.post(URL, json={"owner": "omar"})).status_code == 403


async def test_undo_puts_everything_back_once(world: World) -> None:
    support, billing = await world.team("Support", ["priya"]), await world.team("Billing", ["ravi"])
    await world.chat("web:a", meta={"team_id": support, "phone": "123"})
    await world.chat("web:b")
    await world.chat("web:c", "sam")
    ticket = await world.ticket("web:a", team_id=support)
    others = await world.ticket("web:b", "sam", team_id=support)  # not priya's: keeps its owner
    undo_id = (await world.give(to_team=billing))["undo_id"]
    lead = await world.lead("web:a")
    assert "assigned_to" not in lead.metadata_json and lead.metadata_json["team_id"] == billing
    assert ((await world.tk(ticket)).assignee, (await world.tk(ticket)).team_id) == (None, billing)
    assert ((await world.tk(others)).assignee, (await world.tk(others)).team_id) == ("sam", billing)
    assert await world.bells("ravi") == ["Admin handed Billing 2 chats and 1 ticket"]

    assert await world.undo(undo_id) == {"chats": 2, "tickets": 1}
    meta = (await world.lead("web:a")).metadata_json
    assert (meta["assigned_to"], meta["team_id"], meta["phone"]) == ("priya", support, "123")
    assert "team_id" not in (await world.lead("web:b")).metadata_json
    back = await world.tk(ticket)
    assert (back.assignee, back.team_id) == ("priya", support)
    assert ((await world.tk(others)).assignee, (await world.tk(others)).team_id) == ("sam", support)
    assert await world.bells("ravi") == []
    assert await world.lent() is None
    await world.undo(undo_id, code=409)  # a second click does nothing


async def test_undo_leaves_what_changed_in_between(world: World) -> None:
    for sub in ("web:a", "web:b", "web:c"):
        await world.chat(sub)
    undo_id = (await world.give(to_user="ravi"))["undo_id"]
    await world.client.patch("/api/inbox/threads/web:a", json={"assigned_to": "sam"})
    await world.client.post(
        "/api/inbox/threads/bulk", json={"subscriber_ids": ["web:b"], "action": "close"}
    )
    assert await world.undo(undo_id) == {"chats": 1, "tickets": 0}
    assert [await world.owner(s) for s in ("web:a", "web:b", "web:c")] == ["sam", "ravi", "priya"]


async def test_take_back_only_what_is_still_open_and_still_there(world: World) -> None:
    for i in range(5):
        await world.chat(f"web:{i}")
    await world.chat("web:ravis", "ravi")
    open_t, done_t = await world.ticket("web:0"), await world.ticket("web:1")
    await world.give(to_user="ravi")
    assert await world.lent() == {"chats": 5, "tickets": 2, "with": ["Ravi"]}

    lead = await world.lead("web:1")  # finished
    apply_status(lead, "closed", world.at + 1)
    lead2 = await world.lead("web:2")  # finished, then the customer wrote again
    apply_status(lead2, "closed", world.at + 1)
    apply_status(lead2, "open", world.at + 2)
    await world.db.commit()
    await world.client.patch("/api/inbox/threads/web:3", json={"assigned_to": "sam"})
    for state in ("resolved", "open"):
        await world.client.patch(f"/api/tickets/{done_t}", json={"status": state})
    assert await world.lent() == {"chats": 2, "tickets": 1, "with": ["Ravi"]}

    await _login(world.client, "priya")
    assert await world.back() == {"chats": 2, "tickets": 1}
    owners = [await world.owner(f"web:{i}") for i in range(5)]
    assert owners == ["priya", "ravi", "ravi", "sam", "priya"]
    assert await world.owner("web:ravis") == "ravi"
    assert (await world.tk(open_t)).assignee == "priya"
    assert (await world.tk(done_t)).assignee == "ravi"
    assert (await world.bells("ravi"))[-1] == "Priya took back 2 chats and 1 ticket from you"
    assert await world.lent() is None
    assert await world.back() == {"chats": 0, "tickets": 0}  # double click


async def test_admin_takes_back_for_someone(world: World) -> None:
    await world.chat("web:a")
    await world.give(to_user="ravi")
    await world.back()
    assert await world.owner("web:a") == "priya"
    assert await world.bells("priya") == ["You have 1 chat back"]


async def test_handed_on_again_still_goes_back_to_the_first_owner(world: World) -> None:
    await world.chat("web:priya")
    await world.chat("web:ravi", "ravi")
    await world.give("priya", to_user="ravi")
    undo_id = (await world.give("ravi", to_user="sam"))["undo_id"]
    assert await world.lent("priya") == {"chats": 1, "tickets": 0, "with": ["Sam"]}
    assert await world.lent("ravi") == {"chats": 1, "tickets": 0, "with": ["Sam"]}
    # Undoing the second one restores the first one as it was.
    await world.undo(undo_id)
    assert await world.lent("priya") == {"chats": 1, "tickets": 0, "with": ["Ravi"]}
    await world.give("ravi", to_user="sam")
    assert await world.back("ravi") == {"chats": 1, "tickets": 0}
    assert await world.owner("web:priya") == "sam"
    assert await world.back("priya") == {"chats": 1, "tickets": 0}
    assert await world.owner("web:priya") == "priya"


async def test_given_back_by_handing_over(world: World) -> None:
    """Ravi hands everything to Priya: her own chat came home, nothing is left to take back."""
    await world.chat("web:priya")
    await world.give("priya", to_user="ravi")
    undo_id = (await world.give("ravi", to_user="priya"))["undo_id"]
    assert await world.lent("priya") is None and await world.lent("ravi") is None
    assert await world.back("priya") == {"chats": 0, "tickets": 0}
    await world.undo(undo_id)
    assert await world.owner("web:priya") == "ravi"
    assert (await world.lent("priya") or {})["chats"] == 1


async def test_to_a_team_or_nobody_then_someone_picks_it_up(world: World) -> None:
    support, billing = await world.team("Support", []), await world.team("Billing", ["ravi", "sam"])
    await world.chat("web:a", meta={"team_id": support})
    await world.chat("web:b")
    ticket = await world.ticket("web:a", team_id=support)
    await world.give(to_team=billing)
    assert await world.lent() == {"chats": 2, "tickets": 1, "with": ["Billing"]}
    # The team-only teammate can open them now, and Ravi picks one up.
    await _login(world.client, "sam")
    assert (await world.client.get("/api/inbox/threads/web:a")).status_code == 200
    await _login(world.client, "boss")
    await world.client.patch("/api/inbox/threads/web:b", json={"assigned_to": "ravi"})
    assert await world.back() == {"chats": 1, "tickets": 1}
    assert (await world.lead("web:a")).metadata_json["team_id"] == support
    assert (await world.tk(ticket)).team_id == support
    assert await world.owner("web:b") == "ravi"

    await world.give()  # nobody
    lead = await world.lead("web:a")
    assert "assigned_to" not in lead.metadata_json and lead.metadata_json["team_id"] == support
    assert (await world.lent() or {})["with"] == [None]
    assert await world.back() == {"chats": 1, "tickets": 1}


async def test_the_team_it_came_from_was_deleted(world: World) -> None:
    support, billing = await world.team("Support", []), await world.team("Billing", ["ravi"])
    await world.chat("web:a", meta={"team_id": support})
    undo_id = (await world.give(to_team=billing))["undo_id"]
    assert (await world.client.delete(f"/api/inbox/teams/{support}")).status_code == 204
    await world.undo(undo_id)
    meta = (await world.lead("web:a")).metadata_json
    assert meta["assigned_to"] == "priya" and "team_id" not in meta


async def test_people_who_leave(world: World) -> None:
    await world.chat("web:a")
    await world.chat("web:b", pid=world.other)
    people = {p["username"]: p["id"] for p in (await world.client.get("/api/team")).json()}
    where = await world.client.get(f"{URL}/everywhere", params={"username": "priya"})
    assert [(p["project_name"], p["chats"], p["tickets"]) for p in where.json()] == [
        ("Brand", 1, 0), ("Other", 1, 0),
    ]
    # Whoever had it is removed: the work can still be taken back, or handed on.
    await world.give(to_user="ravi")
    await world.client.delete(f"/api/team/{people['ravi']}")
    assert (await world.lent() or {})["chats"] == 1
    assert (await world.client.get(URL)).json()["work"] == {"ravi": {"chats": 1, "tickets": 0}}
    await world.back()
    assert await world.owner("web:a") == "priya"
    # The owner is removed: their work can still be handed over, and a new account with the
    # same name gets nothing from the old one.
    await world.client.delete(f"/api/team/{people['priya']}")
    assert (await world.give(to_user="sam"))["chats"] == 1
    assert await world.lent() is None
    resp = await world.client.post(f"{URL}/take-back", json={"owner": "priya"})
    assert resp.status_code == 400
    await world.client.post("/api/team", json={
        "username": "priya", "display_name": "New Priya", "password": PASSWORD,
        "project_ids": [world.pid],
    })
    assert await world.lent() is None


async def test_leave_it_there(world: World) -> None:
    await world.chat("web:a")
    await world.give(to_user="ravi")
    await world.client.post(f"{URL}/leave", json={"owner": "priya"})
    assert await world.lent() is None
    assert await world.owner("web:a") == "ravi"


async def test_deleted_chat_is_forgotten(world: World) -> None:
    await world.chat("web:a")
    ticket = await world.ticket("web:a")
    undo_id = (await world.give(to_user="ravi"))["undo_id"]
    resp = await world.client.delete("/api/inbox/threads/web:a")
    assert resp.status_code == 204, resp.text
    assert (await world.db.scalars(select(HandedOver))).all() == []
    assert await world.db.get(Ticket, ticket, populate_existing=True) is None
    assert await world.undo(undo_id) == {"chats": 0, "tickets": 0}
    assert await world.back() == {"chats": 0, "tickets": 0}


async def test_signals_are_quiet(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """No "ticket.updated" (it alerts every phone), and the website visitor is never told the
    team left."""
    sent: list[tuple[str, dict[str, Any]]] = []

    async def record(_pid: int, _sid: str, kind: str, data: dict[str, Any]) -> None:
        sent.append((kind, data))

    monkeypatch.setattr(svc, "publish_inbox_event", record)
    await world.chat("web:a")
    await world.ticket("web:a")
    await world.give()
    assert sent == [("handover.moved", {})]
    sent.clear()
    await world.back()
    assert [k for k, _ in sent] == ["lead.updated"]
    assert sent[0][1]["assigned_agent"]["name"] == "Priya"


async def test_merging_and_linking_a_handed_over_chat(world: World) -> None:
    async def warned(sub: str) -> str | None:
        thread = (await world.client.get(f"/api/inbox/threads/{sub}")).json()
        by = thread["lead"]["handed_over_by"]
        return by and by["name"]

    await _login(world.client, "boss")
    for sub in ("web:gone", "web:kept"):
        await world.chat(sub)
    for sub in ("web:other", "web:extra"):
        await world.chat(sub, "ravi")
    own = await world.ticket("web:gone")
    shared = await world.ticket("web:other", "ravi")
    assert await warned("web:gone") is None  # not handed over yet
    body = {"owner": "priya", "chats": True, "tickets": True, "to_user": "ravi", "to_team": None}
    assert (await world.client.post(URL, json=body)).status_code == 200
    assert await warned("web:gone") == "Priya"
    assert await warned("web:other") is None  # ravi's own chat

    link = await world.client.post(
        "/api/inbox/threads/web:kept/ticket-links", json={"ticket_id": shared}
    )
    into = await world.client.post(
        "/api/inbox/threads/web:kept/merge", json={"from_subscriber_id": "web:extra"}
    )
    away = await world.client.post(
        "/api/inbox/threads/web:other/merge", json={"from_subscriber_id": "web:gone"}
    )
    assert [r.status_code for r in (link, into, away)] == [200, 200, 200]
    assert await warned("web:gone") is None  # finished: there is nothing to take back
    assert await warned("web:kept") == "Priya"

    back = await world.client.post(f"{URL}/take-back", json={"owner": "priya"})
    assert (back.json()["chats"], back.json()["tickets"]) == (1, 1)
    assert await world.owner("web:kept") == "priya"
    assert await world.owner("web:other") == "ravi"
    assert (await world.tk(own)).assignee == "priya"
    assert (await world.tk(shared)).assignee == "ravi"
    kept = (await world.client.get("/api/inbox/threads/web:kept")).json()["lead"]
    assert [t["id"] for t in kept["linked_tickets"]] == [shared]
    assert [m["subscriber_id"] for m in kept["merged_from"]] == ["web:extra"]
    assert kept["handed_over_by"] is None
