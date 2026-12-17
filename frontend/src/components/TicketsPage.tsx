import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Globe, Instagram, Search, Ticket as TicketIcon } from 'lucide-react';
import { api } from '../api';
import { TicketReportCard } from './TicketReportCard';
import { STATUS_LABEL, dueLabel, statusPill, type Ticket, type TrendingGroup } from './tickets';

const FILTERS = [
  { id: 'active', label: 'Active' },
  { id: 'open', label: 'Open' },
  { id: 'pending', label: 'Waiting on customer' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'closed', label: 'Closed' },
  { id: '', label: 'All' },
] as const;

const toggle = (active: boolean) =>
  `apple-press text-[13px] px-3.5 h-9 rounded-full border whitespace-nowrap transition-colors ${
    active
      ? 'bg-white/[0.13] text-white border-white/[0.12] font-medium shadow-sm'
      : 'bg-white/[0.05] text-zinc-400 border-white/[0.06] hover:text-zinc-200'
  }`;

const VIEW_KEY = 'instaflow.tickets.view';

function savedView(): 'list' | 'reports' {
  try {
    return localStorage.getItem(VIEW_KEY) === 'reports' ? 'reports' : 'list';
  } catch {
    return 'list';
  }
}

/** All tickets of the project, with filters; clicking one opens its chat in the Inbox. */
export function TicketsPage({
  projectId,
  onOpenChat,
}: {
  projectId: number;
  onOpenChat: (subscriberId: string) => void;
}) {
  const [filter, setFilter] = useState<string>('active');
  const [mine, setMine] = useState(false);
  const [overdue, setOverdue] = useState(false);
  const [q, setQ] = useState('');
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [teamLive, setTeamLive] = useState<boolean | null>(null);
  const [trending, setTrending] = useState<TrendingGroup[]>([]);
  const [openGroup, setOpenGroup] = useState<number | null>(null);
  const [view, setView] = useState<'list' | 'reports'>(savedView);

  const chooseView = (v: 'list' | 'reports') => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* storage blocked */
    }
  };
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (filter) params.set('status', filter);
    if (mine) params.set('mine', 'true');
    if (overdue) params.set('overdue', 'true');
    if (q.trim()) params.set('q', q.trim());
    const res = await api(`/api/tickets?${params.toString()}`);
    if (res.ok) setTickets(await res.json());
  }, [filter, mine, overdue, q]);

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, projectId, q]);

  useEffect(() => {
    const refresh = () => {
      setNow(Date.now());
      void load();
      api('/api/tickets/presence')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setTeamLive(d ? Boolean(d.team_live) : null))
        .catch(() => setTeamLive(null));
      api('/api/tickets/trending')
        .then((r) => (r.ok ? r.json() : []))
        .then((d: TrendingGroup[]) => setTrending(Array.isArray(d) ? d : []))
        .catch(() => setTrending([]));
    };
    refresh();
    const t = setInterval(refresh, 30000);
    return () => clearInterval(t);
  }, [load, projectId]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-2xl font-semibold tracking-[-0.025em] text-white">Tickets</h2>
        </div>
        <div className="flex items-center gap-2">
          {teamLive !== null && (
            <span
              className="hidden sm:inline-flex items-center gap-1.5 text-[11px] text-zinc-400"
              title="What visitors see in the chatbot right now"
            >
              <span className={`w-1.5 h-1.5 rounded-full ${teamLive ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
              {teamLive ? 'Team online' : 'Team away'}
            </span>
          )}
          <div className="shrink-0 flex items-center rounded-full bg-white/[0.05] border border-white/[0.07] p-0.5 text-xs" role="tablist">
            {(['list', 'reports'] as const).map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={view === v}
                onClick={() => chooseView(v)}
                className={`apple-press px-3.5 py-1.5 rounded-full font-medium transition-colors ${
                  view === v ? 'bg-white/[0.14] text-white shadow-sm' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {v === 'list' ? 'Tickets' : 'Reports'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {trending.map((g, i) => (
        <div key={i} className="bg-amber-500/[0.08] border border-amber-400/20 rounded-xl px-3 py-2 text-xs">
          <div className="flex items-center gap-2 text-amber-100">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span className="flex-1 min-w-0 truncate" title={g.subject}>
              <span className="font-semibold">{g.count} similar tickets today:</span>{' '}
              <span className="text-amber-100/80">“{g.subject}”</span>
            </span>
            <button
              type="button"
              onClick={() => setOpenGroup(openGroup === i ? null : i)}
              className="shrink-0 text-amber-300 hover:text-amber-200 font-medium"
            >
              {openGroup === i ? 'Hide' : 'View'}
            </button>
          </div>
          {openGroup === i && (
            <div className="mt-2 pl-[22px] flex flex-wrap gap-1.5">
              {g.tickets.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onOpenChat(t.subscriber_id)}
                  title={t.subject}
                  className="px-2 py-1 rounded-lg bg-black/20 border border-amber-400/20 text-amber-100 hover:border-amber-300/50"
                >
                  #{t.number} · {STATUS_LABEL[t.status]}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}

      {view === 'reports' ? (
        <TicketReportCard projectId={projectId} />
      ) : (
      <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap sm:flex-nowrap items-center rounded-full bg-white/[0.05] border border-white/[0.06] p-0.5 sm:overflow-x-auto max-w-full no-scrollbar">
          {FILTERS.map((f) => (
            <button
              key={f.id || 'all'}
              onClick={() => setFilter(f.id)}
              className={`apple-press px-3.5 py-1.5 rounded-full text-[13px] whitespace-nowrap transition-colors ${
                filter === f.id ? 'bg-white/[0.13] text-white font-medium shadow-sm' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <button onClick={() => setMine((v) => !v)} aria-pressed={mine} className={toggle(mine)}>
          Mine
        </button>
        <button onClick={() => setOverdue((v) => !v)} aria-pressed={overdue} className={toggle(overdue)}>
          Overdue
        </button>
        <label className="relative order-first sm:order-none w-full sm:w-auto sm:flex-1 sm:min-w-[180px] sm:max-w-xs sm:ml-auto">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search #TKT, name, email…"
            aria-label="Search tickets"
            className="w-full h-9 rounded-full bg-white/[0.06] border border-white/[0.06] pl-9 pr-3 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.18] transition-colors"
          />
        </label>
      </div>

      <div className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden">
        {tickets === null ? (
          <div className="p-6 text-xs text-zinc-500">Loading…</div>
        ) : tickets.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <TicketIcon className="w-6 h-6 text-zinc-600 mx-auto" />
            <div className="text-sm text-zinc-300">No tickets here</div>
            <div className="text-xs text-zinc-500">
              When a visitor raises a ticket from the chatbot, or a teammate creates one in the Inbox, it shows up here.
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[#262629]">
            {tickets.map((t) => {
              const due = dueLabel(t, now);
              const who = t.contact?.username ? `@${t.contact.username}` : t.contact?.name || t.contact_email || 'Customer';
              return (
                <button
                  key={t.id}
                  onClick={() => onOpenChat(t.subscriber_id)}
                  className="w-full text-left px-4 py-3 hover:bg-white/[0.02] grid gap-1 md:grid-cols-[7rem_minmax(0,1fr)_10rem_9rem_9rem] md:items-center md:gap-4"
                >
                  <span className="text-xs font-semibold text-white">#{t.number}</span>
                  <span className="min-w-0">
                    <span className="block text-sm text-zinc-200 truncate">{t.subject}</span>
                    <span className="flex items-center gap-1.5 text-[11px] text-zinc-500 min-w-0">
                      {t.channel === 'web' ? (
                        <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-px rounded bg-sky-950 border border-sky-900 text-[9px] font-medium text-sky-300">
                          <Globe className="w-2.5 h-2.5" /> Chatbot
                        </span>
                      ) : (
                        <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-px rounded bg-pink-950 border border-pink-900 text-[9px] font-medium text-pink-300">
                          <Instagram className="w-2.5 h-2.5" /> Instagram
                        </span>
                      )}
                      <span className="truncate">{who}</span>
                      <span>· {t.category}</span>
                    </span>
                  </span>
                  <span>
                    <span className={`text-[10px] font-semibold px-1.5 py-px rounded ${statusPill(t.status)}`}>
                      {STATUS_LABEL[t.status]}
                    </span>
                    {t.rating != null && (
                      <span className="ml-2 text-[11px] text-amber-300" title={t.rating_comment || `Rated ${t.rating}/5`}>
                        ★ {t.rating}/5
                      </span>
                    )}
                  </span>
                  <span className={`text-[11px] ${due?.overdue ? 'text-rose-300' : 'text-zinc-400'}`}>
                    {due ? due.text : new Date(t.updated_at_ms).toLocaleDateString()}
                  </span>
                  <span className="text-[11px] text-zinc-400 truncate">{t.assignee || 'Unassigned'}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
}
