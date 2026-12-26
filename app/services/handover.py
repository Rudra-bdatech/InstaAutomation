"""Hand over someone's open chats and tickets to a teammate, a team or nobody, and back.

Each moved chat or ticket is remembered in `handed_over` (whose it was, who has it), so the
owner can take back exactly those, and only while they are still open and still with the
person who got them. Undo works for a few minutes and puts everything back as it was.
"""

import asyncio
import json
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, TypeVar

from sqlalchemy import delete, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.live import tell_after_commit
from app.core.redis import get_redis, publish_inbox_event
from app.models.handover import HandedOver
from app.models.inbox_team import InboxTeam
from app.models.lead import Lead
from app.models.notification import Notification
from app.models.setting import AppSetting
from app.models.team import TeamUser
from app.models.ticket import Ticket, TicketEvent
from app.services import tickets as ticket_svc
from app.services.conversations import BLOCKED, CLOSED
from app.services.notifications import project_usernames

UNDO_SECONDS = 300
DEADLOCK = "40P01"
ATTEMPTS = 5
MAX_NOTES = 100

Key = tuple[str, int]  # (subscriber_id, ticket_id); ticket_id 0 is the chat itself
T = TypeVar("T")


@dataclass
class Moved:
    """What one hand over (or taking back) did."""

    chats: list[str] = field(default_factory=list)
    tickets: list[tuple[str, int]] = field(default_factory=list)
    undo_id: str | None = None

    def counts(self) -> dict[str, int]:
        return {"chats": len(self.chats), "tickets": len(self.tickets)}


def _undo_key(project_id: int, undo_id: str) -> str:
    return f"instaflow:{project_id}:handover:{undo_id}"


async def _retrying(db: AsyncSession, work: Callable[[], Awaitable[T]]) -> T:
    """Two things locking the same chats in a different order: Postgres stops one of them and
    undoes its changes. Wait a moment for the other to finish, then start again."""
    for attempt in range(1, ATTEMPTS + 1):
        try:
            return await work()
        except DBAPIError as exc:
            await db.rollback()
            if attempt == ATTEMPTS or not _is_deadlock(exc):
                raise
            await asyncio.sleep(0.2 * attempt)
    raise AssertionError("unreachable")


def _is_deadlock(exc: DBAPIError) -> bool:
    return DEADLOCK in (getattr(exc.orig, "sqlstate", None), getattr(exc.orig, "pgcode", None))


async def names(db: AsyncSession, usernames: set[str]) -> dict[str, str]:
    """Display names as the team sees them. People who left keep their username."""
    rows = (
        await db.execute(
            select(TeamUser.username, TeamUser.display_name).where(TeamUser.username.in_(usernames))
        )
    ).all()
    return {
        **{u: u for u in usernames},
        **{u: n for u, n in rows},
        get_settings().ADMIN_USERNAME: "Admin",
    }


async def _public_profile(db: AsyncSession, username: str) -> dict[str, Any] | None:
    """The name and photo the website visitor sees for this person."""
    if username == get_settings().ADMIN_USERNAME:
        photo = await db.scalar(
            select(AppSetting.value).where(AppSetting.key == f"user_avatar:{username}")
        )
        name = "Team" if username.lower() == "admin" else username
    else:
        user = await db.scalar(select(TeamUser).where(TeamUser.username == username))
        if user is None:
            return None
        name, photo = user.display_name, user.avatar_url
    initials = "".join(part[0] for part in name.split()[:2]).upper()
    return {"name": name, "initials": initials, "avatar_url": photo or None}


def work_text(chats: int, tickets: int) -> str:
    parts = []
    if chats:
        parts.append(f"{chats} chat{'' if chats == 1 else 's'}")
    if tickets:
        parts.append(f"{tickets} ticket{'' if tickets == 1 else 's'}")
    return " and ".join(parts)


# --- reading ---------------------------------------------------------------------------------


def _open_leads(project_id: int) -> Any:
    return select(Lead).where(
        Lead.project_id == project_id,
        Lead.conversation_status != CLOSED,
        Lead.status != BLOCKED,
    )


def _open_tickets(project_id: int) -> Any:
    return select(Ticket).where(
        Ticket.project_id == project_id, Ticket.status.in_(ticket_svc.ACTIVE)
    )


def _still_with(rec: HandedOver, assignee: str | None, team_id: int | None) -> bool:
    if (assignee or None) != rec.holder:
        return False
    return rec.holder_team is None or team_id == rec.holder_team


