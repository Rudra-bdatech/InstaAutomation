import { useCallback, useEffect, useRef, useState } from 'react';
import { AtSign, Bell, Bot, Clock, Instagram, Mail, MessageCircle, Ticket, UserCheck, X } from 'lucide-react';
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
  avatar_url?: string | null;
  sender_name?: string | null;
  channel?: string | null;
}

const CHANNEL_BADGE = {
  web: { Icon: Bot, badge: 'bg-emerald-500 text-white', label: 'Chatbot' },
  instagram: { Icon: Instagram, badge: 'bg-gradient-to-tr from-[#f58529] via-[#dd2a7b] to-[#8134af] text-white', label: 'Instagram' },
  email: { Icon: Mail, badge: 'bg-sky-500 text-white', label: 'Email' },
  whatsapp: { Icon: MessageCircle, badge: 'bg-[#25D366] text-white', label: 'WhatsApp' },
} as const;

const KIND_ICON = {
  message: { Icon: MessageCircle, cls: 'text-sky-300 bg-sky-500/20', badge: 'bg-sky-500 text-white' },
  mention: { Icon: AtSign, cls: 'text-amber-300 bg-amber-500/20', badge: 'bg-amber-500 text-zinc-950' },
  chat: { Icon: UserCheck, cls: 'text-emerald-300 bg-emerald-500/20', badge: 'bg-emerald-500 text-white' },
  ticket: { Icon: Ticket, cls: 'text-violet-300 bg-violet-500/20', badge: 'bg-violet-500 text-white' },
  overdue: { Icon: Clock, cls: 'text-rose-300 bg-rose-500/20', badge: 'bg-rose-500 text-white' },
} as const;

const AVATAR_TINTS = [
  'bg-sky-500/25 text-sky-200 ios-notif-av-sky',
  'bg-emerald-500/25 text-emerald-200 ios-notif-av-emerald',
  'bg-violet-500/25 text-violet-200 ios-notif-av-violet',
  'bg-amber-500/25 text-amber-200 ios-notif-av-amber',
  'bg-rose-500/25 text-rose-200 ios-notif-av-rose',
  'bg-indigo-500/25 text-indigo-200 ios-notif-av-indigo',
];

function avatarTint(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_TINTS[h % AVATAR_TINTS.length];
}

