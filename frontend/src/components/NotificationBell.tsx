import { useCallback, useEffect, useRef, useState } from 'react';
import { AtSign, Bell, Clock, MessageCircle, Ticket, UserCheck, X } from 'lucide-react';
import { api } from '../api';

export const NOTIFICATIONS_REFRESH_EVENT = 'ha:notifications-refresh';

interface BellItem {
  id: number;
  kind: 'message' | 'mention' | 'chat' | 'ticket' | string;
  project_id: number;
  project_name: string;
  subscriber_id: string;
  title: string;
  body: string;
  is_read: boolean;
  created_at_ms: number;
}

const KIND_ICON = {
  message: { Icon: MessageCircle, cls: 'text-sky-400 bg-sky-500/15' },
  mention: { Icon: AtSign, cls: 'text-amber-300 bg-amber-500/15' },
  chat: { Icon: UserCheck, cls: 'text-emerald-300 bg-emerald-500/15' },
  ticket: { Icon: Ticket, cls: 'text-violet-300 bg-violet-500/15' },
  overdue: { Icon: Clock, cls: 'text-rose-300 bg-rose-500/15' },
} as const;

function timeAgo(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function NotificationBell({
  panelClass,
  buttonClass,
  showProjectName,
  label,
  onOpen,
  onUnreadMessages,
}: {
  panelClass: string;
  buttonClass: string;
  showProjectName: boolean;
  label?: string;
  onUnreadMessages?: (count: number) => void;
  onOpen: (projectId: number, subscriberId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<BellItem[]>([]);
  const [unread, setUnread] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onUnreadMessagesRef = useRef(onUnreadMessages);
  onUnreadMessagesRef.current = onUnreadMessages;

  const load = useCallback(async () => {
    const res = await api('/api/notifications');
    if (!res.ok) return;
    const data = (await res.json()) as { unread: number; unread_messages: number; items: BellItem[] };
    setItems(data.items);
    setUnread(data.unread);
    onUnreadMessagesRef.current?.(data.unread_messages);
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 20_000);
    const refresh = () => void load();
    window.addEventListener('focus', refresh);
    window.addEventListener(NOTIFICATIONS_REFRESH_EVENT, refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(NOTIFICATIONS_REFRESH_EVENT, refresh);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const openItem = (n: BellItem) => {
    setOpen(false);
    if (!n.is_read) {
      setItems((cur) => cur.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
      setUnread((u) => Math.max(0, u - 1));
      void api(`/api/notifications/${n.id}/read`, { method: 'POST' });
    }
    onOpen(n.project_id, n.subscriber_id);
  };

  const readAll = () => {
    setItems((cur) => cur.map((x) => ({ ...x, is_read: true })));
    setUnread(0);
    onUnreadMessagesRef.current?.(0);
    void api('/api/notifications/read-all', { method: 'POST' });
  };

  const removeItem = (n: BellItem) => {
    const next = items.filter((x) => x.id !== n.id);
    setItems(next);
    if (!n.is_read) {
      setUnread((u) => Math.max(0, u - 1));
      onUnreadMessagesRef.current?.(next.filter((x) => !x.is_read && x.kind === 'message').length);
    }
    void api(`/api/notifications/${n.id}`, { method: 'DELETE' });
  };

  const clearAll = () => {
    setItems([]);
    setUnread(0);
    onUnreadMessagesRef.current?.(0);
    void api('/api/notifications', { method: 'DELETE' });
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void load();
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={unread ? `Notifications (${unread} unread)` : 'Notifications'}
        title="Notifications"
        className={`${buttonClass} relative ${open ? 'bg-white/[0.08] text-white' : ''}`}
      >
        <Bell className="w-4 h-4 shrink-0" />
        {label && <span className="text-sm whitespace-nowrap">{label}</span>}
        {unread > 0 && (
          <span className="absolute top-1 left-5 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-white text-[9.5px] font-semibold leading-4 text-center">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="menu"
          className={`${panelClass} z-50 w-[340px] max-w-[calc(100vw-24px)] rounded-[22px] border border-white/[0.1] bg-[#16171b]/95 backdrop-blur-2xl shadow-2xl overflow-hidden`}
        >
          <div className="flex items-center justify-between px-4 pt-3.5 pb-2.5 border-b border-white/[0.06]">
            <span className="text-sm font-semibold text-white">Notifications</span>
            <div className="flex items-center gap-3">
              {unread > 0 && (
                <button
                  type="button"
                  onClick={readAll}
                  className="text-[11.5px] text-zinc-400 hover:text-white transition-colors"
                >
                  Mark all as read
                </button>
              )}
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={clearAll}
                  className="text-[11.5px] text-zinc-400 hover:text-white transition-colors"
                >
                  Clear all
                </button>
              )}
            </div>
          </div>
          <div className="max-h-[420px] overflow-y-auto py-1">
            {items.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-zinc-500">You're all caught up.</p>
            ) : (
              items.map((n) => {
                const { Icon, cls } = KIND_ICON[n.kind as keyof typeof KIND_ICON] ?? KIND_ICON.message;
                return (
                  <div
                    key={n.id}
                    className="group relative flex items-start hover:bg-white/[0.05] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => openItem(n)}
                      className="w-full text-left px-3 py-2.5 flex items-start gap-3 min-w-0"
                    >
                      <span className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${cls}`}>
                        <Icon className="w-4 h-4" />
                      </span>
                      <span className="min-w-0 flex-1 pr-4">
                        <span
                          className={`block text-[13px] truncate ${n.is_read ? 'text-zinc-300' : 'text-white font-semibold'}`}
                        >
                          {n.title}
                        </span>
                        {n.body && <span className="block text-xs text-zinc-500 truncate">{n.body}</span>}
                        <span className="block text-[10.5px] text-zinc-500 mt-0.5">
                          {showProjectName ? `${n.project_name} · ` : ''}
                          {timeAgo(n.created_at_ms)}
                        </span>
                      </span>
                      {!n.is_read && (
                        <span className="w-2 h-2 rounded-full bg-[#0a84ff] shrink-0 mt-1.5 group-hover:opacity-0 transition-opacity" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeItem(n);
                      }}
                      aria-label="Remove notification"
                      title="Remove notification"
                      className="absolute right-2.5 top-2.5 w-6 h-6 rounded-full flex items-center justify-center text-zinc-400 hover:text-white bg-[#1e2026]/90 hover:bg-white/[0.14] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
