export type TicketStatus = 'open' | 'pending' | 'resolved' | 'closed';

export interface Ticket {
  id: number;
  number: string;
  subscriber_id: string;
  subject: string;
  category: string;
  status: TicketStatus;
  assignee: string | null;
  /** The team it's given to (follows the chat's team while open). */
  team_id: number | null;
  source: 'customer' | 'agent';
  channel: string;
  contact_email: string | null;
  contact_phone: string | null;
  video_url: string | null;
  due_at_ms: number;
  first_response_at_ms: number | null;
  resolved_at_ms: number | null;
  closed_at_ms: number | null;
  reopened_count: number;
  rating: number | null;
  rating_comment: string | null;
  created_at_ms: number;
  updated_at_ms: number;
  /** Custom field values by field id. */
  fields?: Record<string, string | number | boolean>;
  contact?: { name: string | null; username: string | null };
}

export const CATEGORIES = ['refund', 'delivery', 'payment', 'product issue', 'account', 'other'];

export const STATUS_LABEL: Record<TicketStatus, string> = {
  open: 'Open',
  pending: 'Waiting on customer',
  resolved: 'Resolved',
  closed: 'Closed',
};

export function statusPill(status: TicketStatus): string {
  switch (status) {
    case 'open':
      return 'bg-sky-950 border border-sky-900 text-sky-300';
    case 'pending':
      return 'bg-amber-950 border border-amber-900 text-amber-300';
    case 'resolved':
      return 'bg-emerald-950 border border-emerald-900 text-emerald-300';
    default:
      return 'bg-zinc-800 border border-zinc-700 text-zinc-400';
  }
}

function span(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const days = Math.floor(h / 24);
  if (days) return days === 1 ? '1 day' : `${days} days`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** "Reply due in 5h 20m", "Overdue by 2h", "Overdue by 3 days", or "Replied" for the 24-hour promise. */
export function dueLabel(t: Ticket, now: number): { text: string; overdue: boolean } | null {
  if (t.status !== 'open' && t.status !== 'pending') return null;
  if (t.first_response_at_ms) return { text: 'Team replied', overdue: false };
  const left = t.due_at_ms - now;
  return left > 0
    ? { text: `Reply due in ${span(left)}`, overdue: false }
    : { text: `Overdue by ${span(-left)}`, overdue: true };
}

// --- Phase C ---------------------------------------------------------------------------

export interface TicketBrief {
  id: number;
  number: string;
  subject: string;
  status: TicketStatus;
  category: string;
  subscriber_id: string;
  created_at_ms: number;
  score?: number;
}

export interface TicketInsights {
  summary: string | null;
  analyzed: boolean;
  latest_message: { text: string; created_at_ms: number } | null;
  category_by_bot: boolean;
  similar: TicketBrief[];
  /** Other chats linked to this ticket. */
  linked_chats?: { subscriber_id: string; name: string; linked_at_ms: number }[];
}

export interface TrendingGroup {
  count: number;
  subject: string;
  tickets: TicketBrief[];
}

export interface PeriodStats {
  opened: number;
  resolved: number;
  avg_first_reply_ms: number | null;
  on_time_rate: number | null;
  avg_resolve_ms: number | null;
  avg_rating: number | null;
  ratings: number;
}

export interface TicketReport extends PeriodStats {
  days: number;
  previous: PeriodStats;
  by_category: Record<string, number>;
  by_channel: Record<string, number>;
  open_now: number;
  overdue_now: number;
}

/** "2h 15m", "3d 4h", "12m" for report durations. */
export function duration(ms: number | null): string {
  if (ms == null) return '—';
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return mins % 60 ? `${hours}h ${mins % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

export function ago(ms: number, now: number): string {
  const mins = Math.max(0, Math.round((now - ms) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}
