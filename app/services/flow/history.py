"""Run history: who each automation ran for, which steps it took, and where it stopped."""

import time
from typing import Any

from sqlalchemy import case, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.flow import Flow, FlowLog, FlowStart
from app.models.lead import Lead

KEEP_DAYS = 30
RUNS_PER_PAGE = 30
MAX_STEPS_PER_RUN = 100
DAY_MS = 24 * 60 * 60 * 1000


class Trail:
    """Writes down one run's steps. Saved with the caller's next commit.

    Status: ok | wait (for the person or a timer) | stop (on purpose) | error."""

    def __init__(self, db: AsyncSession, flow_id: int, subscriber_id: str, started_at_ms: int):
        self.db, self.flow_id = db, flow_id
        self.subscriber_id, self.started_at_ms = subscriber_id, started_at_ms

    @classmethod
    async def open(cls, db: AsyncSession, flow: Flow, lead: Lead) -> "Trail":
        started = await db.scalar(
            select(FlowStart.created_at_ms).where(
                FlowStart.flow_id == flow.id, FlowStart.subscriber_id == lead.subscriber_id
            )
        )
        return cls(db, flow.id, lead.subscriber_id, started or int(time.time() * 1000))

    def add(self, node: dict[str, Any] | None, text: str, status: str = "ok") -> None:
        node = node or {}
        self.db.add(
            FlowLog(
                flow_id=self.flow_id,
                subscriber_id=self.subscriber_id,
                started_at_ms=self.started_at_ms,
                node_id=str(node.get("id") or "")[:128],
                kind=str(node.get("type") or "end")[:32],
                status=status,
                text=text[:300],
                created_at_ms=int(time.time() * 1000),
            )
        )


def node_of(flow: Flow, node_id: str) -> dict[str, Any]:
    nodes = (flow.published_graph or {}).get("nodes", [])
    return next((n for n in nodes if str(n.get("id")) == node_id), None) or {"id": node_id}


def _state(steps: list[FlowLog], now_ms: int) -> str:
    """finished | waiting | no_reply | stopped | failed"""
    if any(s.status == "error" for s in steps):
        return "failed"
    last = steps[-1]
    if last.status == "stop":
        return "stopped"
    if last.status == "wait":
        # A choice stays open for 24 hours and a question for 7 days at most.
        open_ms = {"message": DAY_MS, "answer": DAY_MS, "ask": 7 * DAY_MS}.get(last.kind)
        return "no_reply" if open_ms and now_ms - last.created_at_ms > open_ms else "waiting"
    return "finished"


async def runs(
    db: AsyncSession, flow: Flow, *, before: int | None = None, problems: bool = False
) -> dict[str, Any]:
    """The latest runs, newest activity first. `before`: the `next` of the previous page."""
    from app.services.notifications import contact_name

    latest = func.max(FlowLog.id)
    query = (
        select(FlowLog.subscriber_id, FlowLog.started_at_ms, latest)
        .where(FlowLog.flow_id == flow.id)
        .group_by(FlowLog.subscriber_id, FlowLog.started_at_ms)
        .order_by(latest.desc())
        .limit(RUNS_PER_PAGE + 1)
    )
    if before is not None:
        query = query.having(latest < before)
    if problems:
        bad = func.sum(case((FlowLog.status.in_(("error", "stop")), 1), else_=0))
        query = query.having(bad > 0)
    found = (await db.execute(query)).all()
    page = found[:RUNS_PER_PAGE]
    people = {row[0] for row in page}
    leads = {
        lead.subscriber_id: lead
        for lead in (
            await db.scalars(
                select(Lead).where(
                    Lead.project_id == flow.project_id, Lead.subscriber_id.in_(people)
                )
            )
        ).all()
    }
    now_ms = int(time.time() * 1000)
    out: list[dict[str, Any]] = []
    for subscriber_id, started_at_ms, _ in page:
        logs = list(
            (
                await db.scalars(
                    select(FlowLog)
                    .where(
                        FlowLog.flow_id == flow.id,
                        FlowLog.subscriber_id == subscriber_id,
                        FlowLog.started_at_ms == started_at_ms,
                    )
                    .order_by(FlowLog.id.desc())
                    .limit(MAX_STEPS_PER_RUN)
                )
            ).all()
        )[::-1]
        lead = leads.get(subscriber_id)
        out.append(
            {
                "subscriber_id": subscriber_id,
                "name": contact_name(lead),
                "channel": lead.channel if lead else "",
                "started_at_ms": started_at_ms,
                "state": _state(logs, now_ms),
                "steps": [
                    {
                        "id": s.id,
                        "node_id": s.node_id,
                        "kind": s.kind,
                        "status": s.status,
                        "text": s.text,
                        "at_ms": s.created_at_ms,
                    }
                    for s in logs
                ],
            }
        )
    return {"runs": out, "next": page[-1][2] if len(found) > RUNS_PER_PAGE else None}


async def prune(db: AsyncSession) -> None:
    """Keep the last 30 days, so the table stays small."""
    cutoff = int(time.time() * 1000) - KEEP_DAYS * DAY_MS
    await db.execute(delete(FlowLog).where(FlowLog.created_at_ms < cutoff))
    await db.commit()
