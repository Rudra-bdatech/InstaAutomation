import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Clock,
  MessageCircle,
  MessageSquare,
  MousePointerClick,
  Ticket as TicketIcon,
  UserCheck,
  Users,
  Workflow,
} from 'lucide-react';
import { BoneRows } from './Skeleton';
import { api } from '../api';
import { useLiveReload } from '../live';
import { Rolling } from '../reportMotion';
import { ChannelDot, channelId } from './ChannelDot';
import { avatarTint, type InboxFilter } from './LiveInbox';
import { plainPreview } from './FormattedText';
import { STATUS_LABEL, dueLabel, statusPill, type Ticket } from './tickets';

interface DashboardSummary {
  leads: number;
  messages: number;
  flow_sends: number;
  ctr_percent: number;
}

interface OverviewThread {
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
  channel?: string;
  /** A website chat that now goes on by email. */
  on_email?: boolean;
  needs_human?: boolean;
  conversation_status?: 'open' | 'snoozed' | 'closed';
  status: string;
  assigned_to?: string | null;
  last_message: string;
  last_message_at?: number | null;
}

interface OverviewDashboardProps {
  projectId: number;
  summary: DashboardSummary;
  onOpenThread: (subscriberId: string) => void;
  onOpenList: (list: InboxFilter | 'tickets') => void;
}

function initialsOf(name: string | null | undefined): string {
  const words = (name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] || 'IG').slice(0, 2).toUpperCase();
}