async def open_work(db: AsyncSession, project_id: int) -> dict[str, dict[str, int]]:
    """Open chats and tickets per username, including people who can't sign in any more."""
    out: dict[str, dict[str, int]] = {}
    leads = _open_leads(project_id).with_only_columns(Lead.metadata_json["assigned_to"].as_string())
    tickets = _open_tickets(project_id).with_only_columns(Ticket.assignee)
    for kind, stmt in (("chats", leads), ("tickets", tickets)):
        for name in (await db.scalars(stmt)).all():
            if name:
                out.setdefault(name, {"chats": 0, "tickets": 0})[kind] += 1
    return out


async def _finished_since(db: AsyncSession, recs: list[HandedOver]) -> set[int]:
    """Tickets resolved or closed after they were handed over (even if reopened later)."""
    since = {r.ticket_id: r.at_ms for r in recs if r.ticket_id}
    if not since:
        return set()
    events = (
        await db.scalars(
            select(TicketEvent).where(
                TicketEvent.ticket_id.in_(since), TicketEvent.kind == "status"
            )
        )
    ).all()
    done = (ticket_svc.RESOLVED, ticket_svc.CLOSED_TICKET)
    return {
        e.ticket_id
        for e in events
        if (e.data or {}).get("new") in done and e.created_at_ms > since[e.ticket_id]
    }


async def _lent(
    db: AsyncSession, project_id: int, owner: str | None = None, *, lock: bool = False
) -> tuple[list[tuple[HandedOver, Lead]], list[tuple[HandedOver, Ticket]]]:
    """Chats and tickets handed over that are still open and still with whoever got them."""
    stmt = select(HandedOver).where(HandedOver.project_id == project_id)
    if owner is not None:
        stmt = stmt.where(HandedOver.owner == owner)
    recs = list((await db.scalars(stmt.execution_options(populate_existing=True))).all())
    if not recs:
        return [], []
    chat_recs = {r.subscriber_id: r for r in recs if not r.ticket_id}
    ticket_recs = {r.ticket_id: r for r in recs if r.ticket_id}
    tickets_stmt = (
        _open_tickets(project_id).where(Ticket.id.in_(ticket_recs)).order_by(Ticket.id)
    )
    leads_stmt = (
        _open_leads(project_id)
        .where(Lead.subscriber_id.in_(chat_recs))
        .order_by(Lead.subscriber_id)
    )
    if lock:
        tickets_stmt = _locked(tickets_stmt)
        leads_stmt = _locked(leads_stmt)
    tickets = (await db.scalars(tickets_stmt)).all()
    leads = (await db.scalars(leads_stmt)).all()
    finished = await _finished_since(db, recs)
    lent_chats = []
    for lead in leads:
        rec, meta = chat_recs[lead.subscriber_id], lead.metadata_json or {}
        closed_since = (lead.last_closed_at_ms or 0) > rec.at_ms
        if not closed_since and _still_with(rec, meta.get("assigned_to"), meta.get("team_id")):
            lent_chats.append((rec, lead))
    lent_tickets = [
        (ticket_recs[t.id], t)
        for t in tickets
        if t.id not in finished and _still_with(ticket_recs[t.id], t.assignee, t.team_id)
    ]
    return lent_chats, lent_tickets


def _locked(stmt: Any) -> Any:
    """Lock the rows and read them as they are now, not as this session remembers them."""
    return stmt.with_for_update().execution_options(populate_existing=True)


async def chat_owner(db: AsyncSession, lead: Lead) -> dict[str, str] | None:
    """Whose chat this really is, while they can still take it back. None: nobody else's."""
    rec = await db.get(HandedOver, (lead.project_id, lead.subscriber_id, 0))
    if rec is None or rec.holder == rec.owner:
        return None
    if rec.owner not in await project_usernames(db, lead.project_id):
        return None
    chats, _ = await _lent(db, lead.project_id, rec.owner)
    if all(r.subscriber_id != lead.subscriber_id for r, _ in chats):
        return None
    return {"username": rec.owner, "name": (await names(db, {rec.owner}))[rec.owner]}


async def lent_out(db: AsyncSession, project_id: int) -> dict[str, dict[str, Any]]:
    """Per owner: how much of their work is with others, and with whom."""
    chats, tickets = await _lent(db, project_id)
    teams = {
        t.id: t.name
        for t in (
            await db.scalars(select(InboxTeam).where(InboxTeam.project_id == project_id))
        ).all()
    }
    shown = await names(db, {r.holder for r, _ in [*chats, *tickets] if r.holder})
    out: dict[str, dict[str, Any]] = {}
    for kind, rows in (("chats", chats), ("tickets", tickets)):
        for rec, _ in rows:
            if rec.holder == rec.owner:
                continue  # it came back to them through someone else
            mine = out.setdefault(rec.owner, {"chats": 0, "tickets": 0, "with": []})
            mine[kind] += 1
            who = (
                shown[rec.holder] if rec.holder
                else teams.get(rec.holder_team or 0)  # None: nobody
            )
            if who not in mine["with"]:
                mine["with"].append(who)
    return out


