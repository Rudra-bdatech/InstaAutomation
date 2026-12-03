"""Tickets in Instagram DMs: chips for Yes/No, the ticket questions, rating and reopen."""

import time
from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import AsyncMock, patch

import fakeredis.aioredis
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import BotReplyLog
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.models.ticket import Ticket
from app.services import tickets as svc
from app.services.bot import ig_buttons, ticket_flow
from app.services.bot.engine import BotReply
from app.workers import tasks

ACCOUNT = "acct1"
FAN = "fan1"


class Sent:
    """Every DM the bot sends: its text and the chip payloads under it."""

    def __init__(self) -> None:
        self.items: list[tuple[str, list[str]]] = []

    @property
    def last(self) -> tuple[str, list[str]]:
        return self.items[-1]


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch, db_session: AsyncSession) -> Sent:
    out = Sent()

    async def fake_send_dm(token: str, ig_user_id: str, recipient_id: str, text: str, **kw: Any):
        chips = [qr.payload for qr in kw.get("quick_replies") or []]
        out.items.append((text, chips))
        return f"mid-out-{len(out.items)}"

    async def no_profile(token: str, user_id: str) -> None:
        return None

    @asynccontextmanager
    async def session():  # type: ignore[no-untyped-def]
        yield db_session

    monkeypatch.setattr("app.services.bot.respond.send_dm", fake_send_dm)
    monkeypatch.setattr(tasks, "fetch_profile", no_profile)
    monkeypatch.setattr(tasks, "AsyncSessionLocal", session)
    return out


@pytest.fixture
async def shop(db_session: AsyncSession) -> Project:
    project = Project(name="Shop", ig_token="tok", ig_user_id=ACCOUNT, ai_enabled=True)
    db_session.add(project)
    await db_session.commit()
    return project


_mid = 0


async def dm(text: str, payload: str | None = None) -> None:
    """The fan sends a DM (or taps a chip, which sends its title with a payload)."""
    global _mid
    _mid += 1
    message: dict[str, Any] = {"mid": f"in-{_mid}", "text": text}
    if payload:
        message["quick_reply"] = {"payload": payload}
    entry = {
        "id": ACCOUNT,
        "messaging": [
            {
                "sender": {"id": FAN},
                "recipient": {"id": ACCOUNT},
                "timestamp": int(time.time() * 1000),
                "message": message,
            }
        ],
    }
    await tasks.process_webhook_payload(
        {}, {"object": "instagram", "entry": [entry]}, int(time.time() * 1000)
    )


def tap(chip: tuple[str, str]) -> tuple[str, str]:
    return chip


