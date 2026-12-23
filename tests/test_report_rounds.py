"""What the report numbers mean: solved by the bot, the team's reply time, time to close."""

import time
from typing import Any

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.knowledge import BotReplyLog
from app.models.lead import Lead
from app.models.message import Message
from app.models.project import Project
from app.services.chat_rounds import DAY_MS, Round, period_start_ms
from app.services.conversations import CLOSED, OPEN, apply_status

MIN = 60_000


def _wait(*messages: tuple[str, int], handoffs: tuple[int, ...] = ()) -> int | None:
    return Round([(role, at, None) for role, at in messages], list(handoffs)).team_wait_ms


def test_team_wait_starts_when_the_team_is_needed() -> None:
    assert _wait(("lead", 0), ("agent", 5)) == 5
    # The bot helped on day one; the customer asked for a person at 100.
    talk = (("lead", 0), ("bot", 1), ("lead", 100), ("bot", 101), ("agent", 110))
    assert _wait(*talk, handoffs=(100,)) == 10
    # Never handed over: from the first message the bot left unanswered.
    assert _wait(("lead", 0), ("bot", 1), ("lead", 50), ("lead", 60), ("agent", 70)) == 20
    # The bot answered everything and a teammate joined in anyway.
    assert _wait(("lead", 0), ("bot", 1), ("lead", 50), ("bot", 51), ("agent", 70)) == 20
    # Handed over again after the team's first reply: that isn't what they waited for.
    assert _wait(("lead", 0), ("agent", 5), ("lead", 90), handoffs=(90,)) == 5
    assert _wait(("agent", 5), ("lead", 9)) is None  # the team wrote first
    assert _wait(("lead", 0), ("bot", 1)) is None


def test_period_is_whole_days_in_the_viewers_time() -> None:
    # 24 Dec 2026, 01:00 in India (19:30 UTC the day before).
    now = 1_798_054_200_000
    start = period_start_ms(now, 7, 330)
    assert start == now - 60 * MIN - 6 * DAY_MS
    assert period_start_ms(now, 1, 330) == now - 60 * MIN
    assert period_start_ms(now, 1, 0) == now - (19 * 60 + 30) * MIN


def test_handover_and_reopening_are_remembered() -> None:
    before = int(time.time() * 1000)
    lead = Lead(needs_human=False, conversation_status=OPEN)
    assert lead.handed_at_ms is None
    lead.needs_human = True
    first = lead.handed_at_ms
    assert first is not None and first >= before
    lead.handed_at_ms = 1
    lead.needs_human = True  # still waiting: the clock doesn't start again
    assert lead.handed_at_ms == 1
    lead.needs_human = False
    assert lead.handed_at_ms == 1
    lead.needs_human = True
    assert lead.handed_at_ms >= first

    apply_status(lead, CLOSED, 500)
    assert (lead.closed_at, lead.last_closed_at_ms) == (500, None)
    apply_status(lead, OPEN, 900)
    assert (lead.closed_at, lead.last_closed_at_ms) == (None, 500)
    apply_status(lead, OPEN, 950)
    assert lead.last_closed_at_ms == 500


async def test_report_numbers(api_client: AsyncClient, db_session: AsyncSession) -> None:
    project = Project(name="Rounds")
    db_session.add(project)
    await db_session.commit()
    api_client.headers["X-Project-Id"] = str(project.id)
    s = get_settings()
    await api_client.post(
        "/api/auth/login", json={"username": s.ADMIN_USERNAME, "password": s.ADMIN_PASSWORD}
    )
    now = int(time.time() * 1000)

    async def chat(
        sid: str, talk: list[tuple[str, int]], channel: str = "web", **lead: Any
    ) -> None:
        db_session.add(Lead(project_id=project.id, subscriber_id=sid, channel=channel, **lead))
        await db_session.flush()
        for role, at in talk:
            db_session.add(Message(
                project_id=project.id, subscriber_id=sid, role=role, text="x", created_at_ms=at,
                author="admin" if role == "agent" else None,
            ))

    closed = {"conversation_status": "closed", "closed_at": now}
    # Closed, only the bot answered: the one it solved.
    await chat("web:solved", [("lead", now - 9 * MIN), ("bot", now - 8 * MIN)], **closed)
    # Only the bot wrote, but nobody closed it, or it had passed the chat to the team.
    await chat("web:open", [("lead", now - 9 * MIN), ("bot", now - 8 * MIN)])
    await chat("web:asked", [("lead", now - 9 * MIN), ("bot", now - 8 * MIN)],
               needs_human=True, conversation_status="open")
    await chat("web:passed", [("lead", now - 9 * MIN), ("bot", now - 8 * MIN)], **closed)
    db_session.add(BotReplyLog(
        project_id=project.id, kind="handoff", source="handoff", channel="web",
        subscriber_id="web:passed", created_at_ms=now - 8 * MIN,
    ))
    # Started 20 days ago, handed over and answered today, closed now.
    await chat(
        "wa:long",
        [("lead", now - 20 * DAY_MS), ("bot", now - 20 * DAY_MS + MIN), ("lead", now - 7 * MIN),
         ("bot", now - 6 * MIN), ("agent", now - 3 * MIN)],
        channel="whatsapp", handed_at_ms=now - 6 * MIN, **closed,
    )
    # Closed last month by the team, came back today and the bot solved it.
    await chat(
        "wa:back",
        [("lead", now - 40 * DAY_MS), ("agent", now - 40 * DAY_MS + MIN), ("lead", now - 5 * MIN),
         ("bot", now - 4 * MIN)],
        channel="whatsapp", last_closed_at_ms=now - 39 * DAY_MS,
        handed_at_ms=now - 40 * DAY_MS, **closed,
    )
    await chat("web:blocked", [("lead", now - MIN)], status="blocked")
    await db_session.commit()

    data = (await api_client.get("/api/reports?days=90")).json()
    one_week = (await api_client.get("/api/reports?days=7")).json()
    summary = one_week["summary"]
    assert (summary["bot_solved"], summary["closed_answered"]) == (2, 4)
    assert summary["bot_solved_pct"] == 50.0
    assert summary["median_human_reply_ms"] == 3 * MIN  # from the handover, not 20 days
    # 9 and 9 minutes, 20 days, and 5 minutes for the one that came back.
    assert summary["median_close_ms"] == 9 * MIN
    assert summary["open_conversations"] == 2  # not the blocked one
    assert one_week["channels"] == {"web": 5, "whatsapp": 2}
    assert len(one_week["daily_volume"]) == 7 and len(data["daily_volume"]) == 90
    # Every message counted is in one of the days shown.
    counted = summary["inbound_messages"] + summary["bot_replies"] + summary["human_replies"]
    assert counted == sum(d["inbound"] + d["bot"] + d["human"] for d in one_week["daily_volume"])
    by_name = {t["name"]: t for t in one_week["team"]}
    assert by_name[next(iter(by_name))]["median_reply_ms"] == 3 * MIN