function formatShortTime(ms: number | null | undefined): string {
  if (!ms) return '';
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 60_000) return 'now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export function OverviewDashboard({
  projectId,
  summary,
  onOpenThread,
  onOpenList,
}: OverviewDashboardProps) {
  const [threads, setThreads] = useState<OverviewThread[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [openTicketCount, setOpenTicketCount] = useState<number | null>(null);
  const [overdueTicketCount, setOverdueTicketCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const fetchLists = useCallback(
    () => Promise.all([
      api('/api/inbox/threads').then((r) => (r.ok ? r.json() : Promise.reject(new Error('threads')))),
      api('/api/tickets?status=open').then((r) => (r.ok ? r.json() : Promise.reject(new Error('tickets')))),
      api('/api/tickets/counts?status=open').then((r) => (r.ok ? r.json() : Promise.reject(new Error('counts')))),
      api('/api/tickets/counts?status=open&overdue=true').then((r) => (r.ok ? r.json() : Promise.reject(new Error('overdue')))),
    ]),
    [],
  );
  const show = useCallback(([th, tk, counts, overdueCounts]: Awaited<ReturnType<typeof fetchLists>>) => {
    setThreads(Array.isArray(th) ? th : []);
    setTickets(Array.isArray(tk) ? tk : []);
    setOpenTicketCount(typeof counts?.all === 'number' ? counts.all : null);
    setOverdueTicketCount(typeof overdueCounts?.all === 'number' ? overdueCounts.all : null);
  }, []);
  const shownProject = useRef(projectId);
  shownProject.current = projectId;
  useLiveReload(() => {
    const asked = projectId;
    void fetchLists()
      .then((lists) => {
        if (shownProject.current !== asked) return;
        show(lists);
        setError(false);
      })
      .catch(() => undefined);
  });

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(false);
    fetchLists()
      .then((lists) => {
        if (live) show(lists);
      })
      .catch(() => {
        if (!live) return;
        setThreads([]);
        setTickets([]);
        setOpenTicketCount(null);
        setOverdueTicketCount(null);
        setError(true);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, fetchLists, show]);

  const now = Date.now();
  const openThreads = threads.filter(
    (t) => t.status !== 'blocked' && (t.conversation_status ?? 'open') === 'open'
  );
  const needsReplyCount = openThreads.filter((t) => t.needs_human).length;
  const unassignedCount = openThreads.filter((t) => !t.assigned_to).length;
  const totalOpenTickets = openTicketCount ?? tickets.length;
  const overdueCount =
    overdueTicketCount ??
    tickets.filter((t) => {
      const due = dueLabel(t, now);
      return Boolean(due?.overdue);
    }).length;

  const recentThreads = openThreads.slice(0, 5);
  const recentTickets = tickets.slice(0, 5);

  const kpis = [
    {
      label: 'Total contacts',
      value: summary.leads,
      icon: Users,
      tint: 'bg-sky-500/15 text-sky-300',
    },
    {
      label: 'Messages',
      value: summary.messages,
      icon: MessageSquare,
      tint: 'bg-emerald-500/15 text-emerald-300',
    },
    {
      label: 'Flow sends',
      value: summary.flow_sends,
      icon: Workflow,
      tint: 'bg-violet-500/15 text-violet-300',
    },
    {
      label: 'Link CTR',
      value: summary.ctr_percent,
      percent: true,
      icon: MousePointerClick,
      tint: 'bg-amber-500/15 text-amber-300',
    },
  ];

  return (
    <div className="arrive flex flex-col gap-4 md:gap-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="page-title text-white">Overview</h2>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          Could not load live conversations or tickets. Showing cached summary only.
        </div>
      )}

      {/* Top KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 md:gap-3">
        {kpis.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] px-4 py-3.5 md:p-5 flex items-center md:items-start justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-xs text-zinc-400 whitespace-nowrap">{stat.label}</div>
                <div className="text-[22px] md:text-3xl font-semibold tracking-[-0.035em] tabular-nums leading-none text-white mt-1.5 md:mt-2.5">
                  <Rolling
                    value={stat.value}
                    format={(v, to) =>
                      stat.percent ? `${v === to ? to : v.toFixed(Number.isInteger(to) ? 0 : 1)}%` : String(Math.round(v))
                    }
                  />
                </div>
              </div>
              <span className={`max-md:hidden w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.12)] ${stat.tint}`}>
                <Icon className="w-4 h-4" />
              </span>
            </div>
          );
        })}
      </div>

      {/* #1: Needs Attention Now */}
      <div className="space-y-2.5">
        <div className="text-xs font-medium tracking-[-0.01em] text-zinc-400 px-0.5">
          Needs attention
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 md:gap-3">
          <button
            type="button"
            onClick={() => onOpenList('needs_reply')}
            className="apple-press group text-left bg-white/[0.04] border border-white/[0.03] rounded-[22px] hover:bg-white/[0.06] px-4 py-3 md:p-4 flex items-center justify-between gap-3 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-10 h-10 rounded-[12px] bg-amber-500/15 text-amber-300 flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.12)]">
                <AlertCircle className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="text-xs text-zinc-400">Needs reply</div>
                <div className="text-lg font-semibold tracking-[-0.02em] tabular-nums text-white">
                  {loading ? '—' : error ? '—' : `${needsReplyCount} ${needsReplyCount === 1 ? 'chat' : 'chats'}`}
                </div>
              </div>
            </div>
            <ArrowUpRight className="w-4 h-4 text-zinc-600 group-hover:text-zinc-300 transition-colors shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => onOpenList('unassigned')}
            className="apple-press group text-left bg-white/[0.04] border border-white/[0.03] rounded-[22px] hover:bg-white/[0.06] px-4 py-3 md:p-4 flex items-center justify-between gap-3 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-10 h-10 rounded-[12px] bg-sky-500/15 text-sky-300 flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.12)]">
                <UserCheck className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="text-xs text-zinc-400">Unassigned open</div>
                <div className="text-lg font-semibold tracking-[-0.02em] tabular-nums text-white">
                  {loading ? '—' : error ? '—' : `${unassignedCount} ${unassignedCount === 1 ? 'chat' : 'chats'}`}
                </div>
              </div>
            </div>
            <ArrowUpRight className="w-4 h-4 text-zinc-600 group-hover:text-zinc-300 transition-colors shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => onOpenList('tickets')}
            className="apple-press group text-left bg-white/[0.04] border border-white/[0.03] rounded-[22px] hover:bg-white/[0.06] px-4 py-3 md:p-4 flex items-center justify-between gap-3 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-10 h-10 rounded-[12px] bg-violet-500/15 text-violet-300 flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.12)]">
                <TicketIcon className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="text-xs text-zinc-400">Open tickets</div>
                <div className="flex items-center gap-2">
                  <span className="text-lg font-semibold tracking-[-0.02em] tabular-nums text-white">
                    {loading ? '—' : error ? '—' : totalOpenTickets}
                  </span>
                  {overdueCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-rose-500/15 text-[10px] font-medium text-rose-300">
                      {overdueCount} overdue
                    </span>
                  )}
                </div>
              </div>
            </div>
            <ArrowUpRight className="w-4 h-4 text-zinc-600 group-hover:text-zinc-300 transition-colors shrink-0" />
          </button>
        </div>
      </div>

      {/* #2: Recent Conversations & Open Tickets (2-Column Bento) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Recent Conversations */}
        <section className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden flex flex-col">
          <div className="px-5 pt-4 pb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.015em] text-white">
              <span className="w-7 h-7 rounded-[9px] bg-emerald-500/15 text-emerald-300 flex items-center justify-center shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.12)]">
                <MessageCircle className="w-3.5 h-3.5" />
              </span>
              <span>Recent conversations</span>
            </div>
            <button
              type="button"
              onClick={() => onOpenList('open')}
              className="apple-press text-xs font-medium text-zinc-300 hover:text-white px-3 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.11] transition-colors"
            >
              View all
            </button>
          </div>
          {loading ? (
            <BoneRows count={4} boxed={false} label="Loading conversations" />
          ) : error ? (
            <div className="p-8 text-center text-xs text-rose-300">Could not load conversations.</div>
          ) : recentThreads.length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500">No open conversations right now.</div>
          ) : (
            <div className="divide-y divide-white/[0.05]">
              {recentThreads.map((t) => {
                const name = t.username ? `@${t.username}` : t.first_name || t.subscriber_id;
                return (
                  <button
                    key={t.subscriber_id}
                    type="button"
                    onClick={() => onOpenThread(t.subscriber_id)}
                    className="w-full text-left px-5 py-3 hover:bg-white/[0.04] flex items-center gap-3 transition-colors"
                  >
                    <div className={`relative w-9 h-9 rounded-full border flex items-center justify-center text-[12px] font-semibold shrink-0 ${avatarTint(t.subscriber_id)}`}>
                      {initialsOf(t.username || t.first_name)}
                      <ChannelDot channel={t.on_email && channelId(t.channel) === 'web' ? 'email' : channelId(t.channel)} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[13.5px] font-semibold text-white truncate">{name}</span>
                          {t.needs_human && (
                            <span className="px-1.5 py-px rounded-full bg-amber-500/15 text-[10px] font-medium text-amber-300 shrink-0">
                              Needs reply
                            </span>
                          )}
                        </div>
                        <span className="text-[10.5px] text-zinc-500 tabular-nums shrink-0">
                          {formatShortTime(t.last_message_at)}
                        </span>
                      </div>
                      <div className="text-[12.5px] text-zinc-400 truncate mt-0.5">
                        {plainPreview(t.last_message) || 'No messages yet'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Open tickets */}
        <section className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden flex flex-col">
          <div className="px-5 pt-4 pb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.015em] text-white">
              <span className="w-7 h-7 rounded-[9px] bg-violet-500/15 text-violet-300 flex items-center justify-center shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.12)]">
                <TicketIcon className="w-3.5 h-3.5" />
              </span>
              <span>Open tickets</span>
            </div>
            <button
              type="button"
              onClick={() => onOpenList('tickets')}
              className="apple-press text-xs font-medium text-zinc-300 hover:text-white px-3 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.11] transition-colors"
            >
              View all
            </button>
          </div>
          {loading ? (
            <BoneRows count={4} lead="none" boxed={false} label="Loading tickets" />
          ) : error ? (
            <div className="p-8 text-center text-xs text-rose-300">Could not load tickets.</div>
          ) : recentTickets.length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500">No open tickets right now.</div>
          ) : (
            <div className="divide-y divide-white/[0.05]">
              {recentTickets.map((tk) => {
                const due = dueLabel(tk, now);
                return (
                  <button
                    key={tk.id}
                    type="button"
                    onClick={() =>
                      tk.subscriber_id ? onOpenThread(tk.subscriber_id) : onOpenList('tickets')
                    }
                    className="w-full text-left px-5 py-3 hover:bg-white/[0.04] flex items-center justify-between gap-3 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[13.5px] font-semibold text-white shrink-0">#{tk.number}</span>
                        <span className={`px-2 py-px rounded-full text-[10px] font-medium shrink-0 ${statusPill(tk.status)}`}>
                          {STATUS_LABEL[tk.status]}
                        </span>
                        {tk.assignee && (
                          <span className="text-[10.5px] text-zinc-400 truncate">@{tk.assignee}</span>
                        )}
                      </div>
                      <div className="text-[12.5px] text-zinc-400 truncate mt-0.5">{tk.subject}</div>
                    </div>
                    {due && (
                      <span
                        className={`inline-flex items-center gap-1 text-[10.5px] shrink-0 tabular-nums ${
                          due.overdue ? 'text-rose-300 font-medium' : 'text-zinc-500'
                        }`}
                      >
                        <Clock className="w-3 h-3" />
                        {due.text.replace(/^Reply due in /, '')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