# --- changing --------------------------------------------------------------------------------


def _note(meta: dict[str, Any], text: str, actor: str, actor_name: str, at_ms: int) -> None:
    """A line in the chat's history (only the team sees it)."""
    entry = {
        "id": uuid.uuid4().hex[:12],
        "kind": "system",
        "author": actor_name,
        "author_username": actor,
        "text": text,
        "created_at_ms": at_ms,
    }
    meta["notes"] = [entry, *(meta.get("notes") or [])][:MAX_NOTES]


def _set_chat(
    lead: Lead, assignee: str | None, team: tuple[bool, int | None], note: tuple[str, str, str],
    at_ms: int,
) -> None:
    """Give the chat to someone. `team` is (change it?, new team id)."""
    meta = dict(lead.metadata_json or {})
    if assignee:
        meta["assigned_to"] = assignee
    else:
        meta.pop("assigned_to", None)
    if team[0]:
        if team[1] is None:
            meta.pop("team_id", None)
        else:
            meta["team_id"] = team[1]
    _note(meta, *note, at_ms)
    lead.metadata_json = meta


def _set_ticket(
    db: AsyncSession, ticket: Ticket, assignee: str | None, team: tuple[bool, int | None],
    actor: str, at_ms: int,
) -> None:
    if assignee != ticket.assignee:
        db.add(TicketEvent(
            ticket_id=ticket.id, kind="assigned", actor=f"agent:{actor}",
            data={"old": ticket.assignee, "new": assignee}, created_at_ms=at_ms,
        ))
        ticket.assignee = assignee
    if team[0] and team[1] != ticket.team_id:
        db.add(TicketEvent(
            ticket_id=ticket.id, kind="team", actor=f"agent:{actor}",
            data={"old": ticket.team_id, "new": team[1]}, created_at_ms=at_ms,
        ))
        ticket.team_id = team[1]
    ticket.updated_at_ms = at_ms


def _bell(
    project_id: int, username: str, title: str, body: str, at_ms: int, got: Moved | None = None
) -> Notification:
    """`got`: what this person now has; clicking the bell opens that list."""
    kind = "handover"
    if got is not None:
        kind = "handover_chats" if got.chats else "handover_tickets"
    return Notification(
        username=username, project_id=project_id, kind=kind, subscriber_id="",
        title=title[:200], body=body[:300], created_at_ms=at_ms,
    )


async def _tell_screens(db: AsyncSession, project_id: int, moved: Moved, to: str | None) -> None:
    """Refresh open Inboxes, without a push for every ticket. The website visitor only hears
    about a new person; no team or "nobody" news that would look like the team left."""
    agent = await _public_profile(db, to) if to else None
    for sid in moved.chats:
        if agent:
            await publish_inbox_event(
                project_id, sid, "lead.updated", {"assigned_to": to, "assigned_agent": agent}
            )
        else:
            await publish_inbox_event(project_id, sid, "handover.moved", {})
    for sid in {sid for sid, _ in moved.tickets} - set(moved.chats):
        await publish_inbox_event(project_id, sid, "handover.moved", {})


