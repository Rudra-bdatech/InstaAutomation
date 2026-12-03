import { useCallback, useEffect, useState } from 'react';
import { Globe, Instagram, Search, Ticket as TicketIcon } from 'lucide-react';
import { api } from '../api';
import { STATUS_LABEL, dueLabel, statusPill, type Ticket } from './tickets';

const FILTERS = [
  { id: 'active', label: 'Active' },
  { id: 'open', label: 'Open' },
  { id: 'pending', label: 'Waiting on customer' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'closed', label: 'Closed' },
  { id: '', label: 'All' },
] as const;

const chip = (active: boolean) =>
  `text-xs px-3 py-1.5 rounded-lg border whitespace-nowrap ${
    active ? 'bg-white text-[#0a0a0a] border-white font-semibold' : 'bg-[#1c1c1f] text-zinc-300 border-[#262629] hover:border-zinc-600'
  }`;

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
    };
    refresh();
    const t = setInterval(refresh, 30000);
    return () => clearInterval(t);
  }, [load, projectId]);

  return (
    <div className="max-w-7xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg md:text-xl font-bold text-white">Tickets</h2>
          <p className="text-xs text-zinc-400 mt-1">
            Customer problems raised from the chatbot or by your team. Every ticket promises a reply within 24 hours.
          </p>
        </div>
        {teamLive !== null && (
          <div className="flex items-center gap-2 text-xs text-zinc-300 bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-1.5">
            <span className={`w-2 h-2 rounded-full ${teamLive ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
            {teamLive ? 'Visitors see your team as online' : 'Visitors see your team as away'}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1.5 overflow-x-auto max-w-full pb-1">
          {FILTERS.map((f) => (
            <button key={f.id || 'all'} onClick={() => setFilter(f.id)} className={chip(filter === f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        <button onClick={() => setMine((v) => !v)} className={chip(mine)}>
          Mine
        </button>
        <button onClick={() => setOverdue((v) => !v)} className={chip(overdue)}>
          Overdue
        </button>
        <label className="relative flex-1 min-w-[180px] max-w-xs">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search #TKT, name, email…"
            aria-label="Search tickets"
            className="w-full bg-[#141416] border border-[#262629] rounded-lg pl-8 pr-3 py-1.5 text-base md:text-xs text-white placeholder-zinc-600"
          />
        </label>
      </div>

      <div className="bg-[#1c1c1f] border border-[#262629] rounded-xl overflow-hidden">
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
    </div>
  );
}
