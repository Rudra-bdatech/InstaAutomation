"""One round of a chat: from when the customer wrote (again) until it is closed.

Reports measure rounds, not whole contacts: someone who wrote last month and again today
should not look like one chat that took a month.
"""

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import select, union
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import BotReplyLog
from app.models.lead import Lead
from app.models.message import Message

DAY_MS = 86_400_000


def period_start_ms(now_ms: int, days: int, tz_offset_min: int) -> int:
    """Midnight at the start of the first of the last `days` days, today included.

    Whole days in the viewer's own time, so every day in a report is a complete one.
    """
    offset = timedelta(minutes=tz_offset_min)
    today = (datetime.fromtimestamp(now_ms / 1000, UTC) + offset).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return int((today - timedelta(days=days - 1) - offset).timestamp() * 1000)


@dataclass
class Round:
    """The current (or last) round of one chat, oldest message first."""

    messages: list[tuple[str, int, str | None]] = field(default_factory=list)  # role, at, author
    handoffs: list[int] = field(default_factory=list)

    @property
    def asked_at(self) -> int | None:
        """When the customer first wrote."""
        return next((at for role, at, _ in self.messages if role == "lead"), None)

    @property
    def first_team_reply(self) -> tuple[int, str | None] | None:
        return next(((at, by) for role, at, by in self.messages if role == "agent"), None)

    @property
    def has_bot(self) -> bool:
        return any(role == "bot" for role, _, _ in self.messages)

    @property
    def solved_by_bot(self) -> bool:
        """Only the bot answered, and it never passed the chat to the team."""
        return self.has_bot and self.first_team_reply is None and not self.handoffs

    @property
    def team_wait_ms(self) -> int | None:
        """How long the customer waited for the team's first reply.

        The clock starts when the chat was handed over. Without a handover it starts at the
        first message the bot left unanswered, or else at the customer's latest message.
        """
        first = self.first_team_reply
        if first is None:
            return None
        handed = [at for at in self.handoffs if at <= first[0]]
        if handed:
            return first[0] - min(handed)
        waiting: int | None = None
        latest: int | None = None
        for role, at, _ in self.messages:
            if at > first[0] or role == "agent":
                break
            if role == "lead":
                latest = at
                waiting = at if waiting is None else waiting
            else:
                waiting = None
        start = waiting if waiting is not None else latest
        return None if start is None else first[0] - start


async def load_rounds(
    db: AsyncSession, project_id: int, leads: dict[str, Lead], since_ms: int
) -> dict[str, Round]:
    """The round of every chat that had a message, or was closed, since `since_ms`.

    Rounds are read from their beginning, also when that was before `since_ms`.
    """
    wanted = union(
        select(Message.subscriber_id).where(
            Message.project_id == project_id, Message.created_at_ms >= since_ms
        ),
        select(Lead.subscriber_id).where(Lead.project_id == project_id, Lead.closed_at >= since_ms),
    )
    ids = select(wanted.subquery().c.subscriber_id)
    rounds: dict[str, Round] = {}

    def round_of(sid: str | None, at: int) -> Round | None:
        lead = leads.get(sid or "")
        if lead is None or at <= (lead.last_closed_at_ms or 0):
            return None  # not in this report, or from before the chat was last closed
        return rounds.setdefault(lead.subscriber_id, Round())

    for sid, role, at, author in (
        await db.execute(
            select(Message.subscriber_id, Message.role, Message.created_at_ms, Message.author)
            .where(Message.project_id == project_id, Message.subscriber_id.in_(ids))
            .order_by(Message.created_at_ms, Message.id)
        )
    ).all():
        if (rnd := round_of(sid, at)) is not None:
            rnd.messages.append((role, at, author))

    for handed_sid, at in (
        await db.execute(
            select(BotReplyLog.subscriber_id, BotReplyLog.created_at_ms).where(
                BotReplyLog.project_id == project_id,
                BotReplyLog.kind == "handoff",
                BotReplyLog.subscriber_id.in_(ids),
            )
        )
    ).all():
        if (rnd := round_of(handed_sid, at)) is not None:
            rnd.handoffs.append(at)
    for sid, rnd in rounds.items():
        handed = leads[sid].handed_at_ms
        if handed and handed > (leads[sid].last_closed_at_ms or 0):
            rnd.handoffs.append(handed)
    return rounds