async def hand_over(
    db: AsyncSession, project_id: int, *, owner: str, actor: str, chats: bool, tickets: bool,
    to_user: str | None, to_team: InboxTeam | None, at_ms: int,
) -> Moved:
    """Move all of someone's open work in this project. The route has checked the people."""
    team_id = to_team.id if to_team else None
    team_name = to_team.name if to_team else ""
    team_members = list(to_team.members or []) if to_team else []

    async def work() -> tuple[Moved, list[dict[str, Any]], list[Notification]]:
        shown = await names(db, {owner, actor, *([to_user] if to_user else [])})
        allowed = set(await project_usernames(db, project_id))
        target = shown[to_user] if to_user else team_name if team_id else "nobody"
        mine: list[tuple[Key, Lead | Ticket, str | None, int | None]] = []
        if tickets:
            stmt = _open_tickets(project_id).where(Ticket.assignee == owner).order_by(Ticket.id)
            for t in (await db.scalars(_locked(stmt))).all():
                mine.append(((t.subscriber_id, t.id), t, t.assignee, t.team_id))
        if chats:
            stmt = (
                _open_leads(project_id)
                .where(Lead.metadata_json["assigned_to"].as_string() == owner)
                .order_by(Lead.subscriber_id)
            )
            for ld in (await db.scalars(_locked(stmt))).all():
                mine.append(
                    ((ld.subscriber_id, 0), ld, owner, (ld.metadata_json or {}).get("team_id"))
                )
        old = {
            (r.subscriber_id, r.ticket_id): r
            for r in (
                await db.scalars(
                    select(HandedOver)
                    .where(HandedOver.project_id == project_id)
                    .execution_options(populate_existing=True)
                )
            ).all()
        }
        # Work this person was only looking after still belongs to whoever gave it to them.
        lent_chats, lent_tickets = await _lent(db, project_id)
        looked_after = {
            (r.subscriber_id, r.ticket_id)
            for r, _ in [*lent_chats, *lent_tickets]
            if r.holder == owner and r.owner in allowed
        }
        moved = Moved()
        undo: list[dict[str, Any]] = []
        in_batch = {key[1] for key, *_ in mine}
        text = f"Handed over from {shown[owner]} to {target}"
        for key, item, _assignee, had_team in mine:
            rec = old.get(key)
            undo.append({
                "key": key,
                "team": had_team,
                "record": None if rec is None else {
                    "owner": rec.owner, "holder": rec.holder, "holder_team": rec.holder_team,
                    "team_before": rec.team_before, "at_ms": rec.at_ms,
                },
            })
            team = (team_id is not None, team_id)
            if isinstance(item, Ticket):
                _set_ticket(db, item, to_user, team, actor, at_ms)
                moved.tickets.append(key)
            else:
                _set_chat(item, to_user, team, (text, actor, shown[actor]), at_ms)
                moved.chats.append(key[0])
                if team_id is not None:
                    # Its open ticket follows the chat's team, as everywhere else.
                    other = await ticket_svc.active_ticket(db, project_id, key[0])
                    if other is not None and other.id not in in_batch:
                        undo[-1]["ticket_team"] = [other.id, other.team_id]
                        _set_ticket(db, other, other.assignee, team, actor, at_ms)
            real_owner = rec.owner if rec is not None and key in looked_after else owner
            before = rec.team_before if rec is not None and key in looked_after else None
            if before is None and team_id is not None:
                before = had_team
            if rec is None:
                rec = HandedOver(project_id=project_id, subscriber_id=key[0], ticket_id=key[1])
                db.add(rec)
            rec.owner = real_owner
            rec.holder = to_user
            rec.holder_team = team_id
            rec.team_before = before
            rec.at_ms = at_ms
        bells: list[Notification] = []
        if mine:
            what = work_text(len(moved.chats), len(moved.tickets))
            to_tell = [to_user] if to_user else team_members
            for name in dict.fromkeys(n for n in to_tell if n != actor and n in allowed):
                title = f"{shown[actor]} handed {'you' if to_user else team_name} {what}"
                bells.append(_bell(
                    project_id, name, title, f"From {shown[owner]}", at_ms,
                    moved if to_user else None,
                ))
            db.add_all(bells)
        await db.commit()
        return moved, undo, bells

    moved, undo, bells = await _retrying(db, work)
    if not undo:
        return moved
    moved.undo_id = uuid.uuid4().hex
    await get_redis().set(
        _undo_key(project_id, moved.undo_id),
        json.dumps({
            "actor": actor, "owner": owner, "to_user": to_user, "to_team": team_id,
            "at_ms": at_ms, "items": undo, "bells": [b.id for b in bells],
        }),
        ex=UNDO_SECONDS,
    )
    await _tell_screens(db, project_id, moved, to_user)
    return moved


async def _known_teams(db: AsyncSession, project_id: int) -> set[int]:
    stmt = select(InboxTeam.id).where(InboxTeam.project_id == project_id)
    return set((await db.scalars(stmt)).all())