async def test_not_solved_raises_a_ticket_by_asking_in_the_dm(
    db_session: AsyncSession, shop: Project, sent: Sent, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    reply = BotReply("answer", "Delivery takes 3 to 5 days.", 0.9, "qa")
    with patch("app.services.bot.respond.answer", new=AsyncMock(return_value=reply)):
        await dm("my parcel is late")
    assert sent.last == ("Delivery takes 3 to 5 days.", ["TKT:solved", "TKT:not_solved"])

    # Team is away (nobody online): offer a ticket.
    await dm("No, I need help", "TKT:not_solved")
    assert sent.last == (ticket_flow.AWAY_REPLY, ["TKT:raise", "TKT:no_ticket"])
    log = await db_session.scalar(select(BotReplyLog))
    assert log is not None and log.feedback == "not_solved"

    await dm("Yes, raise a ticket", "TKT:raise")
    assert sent.last == (ticket_flow.ASK["email"][0], ["TKT:cancel"])

    await dm("hmm not sure")  # not an email: ask again, the keyword flows and bot stay out
    assert sent.last == (ticket_flow.RETRY["email"][0], ["TKT:cancel"])

    await dm("my email is Fan@Example.com.")
    assert sent.last[0] == ticket_flow.ASK["phone"][0]

    await dm("+91 98765-43210")
    assert sent.last == (ticket_flow.ASK["video"][0], ["TKT:skip", "TKT:cancel"])

    await dm("Skip", "TKT:skip")
    ticket = await db_session.scalar(select(Ticket))
    assert ticket is not None
    assert ticket.subject == "my parcel is late"  # the question, not the chip or the email
    assert (ticket.contact_email, ticket.contact_phone) == ("fan@example.com", "+919876543210")
    assert ticket.channel == "instagram" and ticket.video_url is None
    assert sent.last[0] == ticket_flow.raised_reply(ticket)

    lead = await db_session.scalar(select(Lead))
    assert lead is not None and ticket_flow.FORM_KEY not in (lead.metadata_json or {})
    assert lead.email == "fan@example.com" and svc.lead_phone(lead) == "+919876543210"

    # Taps are in the chat once each (no duplicate "No, I still need help" lines).
    said = [m.text for m in await db_session.scalars(select(Message).where(Message.role == "lead"))]
    assert said.count("No, I need help") == 1 and "No, I still need help" not in said


async def test_known_contact_only_asks_for_the_video_and_can_cancel(
    db_session: AsyncSession, shop: Project, sent: Sent, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    db_session.add(
        Lead(
            project_id=shop.id,
            subscriber_id=FAN,
            channel="instagram",
            email="k@x.co",
            metadata_json={"phone": "+919999999999"},
        )
    )
    await db_session.commit()

    await dm("Yes, raise a ticket", "TKT:raise")
    assert sent.last[0] == ticket_flow.ASK["video"][0]
    await dm("ftp://nope")
    assert sent.last[0] == ticket_flow.RETRY["video"][0]
    await dm("Cancel", "TKT:cancel")
    assert sent.last == (ticket_flow.CANCELLED_REPLY, [])
    assert await db_session.scalar(select(Ticket)) is None

    await dm("Yes, raise a ticket", "TKT:raise")
    await dm("here https://loom.com/share/abc")
    ticket = await db_session.scalar(select(Ticket))
    assert ticket is not None and ticket.video_url == "https://loom.com/share/abc"


async def test_resolved_dm_has_star_chips_and_reopen(
    db_session: AsyncSession, shop: Project, sent: Sent, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    now = int(time.time() * 1000)
    lead = Lead(project_id=shop.id, subscriber_id=FAN, channel="instagram", last_inbound_at=now)
    db_session.add(lead)
    await db_session.commit()
    ticket = await svc.create_ticket(
        db_session, shop, lead, subject="refund", source="agent", actor="agent:a", at_ms=now
    )
    number = svc.display_id(ticket)
    await svc.set_status(db_session, ticket, svc.RESOLVED, "agent:a", now)
    await ticket_flow.notify_status(db_session, shop, ticket, svc.OPEN, now)
    text, chips = sent.last
    assert text == ticket_flow.resolved_reply(ticket)
    assert chips[0] == f"TKT:rate:{number}:5" and chips[-1] == f"TKT:reopen:{number}"

    # Tapping a star rates it and does NOT reopen the ticket (a normal reply would).
    await dm("4 ⭐", f"TKT:rate:{number}:4")
    await db_session.refresh(ticket)
    assert (ticket.status, ticket.rating) == ("resolved", 4)
    assert sent.last[0] == "Thanks for your feedback! 🙏"

    await dm("Reopen ticket", f"TKT:reopen:{number}")
    await db_session.refresh(ticket)
    assert (ticket.status, ticket.reopened_count) == ("open", 1)
    assert sent.last[0] == ticket_flow.reopened_reply(ticket)


def test_chips_fit_instagram_limits() -> None:
    kinds = ["solved", "raise_ticket", "skip", "cancel"]
    chips = [c for k in kinds for c in ig_buttons.chips_for([{"type": "actions", "kind": k}])]
    chips += ig_buttons.chips_for([{"type": "actions", "kind": "rate", "ticket": "TKT-10001"}])
    assert all(len(c.title) <= 20 for c in chips)
    assert ig_buttons.chips_for([{"type": "source", "label": "faq.pdf"}]) == []
    assert ig_buttons.parse("TKT:rate:TKT-10001:5") == ["rate", "TKT-10001", "5"]
    assert ig_buttons.parse("FLOW:1:a:b") is None
