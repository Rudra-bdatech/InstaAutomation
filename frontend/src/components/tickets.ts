export type TicketStatus = 'open' | 'pending' | 'resolved' | 'closed';

export interface Ticket {
  id: number;
  number: string;
  subscriber_id: string;
  subject: string;
  category: string;
  status: TicketStatus;
  assignee: string | null;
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
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** "Reply due in 5h 20m", "Overdue by 2h", or "Replied" for the 24-hour promise. */
export function dueLabel(t: Ticket, now: number): { text: string; overdue: boolean } | null {
  if (t.status !== 'open' && t.status !== 'pending') return null;
  if (t.first_response_at_ms) return { text: 'Team replied', overdue: false };
  const left = t.due_at_ms - now;
  return left > 0
    ? { text: `Reply due in ${span(left)}`, overdue: false }
    : { text: `Overdue by ${span(-left)}`, overdue: true };
}