async def undo(
    db: AsyncSession, project_id: int, undo_id: str, *, actor: str, at_ms: int
) -> Moved | None:
    """Put back what a hand over moved. None: too late, already undone, or not theirs.

    Anything that changed hands or was finished in the meantime stays as it is.
    """
    redis = get_redis()
    raw = await redis.get(_undo_key(project_id, undo_id))
    if raw is None:
        return None
    saved = json.loads(raw)
    if saved["actor"] != actor or not await redis.delete(_undo_key(project_id, undo_id)):
        return None
    owner = str(saved["owner"])

    async def work() -> Moved:
        shown = await names(db, {owner, actor})
        lent_chats, lent_tickets = await _lent(db, project_id, lock=True)
        current: dict[Key, tuple[HandedOver, Lead | Ticket]] = {}
        for r, t in lent_tickets:
            current[(r.subscriber_id, r.ticket_id)] = (r, t)
        for r, ld in lent_chats:
            current[(r.subscriber_id, 0)] = (r, ld)
        teams = await _known_teams(db, project_id)
        moved = Moved()
        for entry in saved["items"]:
            key = (str(entry["key"][0]), int(entry["key"][1]))
            rec, item = current.get(key, (None, None))
            if rec is None or rec.at_ms != saved["at_ms"]:
                continue
            had = entry["team"] if entry["team"] in teams else None
            team = (saved["to_team"] is not None, had)
            if isinstance(item, Ticket):
                _set_ticket(db, item, owner, team, actor, at_ms)
                moved.tickets.append(key)
            elif item is not None:
                text = f"Hand over undone, back with {shown[owner]}"
                _set_chat(item, owner, team, (text, actor, shown[actor]), at_ms)
                moved.chats.append(key[0])
                if entry.get("ticket_team"):
                    tid, old_team = entry["ticket_team"]
                    other = await db.get(Ticket, tid)
                    if other is not None and other.team_id == saved["to_team"]:
                        back = old_team if old_team in teams else None
                        _set_ticket(db, other, other.assignee, (True, back), actor, at_ms)
            if entry["record"] is None:
                await db.delete(rec)
            else:
                for name, value in entry["record"].items():
                    setattr(rec, name, value)
        if moved.chats or moved.tickets:
            await db.execute(delete(Notification).where(Notification.id.in_(saved["bells"])))
            tell_after_commit(db, "bell.read")
        await db.commit()
        return moved

    moved = await _retrying(db, work)
    await _tell_screens(db, project_id, moved, owner)
    return moved


async def take_back(
    db: AsyncSession, project_id: int, *, owner: str, actor: str, at_ms: int
) -> Moved:
    """Give the owner back their own work that is still open and still with who got it."""

    async def work() -> Moved:
        shown = await names(db, {owner, actor})
        lent_chats, lent_tickets = await _lent(db, project_id, owner, lock=True)
        teams = await _known_teams(db, project_id)
        moved = Moved()
        lost: dict[str, list[int]] = {}
        batch = {t.id for _, t in lent_tickets}
        rows: list[tuple[HandedOver, Lead | Ticket]] = [*lent_tickets, *lent_chats]
        for rec, item in rows:
            if rec.holder == owner:
                continue  # already back with them
            before = rec.team_before if rec.team_before in teams else None
            team = (rec.holder_team is not None, before)
            if rec.holder:
                lost.setdefault(rec.holder, [0, 0])[1 if rec.ticket_id else 0] += 1
            if isinstance(item, Ticket):
                _set_ticket(db, item, owner, team, actor, at_ms)
                moved.tickets.append((rec.subscriber_id, rec.ticket_id))
            else:
                text = f"Taken back, now with {shown[owner]}"
                _set_chat(item, owner, team, (text, actor, shown[actor]), at_ms)
                moved.chats.append(rec.subscriber_id)
                if team[0]:
                    other = await ticket_svc.active_ticket(db, project_id, rec.subscriber_id)
                    if (
                        other is not None and other.id not in batch
                        and other.team_id == rec.holder_team
                    ):
                        _set_ticket(db, other, other.assignee, team, actor, at_ms)
            await db.delete(rec)
        allowed = set(await project_usernames(db, project_id))
        body = "" if actor == owner else f"Moved by {shown[actor]}"
        for holder, (n_chats, n_tickets) in lost.items():
            if holder != actor and holder in allowed:
                title = f"{shown[owner]} took back {work_text(n_chats, n_tickets)} from you"
                db.add(_bell(project_id, holder, title, body, at_ms))
        if actor != owner and (moved.chats or moved.tickets):
            title = f"You have {work_text(**moved.counts())} back"
            db.add(_bell(project_id, owner, title, body, at_ms, moved))
        await db.commit()
        return moved

    moved = await _retrying(db, work)
    await _tell_screens(db, project_id, moved, owner)
    return moved


async def leave_there(db: AsyncSession, project_id: int, owner: str) -> None:
    """The owner doesn't want it back: stop offering it."""
    await db.execute(
        delete(HandedOver).where(HandedOver.project_id == project_id, HandedOver.owner == owner)
    )
    await db.commit()
