"""Dashboard analytics and contacts directory routes, scoped to the selected project."""

import time
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from statistics import median
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import and_, delete, desc, false, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_project
from app.api.routes.inbox_teams import project_teams
from app.core.config import get_settings
from app.core.database import get_db
from app.core.live import tell_after_commit
from app.models.comment import CommentEvent
from app.models.flow import Flow, FlowSend
from app.models.lead import Lead, LeadTag
from app.models.link import LinkClick, TrackedLink
from app.models.message import Message
from app.models.notification import Notification
from app.models.project import Project
from app.models.setting import AppSetting, ErrorLog
from app.models.team import ProjectMember, TeamUser
from app.models.ticket import Ticket
from app.services import custom_fields as cf
from app.services.audit import audited
from app.services.chat_rounds import load_rounds, period_start_ms
from app.services.conversations import delete_conversation, schedule_media_cleanup
from app.services.tickets import ACTIVE, lead_phone

router = APIRouter(prefix="/api", tags=["analytics"])

MAX_LISTED = 5000  # contacts sent to the Contacts page, newest first


@router.get("/analytics/summary")
async def analytics_summary(
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Return key console KPIs for the selected project."""
    pid = project.id

    async def count(stmt: Any) -> int:
        return int(await db.scalar(stmt) or 0)

    total_leads = await count(
        select(func.count()).select_from(Lead).where(Lead.project_id == pid, Lead.is_test.is_(False))
    )
    total_messages = await count(
        select(func.count())
        .select_from(Message)
        .join(
            Lead,
            (Lead.project_id == Message.project_id) & (Lead.subscriber_id == Message.subscriber_id),
        )
        .where(Message.project_id == pid, Lead.is_test.is_(False))
    )
    total_flows = await count(select(func.count()).select_from(Flow).where(Flow.project_id == pid))
    total_sends = await count(
        select(func.count())
        .select_from(FlowSend)
        .join(Flow, Flow.id == FlowSend.flow_id)
        .where(Flow.project_id == pid)
    )
    total_clicks = await count(
        select(func.count())
        .select_from(LinkClick)
        .join(TrackedLink, TrackedLink.code == LinkClick.code)
        .where(TrackedLink.project_id == pid)
    )
    total_comments = await count(
        select(func.count()).select_from(CommentEvent).where(CommentEvent.project_id == pid)
    )

    ctr = round((total_clicks / total_sends) * 100, 1) if total_sends > 0 else 0.0

    recent_errors = list(
        (
            await db.scalars(
                select(ErrorLog)
                .where(or_(ErrorLog.project_id == pid, ErrorLog.project_id.is_(None)))
                .order_by(desc(ErrorLog.id))
                .limit(10)
            )
        ).all()
    )

    return {
        "leads": total_leads,
        "messages": total_messages,
        "flows": total_flows,
        "flow_sends": total_sends,
        "link_clicks": total_clicks,
        "comments_processed": total_comments,
        "ctr_percent": ctr,
        "recent_errors": [
            {"id": e.id, "kind": e.kind, "ref": e.ref, "detail": e.detail}
            for e in recent_errors
        ],
    }


@router.get("/contacts")
async def list_contacts(
    q: str = "",
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> list[dict[str, Any]]:
    """Searchable contact list for the selected project, latest message first."""
    stmt = select(Lead).where(Lead.project_id == project.id)
    search = q.strip().lstrip("@")
    if search:
        pattern = f"%{search}%"
        stmt = stmt.where(
            or_(
                Lead.username.ilike(pattern),
                Lead.first_name.ilike(pattern),
                Lead.email.ilike(pattern),
            )
        )
    leads = list((await db.scalars(stmt.order_by(desc(Lead.created_at)).limit(MAX_LISTED))).all())
    subs = [lead.subscriber_id for lead in leads]
    # A long list is quicker without naming everyone in it: the whole project is read instead.
    named = 0 < len(subs) <= 500

    last_ids = select(func.max(Message.id)).where(Message.project_id == project.id)
    tag_rows = select(LeadTag.subscriber_id, LeadTag.tag).where(LeadTag.project_id == project.id)
    open_tickets = select(Ticket.subscriber_id, func.count()).where(
        Ticket.project_id == project.id, Ticket.status.in_(ACTIVE)
    )
    if named:
        last_ids = last_ids.where(Message.subscriber_id.in_(subs))
        tag_rows = tag_rows.where(LeadTag.subscriber_id.in_(subs))
        open_tickets = open_tickets.where(Ticket.subscriber_id.in_(subs))

    last_at: dict[str, int] = {}
    tickets: dict[str, int] = {}
    tags: dict[str, list[str]] = {}
    if subs:
        found = await db.execute(
            select(Message.subscriber_id, Message.created_at_ms).where(
                Message.id.in_(last_ids.group_by(Message.subscriber_id))
            )
        )
        last_at = {sid: at for sid, at in found.all()}
        counted = await db.execute(open_tickets.group_by(Ticket.subscriber_id))
        tickets = {sid: n for sid, n in counted.all()}
        for sid, tag in (await db.execute(tag_rows.order_by(LeadTag.created_at))).all():
            tags.setdefault(sid, []).append(tag)

    leads.sort(
        key=lambda ld: last_at.get(ld.subscriber_id) or int(ld.created_at.timestamp() * 1000),
        reverse=True,
    )
    return [
        {
            "subscriber_id": lead.subscriber_id,
            "username": lead.username,
            "first_name": lead.first_name,
            "email": lead.email,
            "phone": lead_phone(lead),
            "channel": lead.channel,
            "profile_pic_url": lead.profile_pic_url,
            "status": lead.status,
            "stage": lead.stage,
            "created_at": lead.created_at.isoformat(),
            "last_message_at": last_at.get(lead.subscriber_id),
            "tags": tags.get(lead.subscriber_id, []),
            "active_tickets": tickets.get(lead.subscriber_id, 0),
        }
        for lead in leads
    ]


class DeleteContactsRequest(BaseModel):
    subscriber_ids: list[str] = Field(min_length=1, max_length=50)


@router.post(
    "/contacts/delete",
    dependencies=[Depends(audited("Deleted contacts"))],
)
async def delete_contacts(
    body: DeleteContactsRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, int]:
    """Permanently delete contacts with their chats, tickets and files. Admins only (as is the
    whole Contacts page): it can't be undone. The page sends large selections in batches."""
    project_id = project.id
    found = (
        await db.scalars(
            select(Lead.subscriber_id).where(
                Lead.project_id == project_id, Lead.subscriber_id.in_(body.subscriber_ids)
            )
        )
    ).all()
    for subscriber_id in found:
        await db.execute(
            delete(Notification).where(
                Notification.project_id == project_id,
                Notification.subscriber_id == subscriber_id,
            )
        )
        tell_after_commit(db, "bell.read")
        media = await delete_conversation(db, project_id, subscriber_id)
        await schedule_media_cleanup(getattr(request.app.state, "arq", None), media)
    return {"deleted": len(found)}


class TagContactsRequest(BaseModel):
    subscriber_ids: list[str] = Field(min_length=1, max_length=500)
    tag: str = Field(min_length=1, max_length=128)
    remove: bool = False


@router.post("/contacts/tags")
async def tag_contacts(
    body: TagContactsRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, list[str]]:
    """Give several contacts a tag, or take it away. Returns who really changed, so that Undo
    leaves everyone else as they were."""
    tag = body.tag.strip()
    if not tag:
        raise HTTPException(status_code=400, detail="Type a tag first.")
    found = select(Lead.subscriber_id).where(
        Lead.project_id == project.id, Lead.subscriber_id.in_(body.subscriber_ids)
    )
    tagged = (
        LeadTag.project_id == project.id,
        LeadTag.tag == tag,
        LeadTag.subscriber_id.in_(body.subscriber_ids),
    )
    have = set((await db.scalars(select(LeadTag.subscriber_id).where(*tagged))).all())
    if body.remove:
        changed = sorted(have)
        await db.execute(delete(LeadTag).where(*tagged))
    else:
        changed = [sid for sid in (await db.scalars(found)).all() if sid not in have]
        if changed:
            rows = [{"project_id": project.id, "subscriber_id": sid, "tag": tag} for sid in changed]
            await db.execute(pg_insert(LeadTag).values(rows).on_conflict_do_nothing())
    await db.commit()
    return {"changed": changed}


@router.get("/reports")
async def get_reports(
    days: int = Query(default=7, ge=1, le=90),
    tz_offset_min: int = Query(default=0, ge=-720, le=840),
    team: str | None = Query(default=None, pattern=r"^(none|\d{1,9})$"),
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(get_project),
) -> dict[str, Any]:
    """Comprehensive Intercom-style Reports metrics for the selected project and date range.

    `team` narrows everything to one team's chats ("none": chats with no team). A chat
    counts for the team it is given to now.
    """
    pid = project.id
    now_ms = int(time.time() * 1000)
    since_ms = period_start_ms(now_ms, days, tz_offset_min)
    offset_td = timedelta(minutes=tz_offset_min)

    teams = await project_teams(db, pid)
    team_names = {t.id: t.name for t in teams}

    def team_of(ld: Any) -> int | None:
        tid = (ld.metadata_json or {}).get("team_id")
        return tid if tid in team_names else None

    # Only the columns the report reads: with tens of thousands of chats, whole rows take seconds.
    leads: list[Any] = list(
        (
            await db.execute(
                select(
                    Lead.subscriber_id,
                    Lead.username,
                    Lead.first_name,
                    Lead.channel,
                    Lead.status,
                    Lead.conversation_status,
                    Lead.closed_at,
                    Lead.last_closed_at_ms,
                    Lead.handed_at_ms,
                    Lead.metadata_json,
                ).where(Lead.project_id == pid, Lead.is_test.is_(False))
            )
        ).all()
    )
    in_report = [Lead.project_id == pid, Lead.is_test.is_(False)]
    if team is not None:
        wanted = None if team == "none" else int(team)
        leads = [ld for ld in leads if team_of(ld) == wanted]
        given_to = Lead.metadata_json["team_id"].as_integer()
        if wanted is None:
            in_report.append(or_(given_to.is_(None), given_to.not_in(list(team_names))))
        else:
            in_report.append(given_to == wanted if wanted in team_names else false())
    lead_by_sub = {ld.subscriber_id: ld for ld in leads}

    # The database counts the messages; reading them all here would hold up the whole app.
    def counted(*columns: Any) -> Any:
        return (
            select(*columns)
            .select_from(Message)
            .join(
                Lead,
                and_(
                    Lead.project_id == Message.project_id,
                    Lead.subscriber_id == Message.subscriber_id,
                ),
            )
            .where(Message.project_id == pid, Message.created_at_ms >= since_ms, *in_report)
        )

    local_ms = Message.created_at_ms + tz_offset_min * 60_000
    hour_nr = (local_ms // 3_600_000).label("hour_nr")
    day_nr = (local_ms // 86_400_000).label("day_nr")
    by_hour = (
        await db.execute(
            counted(hour_nr, Message.role, func.count()).group_by(hour_nr, Message.role)
        )
    ).all()
    # Each chat once a day, then counted: much faster than count(distinct).
    seen = counted(day_nr, Message.subscriber_id).distinct().subquery()
    chats_by_day = (
        await db.execute(select(seen.c.day_nr, func.count()).group_by(seen.c.day_nr))
    ).all()

    # Pre-build daily buckets in the caller's local timezone.
    end_day = (datetime.fromtimestamp(now_ms / 1000, UTC) + offset_td).date()
    start_day = (datetime.fromtimestamp(since_ms / 1000, UTC) + offset_td).date()
    daily_map: dict[str, dict[str, Any]] = {}
    cur_day = start_day
    while cur_day <= end_day:
        key = cur_day.isoformat()
        daily_map[key] = {
            "date": key,
            "label": cur_day.strftime("%b %d").replace(" 0", " "),
            "inbound": 0,
            "bot": 0,
            "human": 0,
            "conversations": 0,
        }
        cur_day += timedelta(days=1)

    hourly_counts = [0] * 24
    inbound_count = 0
    bot_count = 0
    human_count = 0

    def day_key(nr: int) -> str:
        return (date(1970, 1, 1) + timedelta(days=int(nr))).isoformat()

    for nr, role, count in by_hour:
        day = daily_map.get(day_key(nr // 24))
        if role == "lead":
            inbound_count += count
            hourly_counts[nr % 24] += count
        elif role == "bot":
            bot_count += count
        elif role == "agent":
            human_count += count
        kind = {"lead": "inbound", "bot": "bot", "agent": "human"}.get(role)
        if day is not None and kind:
            day[kind] += count
    for nr, count in chats_by_day:
        if (day := daily_map.get(day_key(nr))) is not None:
            day["conversations"] = count

    # Per chat: who wrote in the period, how often, and when first and last.
    per_sub: dict[str, list[Any]] = {}
    for row in (
        await db.execute(
            counted(
                Message.subscriber_id,
                Message.role,
                Message.author,
                func.count().label("messages"),
                func.min(Message.created_at_ms).label("first_ms"),
                func.max(Message.created_at_ms).label("last_ms"),
            ).group_by(Message.subscriber_id, Message.role, Message.author)
        )
    ).all():
        if row.subscriber_id in lead_by_sub:
            per_sub.setdefault(row.subscriber_id, []).append(row)

    first_reply_diffs: list[int] = []
    human_reply_diffs: list[int] = []
    close_diffs: list[int] = []
    bot_solved = 0
    closed_answered = 0  # closed chats that got any reply: what bot_solved is a share of

    # Per-teammate aggregation
    agent_replies: dict[str, int] = {}
    agent_subs: dict[str, set[str]] = {}
    agent_diffs: dict[str, list[int]] = {}
    agent_closed: dict[str, int] = {}

    sub_human_diff: dict[str, int] = {}
    sub_close_diff: dict[str, int] = {}

    admin_uname = get_settings().ADMIN_USERNAME
    for sub_id, wrote in per_sub.items():
        first_lead = min((w.first_ms for w in wrote if w.role == "lead"), default=None)
        first_any_reply = min(
            (w.first_ms for w in wrote if w.role in ("bot", "agent")), default=None
        )
        if first_lead is not None and first_any_reply is not None and first_any_reply >= first_lead:
            first_reply_diffs.append(first_any_reply - first_lead)

        for w in wrote:
            if w.role == "agent":
                author_key = w.author or admin_uname
                agent_replies[author_key] = agent_replies.get(author_key, 0) + w.messages
                agent_subs.setdefault(author_key, set()).add(sub_id)

    for sub_id, rnd in (await load_rounds(db, pid, lead_by_sub, since_ms)).items():
        ld = lead_by_sub[sub_id]
        first_team = rnd.first_team_reply
        wait = rnd.team_wait_ms
        if first_team is not None and wait is not None and first_team[0] >= since_ms:
            human_reply_diffs.append(wait)
            sub_human_diff[sub_id] = wait
            agent_diffs.setdefault(first_team[1] or admin_uname, []).append(wait)
        if ld.conversation_status == "closed" and ld.closed_at and ld.closed_at >= since_ms:
            asked_at = rnd.asked_at
            if asked_at is not None and ld.closed_at >= asked_at:
                close_diffs.append(ld.closed_at - asked_at)
                sub_close_diff[sub_id] = ld.closed_at - asked_at
            if rnd.has_bot or first_team is not None:
                closed_answered += 1
                bot_solved += rnd.solved_by_bot

    def is_open(ld: Any) -> bool:  # as the Inbox counts them
        return ld.conversation_status == "open" and ld.status != "blocked"

    open_count = sum(1 for ld in leads if is_open(ld))
    closed_in_range = 0
    for ld in leads:
        if ld.conversation_status == "closed" and ld.closed_at and ld.closed_at >= since_ms:
            closed_in_range += 1
            owner = (ld.metadata_json or {}).get("assigned_to")
            if not owner:
                signed = [
                    w for w in per_sub.get(ld.subscriber_id, []) if w.role == "agent" and w.author
                ]
                owner = max(signed, key=lambda w: w.last_ms).author if signed else None
            if owner:
                agent_closed[owner] = agent_closed.get(owner, 0) + 1

    # Resolve team member metadata (TeamUser + admin)
    team_rows = list(
        (
            await db.scalars(
                select(TeamUser)
                .join(ProjectMember, ProjectMember.user_id == TeamUser.id)
                .where(ProjectMember.project_id == pid)
                .order_by(TeamUser.id)
            )
        ).all()
    )
    team_by_uname = {t.username: t for t in team_rows}
    admin_uname = get_settings().ADMIN_USERNAME
    admin_setting = await db.scalar(
        select(AppSetting).where(AppSetting.key == f"user_avatar:{admin_uname}")
    )
    admin_avatar = admin_setting.value if admin_setting and admin_setting.value else None

    seen_unames = list(
        dict.fromkeys(
            [t.username for t in team_rows]
            + list(agent_replies.keys())
            + list(agent_closed.keys())
        )
    )
    team_out: list[dict[str, Any]] = []
    for uname in seen_unames:
        if uname == admin_uname:
            display = "Team (Admin)" if uname.lower() == "admin" else uname
            avatar = admin_avatar
        elif uname in team_by_uname:
            display = team_by_uname[uname].display_name
            avatar = team_by_uname[uname].avatar_url
        else:
            display = uname
            avatar = None
        diffs = agent_diffs.get(uname, [])
        team_out.append(
            {
                "username": uname,
                "name": display,
                "avatar_url": avatar,
                "replies": agent_replies.get(uname, 0),
                "conversations": len(agent_subs.get(uname, set())),
                "closed": agent_closed.get(uname, 0),
                "median_reply_ms": int(median(diffs)) if diffs else None,
            }
        )
    team_out.sort(key=lambda r: (-r["replies"], -r["closed"], r["name"]))

    # Combined CSAT: ticket ratings + closed-chat ratings
    dist = {"1": 0, "2": 0, "3": 0, "4": 0, "5": 0}
    rating_values: list[int] = []
    recent_ratings: list[dict[str, Any]] = []

    tickets = list(
        (
            await db.scalars(
                select(Ticket).where(
                    Ticket.project_id == pid,
                    Ticket.rating.is_not(None),
                )
            )
        ).all()
    )
    tickets = [tk for tk in tickets if tk.subscriber_id in lead_by_sub]
    sub_ratings: dict[str, list[int]] = {}
    for tk in tickets:
        at_ms = tk.resolved_at_ms or tk.updated_at_ms or tk.created_at_ms
        if at_ms >= since_ms and tk.rating is not None and 1 <= tk.rating <= 5:
            sub_ratings.setdefault(tk.subscriber_id, []).append(int(tk.rating))
            dist[str(tk.rating)] += 1
            rating_values.append(int(tk.rating))
            recent_ratings.append(
                {
                    "source": "ticket",
                    "label": f"#TKT-{tk.id}",
                    "rating": int(tk.rating),
                    "comment": tk.rating_comment,
                    "at_ms": at_ms,
                }
            )

    for ld in leads:
        cr = (ld.metadata_json or {}).get("conversation_rating")
        if isinstance(cr, dict):
            val = cr.get("rating")
            at_ms = int(cr.get("rated_at_ms") or 0)
            if isinstance(val, int) and 1 <= val <= 5 and at_ms >= since_ms:
                sub_ratings.setdefault(ld.subscriber_id, []).append(val)
                dist[str(val)] += 1
                rating_values.append(val)
                recent_ratings.append(
                    {
                        "source": "chat",
                        "label": ld.first_name or (f"@{ld.username}" if ld.username else ld.subscriber_id),
                        "rating": val,
                        "comment": cr.get("comment"),
                        "at_ms": at_ms,
                    }
                )

    recent_ratings.sort(key=lambda x: -x["at_ms"])

    # By team: each chat counts for the team it is given to now ("No team" last).
    by_team: dict[int | None, dict[str, Any]] = {}

    def bucket(tid: int | None) -> dict[str, Any]:
        if tid not in by_team:
            by_team[tid] = {
                "subs": set(), "open": 0, "closed": 0, "replies": 0,
                "reply": [], "close": [], "ratings": [],
            }
        return by_team[tid]

    for t in teams:
        bucket(t.id)
    for ld in leads:
        b = bucket(team_of(ld))
        sid = ld.subscriber_id
        if is_open(ld):
            b["open"] += 1
        if ld.conversation_status == "closed" and ld.closed_at and ld.closed_at >= since_ms:
            b["closed"] += 1
        if sid in per_sub:
            b["subs"].add(sid)
            b["replies"] += sum(w.messages for w in per_sub[sid] if w.role == "agent")
        if sid in sub_human_diff:
            b["reply"].append(sub_human_diff[sid])
        if sid in sub_close_diff:
            b["close"].append(sub_close_diff[sid])
        b["ratings"].extend(sub_ratings.get(sid, []))
    teams_out = [
        {
            "team_id": tid,
            "name": team_names.get(tid, "No team") if tid is not None else "No team",
            "conversations": len(b["subs"]),
            "open": b["open"],
            "closed": b["closed"],
            "human_replies": b["replies"],
            "median_human_reply_ms": int(median(b["reply"])) if b["reply"] else None,
            "median_close_ms": int(median(b["close"])) if b["close"] else None,
            "csat_average": round(sum(b["ratings"]) / len(b["ratings"]), 2)
            if b["ratings"]
            else None,
            "csat_count": len(b["ratings"]),
        }
        for tid, b in by_team.items()
    ]
    teams_out.sort(key=lambda r: (r["team_id"] is None, -r["conversations"], r["name"].lower()))

    return {
        "fields": await _field_breakdown(db, project, list(per_sub), lead_by_sub, since_ms),
        "days": days,
        "summary": {
            "conversations": len(per_sub),
            "inbound_messages": inbound_count,
            "bot_replies": bot_count,
            "human_replies": human_count,
            "open_conversations": open_count,
            "closed_conversations": closed_in_range,
            "median_first_reply_ms": int(median(first_reply_diffs)) if first_reply_diffs else None,
            "median_human_reply_ms": int(median(human_reply_diffs)) if human_reply_diffs else None,
            "median_close_ms": int(median(close_diffs)) if close_diffs else None,
            "bot_solved": bot_solved,
            "closed_answered": closed_answered,
            "bot_solved_pct": round((bot_solved / closed_answered) * 100, 1)
            if closed_answered > 0
            else None,
        },
        "channels": Counter(lead_by_sub[sid].channel for sid in per_sub),
        "daily_volume": list(daily_map.values()),
        "hourly_volume": [
            {"hour": h, "label": f"{h:02d}", "count": hourly_counts[h]} for h in range(24)
        ],
        "team": team_out,
        "teams": teams_out,
        "team_filter": team,
        "csat": {
            "average": round(sum(rating_values) / len(rating_values), 2) if rating_values else None,
            "count": len(rating_values),
            "distribution": dist,
            "recent": recent_ratings[:10],
        },
    }


async def _field_breakdown(
    db: AsyncSession,
    project: Project,
    active_subs: list[str],
    lead_by_sub: dict[str, Any],
    since_ms: int,
) -> list[dict[str, Any]]:
    """How often each answer was picked for dropdown and yes/no fields, in the period.

    Chat fields count the chats with messages in the period; ticket fields count the tickets
    opened in it."""
    fields = [
        f for f in cf.definitions(project.custom_fields) if f.get("type") in ("select", "yesno")
    ]
    if not fields:
        return []
    chat_values = [
        ((lead_by_sub[s].metadata_json or {}).get("fields") or {}) for s in active_subs
    ]
    ticket_values: list[dict[str, Any]] = []
    if any(f["applies_to"] == "ticket" for f in fields):
        ticket_values = [
            dict(v or {})
            for v in (
                await db.scalars(
                    select(Ticket.fields).where(
                        Ticket.project_id == project.id, Ticket.created_at_ms >= since_ms
                    )
                )
            ).all()
        ]
    out: list[dict[str, Any]] = []
    for f in fields:
        rows = chat_values if f["applies_to"] == "chat" else ticket_values
        counts: dict[str, int] = {}
        for values in rows:
            if f["id"] in values:
                label = cf.display(f, values[f["id"]])
                counts[label] = counts.get(label, 0) + 1
        order = f["options"] if f["type"] == "select" else ["Yes", "No"]
        out.append(
            {
                "id": f["id"],
                "label": f["label"],
                "applies_to": f["applies_to"],
                "total": len(rows),
                "filled": sum(counts.values()),
                "values": [
                    {"value": v, "count": counts.get(v, 0)} for v in order
                ],
            }
        )
    return out
