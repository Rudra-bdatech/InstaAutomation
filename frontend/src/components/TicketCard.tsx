import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Link2,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  Phone,
  PlayCircle,
  RotateCcw,
  Sparkles,
  Ticket as TicketIcon,
} from 'lucide-react';
import { api, jsonBody } from '../api';
import { DarkSelect } from './DarkSelect';
import { FieldInput, useCustomFields, type FieldValue } from './CustomFields';
import { useInboxTeams } from './InboxTeams';
import { TeamIcon } from './teamIcons';
import {
  CATEGORIES,
  STATUS_LABEL,
  ago,
  dueLabel,
  type Ticket,
  type TicketInsights,
  type TicketStatus,
  statusPill,
} from './tickets';

interface TeamMember {
  username: string;
  display_name: string;
}

const actionBtn =
  'apple-press inline-flex items-center justify-center gap-1.5 text-xs px-2.5 py-2 rounded-xl border transition-colors disabled:opacity-40';

/** Phase C: what the ticket is about, and whether other customers have the same problem. */
function TicketInsightsBlock({
  ticket,
  now,
  onOpenChat,
}: {
  ticket: Ticket;
  now: number;
  onOpenChat?: (subscriberId: string) => void;
}) {
  const [data, setData] = useState<TicketInsights | null>(null);
  const [showSimilar, setShowSimilar] = useState(false);

  useEffect(() => {
    let live = true;
    const load = () =>
      api(`/api/tickets/${ticket.id}/insights`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => live && setData(d))
        .catch(() => undefined);
    void load();
    // The worker fills in the category / similar tickets within a minute of opening.
    const t = setInterval(load, 30000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [ticket.id, ticket.updated_at_ms, ticket.category]);

  if (!data) return null;
  const similar = data.similar;
  return (
    <div className="space-y-2">
      {data.summary ? (
        <div className="flex gap-1.5 text-[11px] text-zinc-200 bg-violet-500/[0.07] border border-violet-400/15 rounded-xl px-2.5 py-2">
          <Sparkles className="w-3.5 h-3.5 text-violet-300 shrink-0 mt-px" />
          <span>{data.summary}</span>
        </div>
      ) : (
        data.latest_message && (
          <div className="text-[11px] bg-white/[0.03] border border-white/[0.05] rounded-xl px-2.5 py-2">
            <div className="flex justify-between gap-2 text-[10px] text-zinc-500">
              <span>Latest from customer</span>
              <span>{ago(data.latest_message.created_at_ms, now)}</span>
            </div>
            <div className="text-zinc-200 break-words line-clamp-3">{data.latest_message.text}</div>
          </div>
        )
      )}
      {similar.length > 0 && (
        <div className="text-[11px] bg-amber-500/10 border border-amber-400/20 rounded-xl px-2.5 py-2">
          <button
            type="button"
            onClick={() => setShowSimilar((v) => !v)}
            className="w-full flex items-center gap-1.5 text-left text-amber-200"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span className="flex-1">
              {similar.length} similar ticket{similar.length > 1 ? 's' : ''} in the last 7 days
            </span>
            <span className="text-amber-300/70">{showSimilar ? 'Hide' : 'Show'}</span>
          </button>
          {showSimilar && (
            <ul className="mt-1.5 space-y-1">
              {similar.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    disabled={!onOpenChat}
                    onClick={() => onOpenChat?.(s.subscriber_id)}
                    className="w-full flex items-center justify-between gap-2 text-left hover:text-white disabled:cursor-default"
                    title={s.subject}
                  >
                    <span className="truncate text-zinc-300">
                      #{s.number} · {s.subject}
                    </span>
                    <span className={`px-1.5 py-px rounded text-[10px] shrink-0 ${statusPill(s.status)}`}>
                      {STATUS_LABEL[s.status]}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {(data.linked_chats?.length ?? 0) > 0 && (
        <div className="text-[11px] bg-sky-500/[0.07] border border-sky-400/15 rounded-xl px-2.5 py-2">
          <div className="flex items-center gap-1.5 text-sky-200">
            <Link2 className="w-3.5 h-3.5 text-sky-300 shrink-0" />
            <span>
              {data.linked_chats!.length} other chat{data.linked_chats!.length > 1 ? 's' : ''} linked to this ticket
            </span>
          </div>
          <ul className="mt-1.5 space-y-1">
            {data.linked_chats!.map((c) => (
              <li key={c.subscriber_id}>
                <button
                  type="button"
                  disabled={!onOpenChat}
                  onClick={() => onOpenChat?.(c.subscriber_id)}
                  className="w-full text-left truncate text-zinc-300 hover:text-white disabled:cursor-default"
                >
                  {c.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.category_by_bot && (
        <div className="text-[10px] text-zinc-500">Category picked automatically. Change it below if it's wrong.</div>
      )}
    </div>
  );
}

/** The chat's ticket in the Inbox details panel: status, countdown, owner, and actions. */
export function TicketCard({
  subscriberId,
  refreshToken,
  defaultSubject,
  onOpenChat,
}: {
  subscriberId: string;
  refreshToken: unknown;
  defaultSubject: string;
  onOpenChat?: (subscriberId: string) => void;
}) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [subject, setSubject] = useState('');
  const [now, setNow] = useState(Date.now());
  const ticketFields = useCustomFields().fields.filter((f) => f.applies_to === 'ticket');
  const { teams } = useInboxTeams();

  const load = useCallback(async () => {
    const res = await api(`/api/tickets?subscriber_id=${encodeURIComponent(subscriberId)}`);
    if (res.ok) setTickets(await res.json());
  }, [subscriberId]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  useEffect(() => {
    api('/api/inbox/team')
      .then((r) => (r.ok ? r.json() : []))
      .then(setTeam)
      .catch(() => setTeam([]));
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const active = tickets?.find((t) => t.status === 'open' || t.status === 'pending') ?? null;
  const past = (tickets ?? []).filter((t) => t.id !== active?.id);

  const patch = async (ticket: Ticket, body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    const res = await api(`/api/tickets/${ticket.id}`, { method: 'PATCH', ...jsonBody(body) });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Could not update the ticket');
    }
    await load();
  };

  /** Fill in (or clear) a custom field on a ticket. Returns an error message or null. */
  const saveField = async (ticket: Ticket, fieldId: string, value: FieldValue | null): Promise<string | null> => {
    const res = await api(`/api/tickets/${ticket.id}`, {
      method: 'PATCH',
      ...jsonBody({ fields: { [fieldId]: value } }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) return typeof data?.detail === 'string' ? data.detail : 'Couldn’t save. Try again.';
    setTickets((cur) => (cur ? cur.map((t) => (t.id === ticket.id ? { ...t, fields: data?.fields ?? {} } : t)) : cur));
    return null;
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await api('/api/tickets', {
      method: 'POST',
      ...jsonBody({ subscriber_id: subscriberId, subject: subject.trim() }),
    });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Could not create the ticket');
      return;
    }
    setCreating(false);
    await load();
  };

  if (tickets === null) return null;

  return (
    <div className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl p-3 space-y-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12.5px] font-medium tracking-[-0.01em] text-zinc-100">
          <span className="w-6 h-6 rounded-lg bg-violet-500/15 border border-violet-400/20 flex items-center justify-center">
            <TicketIcon className="w-3.5 h-3.5 text-violet-300" />
          </span>
          <span>Ticket</span>
        </div>
        {active && (
          <span className={`text-[10.5px] font-medium px-2 py-0.5 rounded-full ${statusPill(active.status)}`}>
            {STATUS_LABEL[active.status]}
          </span>
        )}
      </div>

      {error && <div className="text-[11px] text-rose-300">{error}</div>}

      {active ? (
        <div className="space-y-2.5">
          <div>
            <div className="text-sm font-semibold text-white">#{active.number}</div>
            <div className="text-xs text-zinc-400 break-words">{active.subject}</div>
          </div>
          <TicketInsightsBlock ticket={active} now={now} onOpenChat={onOpenChat} />
          {(() => {
            const due = dueLabel(active, now);
            return due ? (
              <div className={`flex items-center gap-1.5 text-[11px] ${due.overdue ? 'text-rose-300' : 'text-zinc-400'}`}>
                <Clock className="w-3.5 h-3.5" /> {due.text}
              </div>
            ) : null;
          })()}
          {(active.contact_email || active.contact_phone || active.video_url) && (
            <div className="space-y-1 text-[11px] text-zinc-300">
              {active.contact_email && (
                <div className="flex items-center gap-1.5 min-w-0">
                  <Mail className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <span className="truncate">{active.contact_email}</span>
                </div>
              )}
              {active.contact_phone && (
                <div className="flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5 text-zinc-500 shrink-0" /> {active.contact_phone}
                </div>
              )}
              {active.video_url && (
                <a
                  href={active.video_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 text-violet-300 hover:text-violet-200"
                >
                  <PlayCircle className="w-3.5 h-3.5 shrink-0" /> Screen recording
                </a>
              )}
            </div>
          )}
          {teams.length > 0 && (
            <div className="space-y-1">
              <span className="text-[10px] text-zinc-500">Team</span>
              <DarkSelect
                ariaLabel="Ticket team"
                value={active.team_id != null ? String(active.team_id) : ''}
                onChange={(val) => void patch(active, { team_id: val ? Number(val) : null })}
                options={[
                  { value: '', label: 'No team' },
                  ...teams.map((t) => ({ value: String(t.id), label: t.name, icon: <TeamIcon team={t} size="xs" /> })),
                ]}
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <span className="text-[10px] text-zinc-500">Assignee</span>
              <DarkSelect
                ariaLabel="Ticket assignee"
                value={active.assignee ?? ''}
                onChange={(val) => void patch(active, { assignee: val || null })}
                options={[
                  { value: '', label: 'Unassigned' },
                  ...team.map((m) => ({ value: m.username, label: m.display_name })),
                  ...(active.assignee && !team.some((m) => m.username === active.assignee)
                    ? [{ value: active.assignee, label: active.assignee }]
                    : []),
                ]}
              />
            </div>
            <div className="space-y-1">
              <span className="text-[10px] text-zinc-500">Category</span>
              <DarkSelect
                ariaLabel="Ticket category"
                align="right"
                value={active.category}
                onChange={(val) => void patch(active, { category: val })}
                options={CATEGORIES.map((c) => ({
                  value: c,
                  label: c[0].toUpperCase() + c.slice(1),
                }))}
              />
            </div>
          </div>
          {ticketFields.length > 0 && (
            <div className="space-y-2 text-xs">
              {ticketFields.map((f) => (
                <FieldInput
                  key={`${active.id}:${f.id}`}
                  field={f}
                  value={active.fields?.[f.id]}
                  onSave={(v) => saveField(active, f.id, v)}
                />
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <button
              disabled={busy}
              onClick={() => void patch(active, { status: 'resolved' })}
              className={`${actionBtn} flex-1 bg-emerald-500/15 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25`}
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              Mark resolved
            </button>
            <button
              disabled={busy}
              onClick={() => void patch(active, { status: active.status === 'pending' ? 'open' : 'pending' })}
              className={`${actionBtn} flex-1 bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:bg-white/[0.08]`}
              title={active.status === 'pending' ? 'Back to open' : 'You asked the customer something and are waiting for them'}
            >
              {active.status === 'pending' ? 'Back to open' : 'Waiting on customer'}
            </button>
          </div>
        </div>
      ) : creating ? (
        <form onSubmit={create} className="space-y-2">
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={300}
            required
            autoFocus
            placeholder="What's the problem?"
            aria-label="Ticket subject"
            className="w-full bg-white/[0.04] border border-white/[0.08] rounded-md px-2 py-1.5 text-xs text-zinc-200"
          />
          <div className="flex gap-2">
            <button
              disabled={busy || !subject.trim()}
              className={`${actionBtn} flex-1 bg-white text-[#0a0a0a] border-white font-semibold hover:bg-zinc-200`}
            >
              Create ticket
            </button>
            <button
              type="button"
              onClick={() => setCreating(false)}
              className={`${actionBtn} border-transparent text-zinc-400 hover:text-white`}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          onClick={() => {
            setSubject(defaultSubject.slice(0, 300));
            setCreating(true);
          }}
          className={`${actionBtn} w-full bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:bg-white/[0.08]`}
        >
          <TicketIcon className="w-3.5 h-3.5" /> Create ticket
        </button>
      )}

      {past.length > 0 && (
        <div className="space-y-1 pt-1">
          <div className="text-[10px] text-zinc-500">Past tickets</div>
          {past.slice(0, 5).map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-zinc-300 truncate" title={t.subject}>
                #{t.number} · {t.subject}
              </span>
              <span className="flex items-center gap-1 shrink-0">
                {t.rating != null && (
                  <span className="text-[10px] text-amber-300" title={t.rating_comment || `Rated ${t.rating}/5`}>
                    ★ {t.rating}
                  </span>
                )}
                <span className={`px-1.5 py-px rounded text-[10px] ${statusPill(t.status)}`}>{STATUS_LABEL[t.status]}</span>
                {t.status === 'resolved' && (
                  <button
                    onClick={() => void patch(t, { status: 'open' as TicketStatus })}
                    title="Reopen"
                    aria-label={`Reopen ticket ${t.number}`}
                    className="p-0.5 text-zinc-500 hover:text-white"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