function getInitials(name: string): string {
  const clean = name.replace(/^New message from\s+/i, '').trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

function NotificationAvatar({ item }: { item: BellItem }) {
  const [imgFailed, setImgFailed] = useState(false);
  const { Icon, cls, badge } = KIND_ICON[item.kind as keyof typeof KIND_ICON] ?? KIND_ICON.message;
  const channelMeta =
    item.kind === 'message' && item.channel
      ? CHANNEL_BADGE[item.channel as keyof typeof CHANNEL_BADGE]
      : undefined;
  const BadgeIcon = channelMeta?.Icon ?? Icon;
  const badgeCls = channelMeta?.badge ?? badge;
  const badgeTitle = channelMeta?.label;
  const showPerson = item.kind !== 'overdue' && Boolean(item.avatar_url || item.sender_name || item.subscriber_id);
  const showImg = showPerson && Boolean(item.avatar_url) && !imgFailed;
  const label = item.sender_name || item.title;

  if (!showPerson) {
    return (
      <span className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${cls}`}>
        <Icon className="w-4 h-4" />
      </span>
    );
  }

  return (
    <span className="relative w-10 h-10 shrink-0 block">
      {showImg ? (
        <img
          src={item.avatar_url!}
          alt={label}
          onError={() => setImgFailed(true)}
          className="w-10 h-10 rounded-full object-cover ring-1 ring-white/[0.12]"
        />
      ) : (
        <span
          className={`w-10 h-10 rounded-full flex items-center justify-center text-[12px] font-semibold ring-1 ring-white/[0.10] ${avatarTint(item.subscriber_id || label)}`}
        >
          {getInitials(label)}
        </span>
      )}
      <span
        title={badgeTitle}
        className={`ios-notif-badge absolute -right-0.5 -bottom-0.5 w-[18px] h-[18px] rounded-full flex items-center justify-center ring-2 ring-[#1c1d22] ${badgeCls}`}
      >
        <BadgeIcon className="w-2.5 h-2.5" />
      </span>
    </span>
  );
}

function timeAgo(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'now';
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
          className={`${panelClass} ios-notif-panel z-50 w-[356px] max-w-[calc(100vw-24px)] rounded-[28px] border border-white/[0.14] bg-[#14151a]/80 backdrop-blur-2xl saturate-150 shadow-[0_24px_60px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.12)] overflow-hidden`}
        >
          <div className="ios-notif-header flex items-center justify-between px-4 pt-3.5 pb-2.5 border-b border-white/[0.07]">
            <span className="ios-notif-title text-[15px] font-semibold tracking-tight text-white">Notifications</span>
            <div className="flex items-center gap-1.5">
              {unread > 0 && (
                <button
                  type="button"
                  onClick={readAll}
                  className="ios-notif-pill px-2.5 py-1 rounded-full text-[11px] font-medium text-zinc-300 bg-white/[0.07] hover:bg-white/[0.13] hover:text-white transition-colors"
                >
                  Mark read
                </button>
              )}
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={clearAll}
                  className="ios-notif-pill px-2.5 py-1 rounded-full text-[11px] font-medium text-zinc-300 bg-white/[0.07] hover:bg-white/[0.13] hover:text-white transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
          <div className="ios-notif-scroll max-h-[430px] overflow-y-auto scroll-quiet px-2.5 pt-2.5 pb-2.5 space-y-2">
            {items.length === 0 ? (
              <div className="ios-notif-card rounded-[20px] border border-white/[0.06] bg-white/[0.04] px-4 py-8 text-center text-xs text-zinc-400">
                You're all caught up.
              </div>
            ) : (
              items.map((n) => (
                <div
                  key={n.id}
                  className={`group relative rounded-[20px] border backdrop-blur-xl transition-all duration-150 ${
                    n.is_read
                      ? 'ios-notif-card border-white/[0.07] bg-white/[0.045] hover:bg-white/[0.08]'
                      : 'ios-notif-card ios-notif-card-unread border-white/[0.13] bg-white/[0.085] hover:bg-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => openItem(n)}
                    className="w-full text-left p-3 flex items-start gap-3 min-w-0"
                  >
                    <NotificationAvatar item={n} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-start justify-between gap-2">
                        <span
                          className={`ios-notif-item-title text-[13px] leading-snug truncate ${
                            n.is_read ? 'text-zinc-200 font-medium' : 'text-white font-semibold'
                          }`}
                        >
                          {n.title}
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0 mt-0.5 group-hover:opacity-0 group-focus-within:opacity-0 transition-opacity">
                          <span className="ios-notif-meta text-[10.5px] text-zinc-400 whitespace-nowrap">
                            {timeAgo(n.created_at_ms)}
                          </span>
                          {!n.is_read && <span className="w-2 h-2 rounded-full bg-[#0a84ff] shrink-0" />}
                        </span>
                      </span>
                      {n.body && (
                        <span className="ios-notif-body block text-[12px] leading-snug text-zinc-300/80 line-clamp-2 mt-0.5 pr-1">
                          {n.body}
                        </span>
                      )}
                      {showProjectName && n.project_name && (
                        <span className="ios-notif-meta block text-[10.5px] text-zinc-500 mt-1">{n.project_name}</span>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeItem(n);
                    }}
                    aria-label="Remove notification"
                    title="Remove notification"
                    className="ios-notif-close absolute right-2.5 top-2.5 w-6 h-6 rounded-full flex items-center justify-center text-zinc-300 hover:text-white bg-white/[0.12] hover:bg-white/[0.22] backdrop-blur-md opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
