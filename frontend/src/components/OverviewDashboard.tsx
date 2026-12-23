import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Clock,
  Globe,
  Instagram,
  Mail,
  MessageCircle,
  Send,
  MessageSquare,
  MousePointerClick,
  Ticket as TicketIcon,
  UserCheck,
  Users,
  Workflow,
} from 'lucide-react';
import { BoneRows } from './Skeleton';
import { api } from '../api';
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
  onNavigate: (tab: 'inbox' | 'tickets') => void;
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

const AVATAR_TINTS = [
  'bg-violet-500/20 text-violet-200',
  'bg-sky-500/20 text-sky-200',
  'bg-emerald-500/20 text-emerald-200',
  'bg-amber-500/20 text-amber-200',
  'bg-pink-500/20 text-pink-200',
  'bg-teal-500/20 text-teal-200',
];

function avatarTint(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return AVATAR_TINTS[h % AVATAR_TINTS.length];
}

export function OverviewDashboard({
  projectId,
  summary,
  onOpenThread,
  onNavigate,
}: OverviewDashboardProps) {
  const [threads, setThreads] = useState<OverviewThread[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [activeTicketCount, setActiveTicketCount] = useState<number | null>(null);
  const [overdueTicketCount, setOverdueTicketCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(false);
    Promise.all([
      api('/api/inbox/threads').then((r) => (r.ok ? r.json() : Promise.reject(new Error('threads')))),
      api('/api/tickets?status=active').then((r) => (r.ok ? r.json() : Promise.reject(new Error('tickets')))),
      api('/api/tickets/counts?status=active').then((r) => (r.ok ? r.json() : Promise.reject(new Error('counts')))),
      api('/api/tickets/counts?status=active&overdue=true').then((r) => (r.ok ? r.json() : Promise.reject(new Error('overdue')))),
    ])
      .then(([th, tk, counts, overdueCounts]) => {
        if (!live) return;
        setThreads(Array.isArray(th) ? th : []);
        setTickets(Array.isArray(tk) ? tk : []);
        setActiveTicketCount(typeof counts?.all === 'number' ? counts.all : null);
        setOverdueTicketCount(typeof overdueCounts?.all === 'number' ? overdueCounts.all : null);
      })
      .catch(() => {
        if (!live) return;
        setThreads([]);
        setTickets([]);
        setActiveTicketCount(null);
        setOverdueTicketCount(null);
        setError(true);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [projectId]);

  const now = Date.now();
  const openThreads = threads.filter(
    (t) => t.status !== 'blocked' && (t.conversation_status ?? 'open') === 'open'
  );
  const needsReplyCount = openThreads.filter((t) => t.needs_human).length;
  const unassignedCount = openThreads.filter((t) => !t.assigned_to).length;
  const totalActiveTickets = activeTicketCount ?? tickets.length;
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
      value: `${summary.ctr_percent}%`,
      icon: MousePointerClick,
      tint: 'bg-amber-500/15 text-amber-300',
    },
  ];

  return (
    <div className="arrive space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-2xl font-semibold tracking-[-0.025em] text-white">Overview</h2>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          Could not load live conversations or tickets. Showing cached summary only.
        </div>
      )}

      {/* Top KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {kpis.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5 flex items-start justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-xs text-zinc-400">{stat.label}</div>
                <div className="text-3xl font-semibold tracking-[-0.035em] tabular-nums leading-none text-white mt-2.5">
                  {stat.value}
                </div>
              </div>
              <span className={`w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.12)] ${stat.tint}`}>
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
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            onClick={() => onNavigate('inbox')}
            className="apple-press group text-left bg-white/[0.04] border border-white/[0.03] rounded-[22px] hover:bg-white/[0.06] p-4 flex items-center justify-between gap-3 transition-colors"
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
            onClick={() => onNavigate('inbox')}
            className="apple-press group text-left bg-white/[0.04] border border-white/[0.03] rounded-[22px] hover:bg-white/[0.06] p-4 flex items-center justify-between gap-3 transition-colors"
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
            onClick={() => onNavigate('tickets')}
            className="apple-press group text-left bg-white/[0.04] border border-white/[0.03] rounded-[22px] hover:bg-white/[0.06] p-4 flex items-center justify-between gap-3 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-10 h-10 rounded-[12px] bg-violet-500/15 text-violet-300 flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.12)]">
                <TicketIcon className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="text-xs text-zinc-400">Active tickets</div>
                <div className="flex items-center gap-2">
                  <span className="text-lg font-semibold tracking-[-0.02em] tabular-nums text-white">
                    {loading ? '—' : error ? '—' : totalActiveTickets}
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

      {/* #2: Recent Conversations & Active Tickets (2-Column Bento) */}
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
              onClick={() => onNavigate('inbox')}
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
                    <div className={`w-9 h-9 rounded-full flex items-center justify-center text-[12px] font-semibold shrink-0 ${avatarTint(t.subscriber_id)}`}>
                      {initialsOf(t.username || t.first_name)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[13.5px] font-semibold text-white truncate">{name}</span>
                          {t.channel === 'web' ? (
                            <Globe className="w-3 h-3 text-sky-400/80 shrink-0" />
                          ) : t.channel === 'email' ? (
                            <Mail className="w-3 h-3 text-indigo-400/80 shrink-0" />
                          ) : t.channel === 'whatsapp' ? (
                            <MessageCircle className="w-3 h-3 text-emerald-400/80 shrink-0" />
                          ) : t.channel === 'telegram' ? (
                            <Send className="w-3 h-3 text-sky-400/80 shrink-0" />
                          ) : (
                            <Instagram className="w-3 h-3 text-pink-400/80 shrink-0" />
                          )}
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

        {/* Active Tickets */}
        <section className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden flex flex-col">
          <div className="px-5 pt-4 pb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.015em] text-white">
              <span className="w-7 h-7 rounded-[9px] bg-violet-500/15 text-violet-300 flex items-center justify-center shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.12)]">
                <TicketIcon className="w-3.5 h-3.5" />
              </span>
              <span>Active tickets</span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('tickets')}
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
            <div className="p-8 text-center text-xs text-zinc-500">No active tickets right now.</div>
          ) : (
            <div className="divide-y divide-white/[0.05]">
              {recentTickets.map((tk) => {
                const due = dueLabel(tk, now);
                return (
                  <button
                    key={tk.id}
                    type="button"
                    onClick={() =>
                      tk.subscriber_id ? onOpenThread(tk.subscriber_id) : onNavigate('tickets')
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
