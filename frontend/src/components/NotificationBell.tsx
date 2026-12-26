import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRightLeft, AtSign, Bell, Bot, Clock, Instagram, Mail, MessageCircle, Send, Ticket, UserCheck, X } from 'lucide-react';
import { api } from '../api';
import { inboxView } from '../inboxNotify';
import { EmptyState } from './EmptyState';
import { ChannelDot, type ChannelId } from './ChannelDot';
import { BellCount, RingingBell, type BellHandle } from './RingingBell';
import { MobileBottomSheet } from './MobileBottomSheet';
import OverlayScrollbar from './OverlayScrollbar';
import { SwipeToRemove } from './SwipeToRemove';
import { smallPhoto } from '../smallPhoto';
import { Switch } from './SettingsUi';

export const NOTIFICATIONS_REFRESH_EVENT = 'ha:notifications-refresh';
/** Rings the bell this moment, together with the sound; the new entry is loaded a bit later. */
export const BELL_RING_EVENT = 'ha:bell-ring';

const SWIPE_HINT_KEY = 'instaflow.swipeHintSeen';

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
  telegram: { Icon: Send, badge: 'bg-[#2AABEE] text-white', label: 'Telegram' },
} as const;

const KIND_ICON = {
  message: { Icon: MessageCircle, cls: 'text-sky-300 bg-sky-500/20', badge: 'bg-sky-500 text-white' },
  mention: { Icon: AtSign, cls: 'text-amber-300 bg-amber-500/20', badge: 'bg-amber-500 text-zinc-950' },
  chat: { Icon: UserCheck, cls: 'text-emerald-300 bg-emerald-500/20', badge: 'bg-emerald-500 text-white' },
  ticket: { Icon: Ticket, cls: 'text-violet-300 bg-violet-500/20', badge: 'bg-violet-500 text-white' },
  handover: { Icon: ArrowRightLeft, cls: 'text-emerald-300 bg-emerald-500/20', badge: 'bg-emerald-500 text-white' },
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
  const { Icon, cls, badge } =
    KIND_ICON[
      (item.kind.startsWith('handover') ? 'handover' : item.kind === 'team_tickets' ? 'ticket' : item.kind) as keyof typeof KIND_ICON
    ] ?? KIND_ICON.message;
  const channelMeta =
    item.kind === 'message' && item.channel
      ? CHANNEL_BADGE[item.channel as keyof typeof CHANNEL_BADGE]
      : undefined;
  const BadgeIcon = channelMeta?.Icon ?? Icon;
  const badgeCls = channelMeta?.badge ?? badge;
  const badgeTitle = channelMeta?.label;
  const showPerson = item.kind !== 'overdue' && item.kind !== 'team_tickets' && Boolean(item.avatar_url || item.sender_name || item.subscriber_id);
  const showImg = showPerson && Boolean(item.avatar_url) && !imgFailed;
  const label = item.sender_name || item.title;

  if (!showPerson) {
    return (
      <span className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${cls}`}>
        <Icon className="w-4 h-4" />
      </span>
    );
  }

  return (
    <span className="relative w-9 h-9 shrink-0 block">
      {showImg ? (
        <img
          src={smallPhoto(item.avatar_url!)}
          alt={label}
          onError={() => setImgFailed(true)}
          className="w-9 h-9 rounded-full object-cover ring-1 ring-white/[0.12]"
        />
      ) : (
        <span
          className={`w-9 h-9 rounded-full flex items-center justify-center text-[11px] font-semibold ring-1 ring-white/[0.10] ${avatarTint(item.subscriber_id || label)}`}
        >
          {getInitials(label)}
        </span>
      )}
      {channelMeta ? (
        // Same channel mark as the Inbox chat list.
        <ChannelDot channel={item.channel as ChannelId} />
      ) : (
        <span
          title={badgeTitle}
          className={`ios-notif-badge absolute -right-0.5 -bottom-0.5 w-4 h-4 rounded-full flex items-center justify-center ring-2 ring-[#1a1a1d] ${badgeCls}`}
        >
          <BadgeIcon className="w-2.5 h-2.5" />
        </span>
      )}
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
  projectId,
  projectName,
  manyProjects,
  allProjects,
  onAllProjects,
  label,
  folded = false,
  sheet = false,
  onOpen,
  onUnreadMessages,
}: {
  /** Where the panel sits (not used with `sheet`). */
  panelClass?: string;
  /** Phones: open as a sheet from the bottom, like the other menus there. */
  sheet?: boolean;
  buttonClass: string;
  /** The selected project: the dot on Inbox counts only its messages. */
  projectId: number | null;
  projectName?: string;
  /** Two or more projects: entries say which one, and the bell can be limited to the selected one. */
  manyProjects: boolean;
  allProjects: boolean;
  onAllProjects: (all: boolean) => void;
  label?: string;
  /** The sidebar is closed: the name is hidden, and the count sits on the bell. */
  folded?: boolean;
  /** Unread customer messages in the selected project. */
  onUnreadMessages?: (count: number) => void;
  onOpen: (projectId: number, subscriberId: string, kind: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // Opens and closes like the Knowledge page's Q&A card: height and fade on one 300ms iOS
  // curve. The panel is added on first open and then kept, so closing can animate too.
  const [everOpened, setEverOpened] = useState(false);
  const [shown, setShown] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (open && !everOpened) {
      setEverOpened(true);
      return;
    }
    if (open !== shown) {
      // Paint the closed state once so the first open animates instead of popping in.
      void panelRef.current?.offsetHeight;
      setShown(open);
    }
  }, [open, everOpened, shown]);
  const [items, setItems] = useState<BellItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [removingIds, setRemovingIds] = useState<number[]>([]);
  const [clearing, setClearing] = useState(false);
  // Phones: the card swiped aside right now, and whether to show once that cards can be swiped.
  const [swipedId, setSwipedId] = useState<number | null>(null);
  const [hint, setHint] = useState(false);
  const hasItems = items.length > 0;
  useEffect(() => {
    setSwipedId(null);
    if (!sheet || !open || !hasItems || localStorage.getItem(SWIPE_HINT_KEY)) return setHint(false);
    localStorage.setItem(SWIPE_HINT_KEY, '1');
    setHint(true);
  }, [sheet, open, hasItems]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const timersRef = useRef<number[]>([]);
  const onUnreadMessagesRef = useRef(onUnreadMessages);
  onUnreadMessagesRef.current = onUnreadMessages;

  useEffect(() => {
    return () => {
      timersRef.current.forEach((t) => window.clearTimeout(t));
      timersRef.current = [];
    };
  }, []);

  const bellRef = useRef<BellHandle | null>(null);
  /** The newest unread entry seen so far; null until the first load, which never rings. */
  const newestRef = useRef<number | null>(null);
  const rangAtRef = useRef(0);
  const missedRef = useRef(false);

  const ring = useCallback(() => {
    // Nobody sees it in a tab at the back: ring once when they return.
    if (document.hidden) {
      missedRef.current = true;
      return;
    }
    missedRef.current = false;
    rangAtRef.current = Date.now();
    bellRef.current?.ring();
  }, []);

  useEffect(() => {
    const back = () => {
      if (!document.hidden && missedRef.current) ring();
    };
    window.addEventListener(BELL_RING_EVENT, ring);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener(BELL_RING_EVENT, ring);
      document.removeEventListener('visibilitychange', back);
    };
  }, [ring]);

  // Which project the bell is limited to (null: every project).
  const only = manyProjects && !allProjects ? projectId : null;
  const onlyQuery = only === null ? '' : `?project_id=${only}`;
  const askedRef = useRef(0);

  const load = useCallback(async () => {
    const asked = ++askedRef.current;
    const query = new URLSearchParams();
    if (only !== null) query.set('project_id', String(only));
    if (projectId !== null) query.set('current', String(projectId));
    const res = await api(`/api/notifications?${query}`);
    if (!res.ok) return;
    const data = (await res.json()) as { unread: number; unread_messages: number; items: BellItem[] };
    if (asked !== askedRef.current) return; // an older answer, maybe for another project
    setItems(data.items);
    setUnread(data.unread);
    onUnreadMessagesRef.current?.(data.unread_messages);
    // By time, not by count: another message in the same chat only refreshes its entry.
    // The chat that is open in front of you is no news.
    const reading = document.hasFocus() ? inboxView.activeSubId : null;
    const newest = Math.max(
      0,
      ...data.items.filter((n) => !n.is_read && n.subscriber_id !== reading).map((n) => n.created_at_ms),
    );
    const isNews = newestRef.current !== null && newest > newestRef.current;
    newestRef.current = Math.max(newestRef.current ?? 0, newest);
    if (isNews && Date.now() - rangAtRef.current > 4000) ring();
  }, [ring, only, projectId]);

  useEffect(() => {
    // Another project or the switch: what was already there isn't news, so it doesn't ring.
    newestRef.current = null;
    if (only !== null) setItems((cur) => cur.filter((n) => n.project_id === only));
    void load();
    // News arrives live (live.ts); this is only a safety net.
    const timer = window.setInterval(() => void load(), 60_000);
    const refresh = () => void load();
    window.addEventListener('focus', refresh);
    window.addEventListener(NOTIFICATIONS_REFRESH_EVENT, refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(NOTIFICATIONS_REFRESH_EVENT, refresh);
    };
  }, [load, only]);

  useEffect(() => {
    if (!open || sheet) return; // the sheet closes itself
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
  }, [open, sheet]);

  // The panel stays on the page while closed: its empty card starts afresh each time it opens.
  const [openings, setOpenings] = useState(0);
  useEffect(() => {
    if (open) setOpenings((n) => n + 1);
  }, [open]);

  const openItem = (n: BellItem) => {
    setOpen(false);
    if (!n.is_read) {
      setItems((cur) => cur.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
      setUnread((u) => Math.max(0, u - 1));
      void api(`/api/notifications/${n.id}/read`, { method: 'POST' });
    }
    onOpen(n.project_id, n.subscriber_id, n.kind);
  };

  const readAll = () => {
    setItems((cur) => cur.map((x) => ({ ...x, is_read: true })));
    setUnread(0);
    onUnreadMessagesRef.current?.(0);
    void api(`/api/notifications/read-all${onlyQuery}`, { method: 'POST' });
  };

  const removeItem = (n: BellItem) => {
    if (clearing || removingIds.includes(n.id)) return;
    setRemovingIds((cur) => [...cur, n.id]);
    if (!n.is_read) {
      setUnread((u) => Math.max(0, u - 1));
    }
    void api(`/api/notifications/${n.id}`, { method: 'DELETE' });
    const t = window.setTimeout(() => {
      setItems((cur) => {
        const next = cur.filter((x) => x.id !== n.id);
        onUnreadMessagesRef.current?.(next.filter((x) => !x.is_read && x.kind === 'message' && x.project_id === projectId).length);
        return next;
      });
      setRemovingIds((cur) => cur.filter((id) => id !== n.id));
    }, 280);
    timersRef.current.push(t);
  };

  const clearAll = () => {
    if (clearing || items.length === 0) return;
    setClearing(true);
    setUnread(0);
    onUnreadMessagesRef.current?.(0);
    void api(`/api/notifications${onlyQuery}`, { method: 'DELETE' });
    const maxDelay = Math.min(items.length - 1, 6) * 35;
    const t = window.setTimeout(() => {
      setItems([]);
      setRemovingIds([]);
      setClearing(false);
    }, 260 + maxDelay);
    timersRef.current.push(t);
  };

  const actions = (
    <>
              {unread > 0 && (
                <button
                  type="button"
                  onClick={readAll}
                  className={`ios-notif-pill ${sheet ? 'px-3 h-8 text-[13px]' : 'px-2.5 py-1 text-[11px]'} rounded-full font-medium text-zinc-300 bg-[#222225] border border-white/[0.06] hover:bg-[#2c2c30] hover:text-white transition-colors`}
                >
                  Mark read
                </button>
              )}
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={clearAll}
                  className={`ios-notif-pill ${sheet ? 'px-3 h-8 text-[13px]' : 'px-2.5 py-1 text-[11px]'} rounded-full font-medium text-zinc-300 bg-[#222225] border border-white/[0.06] hover:bg-[#2c2c30] hover:text-white transition-colors`}
                >
                  Clear
                </button>
              )}
    </>
  );

  const scopeRow = manyProjects && (
    <div className={`flex items-center justify-between gap-3 ${sheet ? 'px-4 pb-3 min-h-[44px]' : 'px-4 pt-2.5 pb-1'}`}>
      <span className={`min-w-0 truncate ${sheet ? 'text-[14px]' : 'text-xs'} text-zinc-300`}>
        All projects
        {!allProjects && projectName && <span className="text-zinc-500"> · only {projectName} now</span>}
      </span>
      <Switch small={!sheet} checked={allProjects} onChange={onAllProjects} label="Show notifications from all projects" />
    </div>
  );

  const list = (
    <>
            {items.length === 0 ? (
              <EmptyState key={openings} small icon={Bell} title="You’re all caught up" text={only !== null && projectName ? `Nothing new in ${projectName}.` : 'New messages and mentions show up here.'} />
            ) : (
              items.map((n, idx) => {
                const isRemoving = removingIds.includes(n.id);
                const staggerMs = clearing ? Math.min(idx, 6) * 35 : 0;
                const card = (
                      <div
                        className={`group relative ${!sheet && idx < items.length - 1 ? 'mb-1.5' : ''} rounded-[16px] border transition-colors duration-150 ${
                          (isRemoving && !sheet) || clearing ? 'ios-notif-card-out' : ''
                        } ${
                          n.is_read
                            ? 'ios-notif-card border-[#262629] bg-[#18181b] hover:bg-[#202024]'
                            : 'ios-notif-card ios-notif-card-unread border-white/[0.09] bg-[#1d1d21] hover:bg-[#242429] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]'
                        }`}
                        style={clearing ? { animationDelay: `${staggerMs}ms` } : undefined}
                      >
                        <button
                          type="button"
                          onClick={() => openItem(n)}
                          className="w-full text-left px-2.5 py-2 flex items-center gap-2.5 min-w-0"
                        >
                          <NotificationAvatar item={n} />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-2">
                              <span
                                className={`ios-notif-item-title ${sheet ? 'text-[14px]' : 'text-[12.5px]'} leading-tight truncate ${
                                  n.is_read ? 'text-zinc-200 font-medium' : 'text-white font-semibold'
                                }`}
                              >
                                {n.title}
                              </span>
                              <span className={`flex items-center gap-1.5 shrink-0 ${sheet ? '' : 'group-hover:opacity-0 group-focus-within:opacity-0 transition-opacity'}`}>
                                <span className="ios-notif-meta text-[10px] text-zinc-400 whitespace-nowrap">
                                  {timeAgo(n.created_at_ms)}
                                </span>
                                {!n.is_read && <span className="w-1.5 h-1.5 rounded-full bg-[#0a84ff] shrink-0" />}
                              </span>
                            </span>
                            {n.body && (
                              <span className={`ios-notif-body block leading-tight text-zinc-400 truncate mt-0.5 ${sheet ? 'text-[13px]' : 'text-[11.5px]'} pr-1`}>
                                {n.body}
                              </span>
                            )}
                            {manyProjects && only === null && n.project_name && (
                              <span className="ios-notif-meta block text-[10px] leading-tight text-zinc-500 mt-0.5 truncate">
                                {n.project_name}
                              </span>
                            )}
                          </span>
                        </button>
                        {!sheet && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeItem(n);
                            }}
                            aria-label="Remove notification"
                            title="Remove notification"
                            className="ios-notif-close z-10 pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto absolute right-2 top-2 w-5 h-5 rounded-full flex items-center justify-center text-zinc-300 hover:text-white bg-[#2a2a2e] hover:bg-[#3a3a40] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                );
                return (
                  <div
                    key={n.id}
                    className={`ios-notif-row ${isRemoving ? 'ios-notif-row-out' : ''}`}
                    style={clearing ? { transitionDelay: `${staggerMs}ms` } : undefined}
                  >
                    <div className="ios-notif-row-inner">
                      {sheet ? (
                        <SwipeToRemove
                          open={swipedId === n.id}
                          onOpenChange={(next) => setSwipedId(next ? n.id : null)}
                          onRemove={() => removeItem(n)}
                          removing={isRemoving}
                          hint={hint && idx === 0}
                          className={idx < items.length - 1 ? 'mb-1.5' : ''}
                        >
                          {card}
                        </SwipeToRemove>
                      ) : (
                        card
                      )}
                    </div>
                  </div>
                );
              })
            )}
    </>
  );

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) {
            bellRef.current?.ring(true);
            void load();
          }
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={unread ? `Notifications (${unread} unread)` : 'Notifications'}
        title="Notifications"
        className={`${buttonClass} relative ${open ? 'bg-white/[0.08]' : ''} ${open || unread > 0 ? 'nb-lit' : ''}`}
      >
        <RingingBell ref={bellRef} count={unread} active={open} hideCount={Boolean(label) && !folded} />
        {label && <span className="side-word text-sm whitespace-nowrap">{label}</span>}
        {label && !folded && <BellCount count={unread} inRow />}
      </button>

      {sheet && (
        <MobileBottomSheet
          open={open}
          onClose={() => setOpen(false)}
          label="Notifications"
          header={
            <div className="relative flex items-center gap-2 px-4 pt-1 pb-2.5">
              <span className="flex-1 text-[17px] font-semibold text-white">Notifications</span>
              {actions}
              <button
                type="button"
                aria-label="Close"
                onClick={() => setOpen(false)}
                className="w-8 h-8 rounded-full bg-white/[0.08] flex items-center justify-center text-zinc-300 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          }
        >
          {scopeRow}
          <div className="px-2">{list}</div>
        </MobileBottomSheet>
      )}

      {!sheet && everOpened && (
        <div
          ref={panelRef}
          role="menu"
          aria-hidden={!open}
          style={{ transitionTimingFunction: 'var(--glide)' }}
          className={`${panelClass} ios-notif-panel z-50 w-[356px] max-w-[calc(100vw-24px)] rounded-[24px] border border-[#262629] bg-[#141416]/95 backdrop-blur-2xl shadow-[0_24px_60px_rgba(0,0,0,0.72),inset_0_1px_0_rgba(255,255,255,0.06)] overflow-hidden transition-opacity duration-300 motion-reduce:transition-none ${
            shown ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div
            style={{ transitionTimingFunction: 'var(--fold)' }}
            className={`grid transition-[grid-template-rows] duration-300 motion-reduce:transition-none ${
              shown ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
            }`}
          >
          <div className="min-h-0 overflow-hidden">
          <div className="ios-notif-header flex items-center justify-between px-4 pt-3.5 pb-2.5 border-b border-[#262629]">
            <span className="ios-notif-title text-[15px] font-semibold tracking-tight text-white">Notifications</span>
            <div className="flex items-center gap-1.5">
              {actions}
            </div>
          </div>
          {scopeRow}
          <div className="ios-notif-scroll max-h-[430px] overflow-y-auto no-scrollbar relative overflow-x-hidden px-2 pt-2 pb-2">
            {list}
          <OverlayScrollbar />
          </div>
          </div>
          </div>
        </div>
      )}
    </div>
  );
}
