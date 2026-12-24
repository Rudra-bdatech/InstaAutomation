import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Calendar, ChevronDown, ChevronLeft, ChevronRight, Download, Loader2, Mail, Search, Trash2, Users, X } from 'lucide-react';
import { downloadFile, TZ_OFFSET_MIN } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { EmptyState } from './EmptyState';
import { useKeptState } from '../reloadMemory';
import { isComingBack, preloadChat } from '../zoomTransition';
import { BoneRows } from './Skeleton';
import { avatarTint } from './LiveInbox';
import { SlidingPill } from './SlidingPill';
import { ChannelLogo, channelId, channelName, type ChannelId } from './ChannelDot';
import { MobileBottomSheet } from './MobileBottomSheet';
import { usePhone } from './SwipeChatRow';
import { PickMark } from './PickMark';
import { ListBlocks, useNearEnd } from './ListBlocks';
import OverlayScrollbar from './OverlayScrollbar';
import { InstagramGlyph, TelegramGlyph, WhatsAppGlyph } from './brandIcons';
import { SideList, type SideRow } from './SideList';

export interface ContactItem {
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
  email?: string | null;
  phone?: string | null;
  channel?: string;
  profile_pic_url?: string | null;
  status: string;
  stage: string;
  created_at: string;
}

type DateMode = 'all' | 'today' | 'last7' | 'this_month' | 'this_year' | 'day' | 'month' | 'year';
type PickerTab = 'day' | 'month' | 'year';

interface DateFilterState {
  mode: DateMode;
  year: number;
  month: number; // 0-11
  day: number; // 1-31
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function parseDate(iso: string): Date | null {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatContactDate(iso: string): string {
  const d = parseDate(iso);
  if (!d) return '';
  const now = new Date();
  const base = `${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

function matchesDateFilter(iso: string, f: DateFilterState): boolean {
  if (f.mode === 'all') return true;
  const d = parseDate(iso);
  if (!d) return false;
  const now = new Date();
  if (f.mode === 'today') {
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  }
  if (f.mode === 'last7') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
    return d.getTime() >= start && d.getTime() <= now.getTime() + 86_400_000;
  }
  if (f.mode === 'this_month') {
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  }
  if (f.mode === 'this_year') {
    return d.getFullYear() === now.getFullYear();
  }
  if (f.mode === 'day') {
    return d.getFullYear() === f.year && d.getMonth() === f.month && d.getDate() === f.day;
  }
  if (f.mode === 'month') {
    return d.getFullYear() === f.year && d.getMonth() === f.month;
  }
  return d.getFullYear() === f.year;
}

function dateFilterLabel(f: DateFilterState): string {
  if (f.mode === 'all') return 'All time';
  if (f.mode === 'today') return 'Today';
  if (f.mode === 'last7') return 'Last 7 days';
  if (f.mode === 'this_month') return 'This month';
  if (f.mode === 'this_year') return 'This year';
  if (f.mode === 'day') return `${f.day} ${MONTH_SHORT[f.month]} ${f.year}`;
  if (f.mode === 'month') return `${MONTH_SHORT[f.month]} ${f.year}`;
  return String(f.year);
}

const channelOf = (c: { channel?: string }) => channelId(c.channel);

function displayName(c: ContactItem): string {
  if (c.first_name) return c.first_name;
  if (c.username) return `@${c.username}`;
  const from = channelOf(c);
  return from === 'web' ? 'Website visitor' : from === 'email' ? 'Email contact' : `${channelName(from)} user`;
}

/** The second line: something a person recognises, never an internal ID. */
function detail(c: ContactItem): string {
  if (c.email) return c.email;
  if (c.username && c.first_name) return `@${c.username}`;
  if (c.phone) return c.phone;
  return channelOf(c) === 'web' ? 'Anonymous visitor' : 'No email yet';
}

function ContactPic({ url }: { url?: string | null }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken) return null;
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="absolute inset-0 w-full h-full rounded-full object-cover"
    />
  );
}

function initials(name: string): string {
  const words = name.replace(/^@/, '').split(/[\s._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

const PAGE = 100; // rows added at a time while scrolling
const DELETE_BATCH = 50; // the server's limit per request
const LEAVE_MS = 360; // matches .contact-row in index.css

const people = (n: number) => `${n.toLocaleString()} contact${n === 1 ? '' : 's'}`;

/** One contact. Drawn again only when something in it changes: there can be thousands. */
const ContactRow = memo(function ContactRow({
  c,
  selecting,
  on,
  leaving,
  busy,
  onPress,
}: {
  c: ContactItem;
  selecting: boolean;
  on: boolean;
  leaving: boolean;
  busy: boolean;
  onPress: (subscriberId: string) => void;
}) {
  const name = displayName(c);
  const addedDate = formatContactDate(c.created_at);
  return (
    <div
      role="listitem"
      data-zoom-id={`c:${c.subscriber_id}`}
      data-leaving={leaving}
      className="contact-row"
    >
      <button
        type="button"
        role={selecting ? 'checkbox' : undefined}
        aria-checked={selecting ? on : undefined}
        disabled={busy}
        onPointerDown={(e) => {
          if (!selecting && e.button === 0) preloadChat(c.subscriber_id);
        }}
        onClick={() => onPress(c.subscriber_id)}
        className={`group min-h-0 overflow-hidden w-full flex items-center gap-3 px-4 text-left transition-colors ${
          selecting && on
            ? 'bg-[#0a84ff]/[0.09]'
            : 'hover:bg-white/[0.04] active:bg-white/[0.06]'
        }`}
      >
        <span className="pick-slot">
          <PickMark on={on} />
        </span>
        <span
          data-vt="face"
          className={`relative my-3 w-9 h-9 rounded-full border flex items-center justify-center text-[13px] font-semibold shrink-0 ${avatarTint(c.subscriber_id)}`}
        >
          {initials(name)}
          <ContactPic url={c.profile_pic_url} />
        </span>
        <span className="contact-words min-w-0 flex-1">
          <span data-vt="name" className="block w-fit max-w-full text-sm leading-[1.5] font-semibold tracking-tight text-white truncate">{name}</span>
          <span className="block text-xs text-zinc-500 truncate">{detail(c)}</span>
        </span>
        {c.status !== 'active' && (
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-300 capitalize shrink-0">
            {c.status}
          </span>
        )}
        <span className="hidden sm:inline text-xs text-zinc-500 capitalize shrink-0 w-16 text-right">
          {c.stage}
        </span>
        {addedDate && (
          <span className="hidden md:inline text-[11.5px] text-zinc-500 tabular-nums shrink-0 w-20 text-right">
            {addedDate}
          </span>
        )}
        <ChannelLogo channel={channelOf(c)} className="w-6 justify-center" />
        <ChevronRight
          className={`w-4 h-4 text-zinc-600 group-hover:text-zinc-400 shrink-0 transition-opacity ${selecting ? 'opacity-0' : ''}`}
        />
      </button>
    </div>
  );
});

/** How each channel looks in the card on the left. */
const CHANNEL_LOOK: Record<ChannelId, Pick<SideRow<ChannelId>, 'icon' | 'tint'>> = {
  all: { icon: Users, tint: 'bg-violet-500/15 text-violet-300' },
  web: { icon: Bot, tint: 'bg-emerald-500/15 text-emerald-300' },
  instagram: { icon: InstagramGlyph, tint: 'bg-pink-500/15 text-pink-300' },
  email: { icon: Mail, tint: 'bg-sky-500/15 text-sky-300' },
  whatsapp: { icon: WhatsAppGlyph, tint: 'bg-emerald-500/15 text-emerald-300' },
  telegram: { icon: TelegramGlyph, tint: 'bg-sky-500/15 text-sky-300' },
};

const contactId = (c: ContactItem) => c.subscriber_id;

/** What was on screen when a chat was opened, for coming back from it. */
let left: { projectId: number | null; channel: ChannelId; date: DateFilterState; rows: number } | null = null;

/** Everyone who chatted with the project, Apple Contacts style. Clicking opens their chat. */
export function ContactsPage({
  contacts,
  loading,
  search,
  onSearch,
  onOpen,
  projectId,
  onDeleted,
}: {
  projectId: number | null;
  onDeleted: (subscriberIds: string[]) => void;
  contacts: ContactItem[];
  /** Not known yet whether there are any. */
  loading: boolean;
  search: string;
  onSearch: (q: string) => void;
  onOpen: (subscriberId: string) => void;
}) {
  const now = useMemo(() => new Date(), []);
  const [was] = useState(() => (isComingBack() && left?.projectId === projectId ? left : null));
  const [channel, setChannel] = useKeptState<ChannelId>('contacts.channel', was?.channel ?? 'all');
  const [exporting, setExporting] = useState(false);
  const [dateFilter, setDateFilter] = useKeptState<DateFilterState>(
    'contacts.date',
    was?.date ?? { mode: 'all', year: now.getFullYear(), month: now.getMonth(), day: now.getDate() },
  );
  const [dateOpen, setDateOpen] = useState(false);
  const [pickerTab, setPickerTab] = useState<PickerTab>('day');
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth());
  const dateRef = useRef<HTMLDivElement | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [deleteError, setDeleteError] = useState('');
  const mounted = useRef(true);
  const phone = usePhone();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const stopSelecting = () => {
    setSelecting(false);
    setPicked(new Set());
  };

  useEffect(() => {
    if (!selecting || confirming || progress || dateOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stopSelecting();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selecting, confirming, progress, dateOpen]);

  useEffect(() => {
    if (!dateOpen || phone) return; // on phones it's a sheet, which closes itself
    const onDown = (e: MouseEvent) => {
      if (dateRef.current && !dateRef.current.contains(e.target as Node)) setDateOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDateOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [dateOpen, phone]);

  const availableYears = useMemo(() => {
    const yrs = new Set<number>([now.getFullYear()]);
    for (const c of contacts) {
      const d = parseDate(c.created_at);
      if (d) yrs.add(d.getFullYear());
    }
    return Array.from(yrs).sort((a, b) => b - a);
  }, [contacts, now]);

  const daysInViewMonth = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1).getDay();
    const total = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: (number | null)[] = Array.from({ length: firstDay }, () => null);
    for (let d = 1; d <= total; d++) cells.push(d);
    return cells;
  }, [viewYear, viewMonth]);

  const exportCsv = async () => {
    setExporting(true);
    const params = new URLSearchParams({ q: search, channel, tz_offset_min: String(TZ_OFFSET_MIN) });
    const error = await downloadFile(`/api/exports/contacts.csv?${params}`);
    setExporting(false);
    if (error) window.alert(error);
  };
  const dateMatched = useMemo(
    () => contacts.filter((c) => matchesDateFilter(c.created_at, dateFilter)),
    [contacts, dateFilter],
  );
  const counts = {
    all: dateMatched.length,
    web: 0,
    instagram: 0,
    email: 0,
    whatsapp: 0,
    telegram: 0,
  };
  for (const c of dateMatched) counts[channelOf(c)] += 1;
  const shown = useMemo(
    () => (channel === 'all' ? dateMatched : dateMatched.filter((c) => channelOf(c) === channel)),
    [dateMatched, channel],
  );
  // The first 100, and 100 more each time the end comes near. Another list starts over.
  const list = JSON.stringify([projectId, channel, dateFilter, search]);
  const [grown, setGrown] = useKeptState('contacts.rows', { list, rows: was?.rows ?? PAGE });
  const rows = grown.list === list ? grown.rows : PAGE;
  const drawn = useMemo(() => shown.slice(0, rows), [shown, rows]);
  // Another list starts at its top.
  const scrollRef = useRef<HTMLDivElement>(null);
  const shownList = useRef(list);
  useEffect(() => {
    if (shownList.current === list) return;
    shownList.current = list;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [list]);
  const endRef = useNearEnd<HTMLDivElement>(() => setGrown({ list, rows: rows + PAGE }), shown.length > rows, drawn);
  // Only what the search and filters show right now can be deleted, never a hidden pick.
  const chosen = shown.filter((c) => picked.has(c.subscriber_id));
  const allChosen = shown.length > 0 && chosen.length === shown.length;
  const blockedChosen = chosen.filter((c) => c.status === 'blocked').length;
  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const pressRef = useRef<(id: string) => void>(() => undefined);
  pressRef.current = (id) => {
    if (selecting) {
      toggle(id);
      return;
    }
    left = { projectId, channel, date: dateFilter, rows };
    onOpen(id);
  };
  const onPress = useCallback((id: string) => pressRef.current(id), []);
  const toggleAll = () => setPicked(allChosen ? new Set() : new Set(shown.map((c) => c.subscriber_id)));

  const deleteChosen = async () => {
    const ids = chosen.map((c) => c.subscriber_id);
    setConfirming(false);
    setDeleteError('');
    setProgress({ done: 0, total: ids.length });
    const gone: string[] = [];
    let error = '';
    for (let i = 0; i < ids.length && !error; i += DELETE_BATCH) {
      const batch = ids.slice(i, i + DELETE_BATCH);
      try {
        // Not api(): the project must stay the one these contacts are from, even if it's switched.
        const res = await fetch('/api/contacts/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Project-Id': String(projectId) },
          body: JSON.stringify({ subscriber_ids: batch }),
        });
        if (!res.ok) throw new Error();
        gone.push(...batch);
      } catch {
        error = `Deleted ${gone.length.toLocaleString()} of ${people(ids.length)}, then something went wrong. Try again.`;
      }
      if (!mounted.current) return;
      setLeaving(new Set(gone));
      setProgress({ done: gone.length, total: ids.length });
    }
    await new Promise((r) => window.setTimeout(r, LEAVE_MS));
    if (!mounted.current) return;
    onDeleted(gone);
    setLeaving(new Set());
    setProgress(null);
    setDeleteError(error);
    if (!error) stopSelecting();
  };
  const isDateActive = dateFilter.mode !== 'all';
  const resetDate = () => {
    setDateFilter({ mode: 'all', year: now.getFullYear(), month: now.getMonth(), day: now.getDate() });
    setDateOpen(false);
  };
  const stepMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };
  const filters: { id: ChannelId; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'web', label: 'Chatbot' },
    { id: 'instagram', label: 'Instagram' },
    ...(['email', 'whatsapp', 'telegram'] as const)
      .filter((id) => counts[id] > 0 || channel === id)
      .map((id) => ({ id, label: channelName(id) })),
  ];

  // Phones: a round calendar button, with the period beside it only when one is chosen.
  const showDate = !phone || isDateActive;
  const searchBox = (
        <label className="relative block w-full md:w-72 md:min-w-0 md:shrink">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id="contacts-search"
            name="contacts-search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search"
            aria-label="Search name, @username or email"
            className="w-full h-9 max-md:h-[34px] rounded-full bg-white/[0.06] border border-white/[0.06] pl-9 pr-3 text-base max-md:placeholder:text-[14px] md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.18] transition-colors"
          />
        </label>
  );
  const exportButton = (
        <button
          type="button"
          onClick={() => void exportCsv()}
          disabled={exporting}
          title="Download the contacts shown (search and channel apply) as a CSV file for Excel"
          className="apple-press inline-flex items-center gap-1.5 h-9 md:px-3.5 max-md:w-[34px] max-md:h-[34px] max-md:justify-center rounded-full text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 hover:text-white disabled:opacity-50 shrink-0"
        >
          {exporting ? <Loader2 className="w-3.5 h-3.5 max-md:w-4 max-md:h-4 animate-spin" /> : <Download className="w-3.5 h-3.5 max-md:w-4 max-md:h-4" />}
          <span className="max-md:sr-only">Export</span>
        </button>
  );
  const channelTabs = (
        <div className="relative flex w-full md:inline-flex md:w-auto rounded-full bg-white/[0.05] border border-white/[0.06] p-0.5" role="tablist">
          <SlidingPill activeKey={channel} className="bg-white/[0.13] shadow-sm" />
          {filters.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={channel === f.id}
              onClick={() => setChannel(f.id)}
              data-active={channel === f.id}
              className={`apple-press relative z-10 flex-1 md:flex-none whitespace-nowrap px-1.5 md:px-3.5 py-1.5 rounded-full text-[12.5px] md:text-[13px] transition-colors ${
                channel === f.id ? 'text-white font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {phone && f.id !== 'all' ? <ChannelLogo channel={f.id} className="align-[-2px]" /> : f.label}
              <span className={`ml-1 md:ml-1.5 tabular-nums ${channel === f.id ? 'text-zinc-300' : 'text-zinc-500'}`}>
                {counts[f.id]}
              </span>
            </button>
          ))}
        </div>
  );
  const calendar = (
    <>
              {/* iOS UIDatePicker header */}
              <div className="flex items-center justify-between mb-3">
                <button
                  type="button"
                  onClick={() => setPickerTab((t) => (t === 'day' ? 'month' : t === 'month' ? 'year' : 'day'))}
                  className="ios-date-heading inline-flex items-center gap-1 text-[15px] font-semibold tracking-[-0.02em] text-white hover:opacity-80 transition-opacity"
                >
                  <span>
                    {pickerTab === 'day'
                      ? `${MONTH_LONG[viewMonth]} ${viewYear}`
                      : pickerTab === 'month'
                        ? String(viewYear)
                        : 'Select Year'}
                  </span>
                  <ChevronRight
                    className={`w-4 h-4 text-[#0a84ff] transition-transform duration-150 ${
                      pickerTab !== 'day' ? 'rotate-90' : ''
                    }`}
                  />
                </button>
                {pickerTab !== 'year' ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={pickerTab === 'day' ? 'Previous month' : 'Previous year'}
                      onClick={() => (pickerTab === 'day' ? stepMonth(-1) : setViewYear((y) => y - 1))}
                      className="ios-date-nav w-7 h-7 rounded-full flex items-center justify-center text-[#0a84ff] hover:bg-white/[0.08] transition-colors"
                    >
                      <ChevronLeft className="w-[18px] h-[18px]" strokeWidth={2.2} />
                    </button>
                    <button
                      type="button"
                      aria-label={pickerTab === 'day' ? 'Next month' : 'Next year'}
                      onClick={() => (pickerTab === 'day' ? stepMonth(1) : setViewYear((y) => y + 1))}
                      className="ios-date-nav w-7 h-7 rounded-full flex items-center justify-center text-[#0a84ff] hover:bg-white/[0.08] transition-colors"
                    >
                      <ChevronRight className="w-[18px] h-[18px]" strokeWidth={2.2} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPickerTab('day')}
                    className="text-[13px] font-medium text-[#0a84ff] hover:opacity-80 transition-opacity"
                  >
                    Done
                  </button>
                )}
              </div>

              {pickerTab === 'day' && (
                <div className="grid grid-cols-7 gap-y-1 text-center">
                  {['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((w) => (
                    <span
                      key={w}
                      className="text-[10px] font-semibold tracking-wide text-zinc-500 pb-1.5"
                    >
                      {w}
                    </span>
                  ))}
                  {daysInViewMonth.map((d, idx) => {
                    if (d === null) return <span key={`e-${idx}`} />;
                    const isSelected =
                      dateFilter.mode === 'day' &&
                      dateFilter.year === viewYear &&
                      dateFilter.month === viewMonth &&
                      dateFilter.day === d;
                    const isToday =
                      now.getFullYear() === viewYear && now.getMonth() === viewMonth && now.getDate() === d;
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          setDateFilter({ mode: 'day', year: viewYear, month: viewMonth, day: d });
                          setDateOpen(false);
                        }}
                        className={`mx-auto w-9 h-9 rounded-full text-[15px] tabular-nums transition-colors ${
                          isSelected
                            ? 'bg-[#0a84ff]/20 text-[#0a84ff] font-semibold'
                            : isToday
                              ? 'text-[#0a84ff] font-medium hover:bg-[#0a84ff]/12'
                              : 'ios-date-cell text-zinc-100 hover:bg-white/[0.08]'
                        }`}
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              )}

              {pickerTab === 'month' && (
                <div className="grid grid-cols-3 gap-1.5 py-1">
                  {MONTH_SHORT.map((m, idx) => {
                    const active = dateFilter.mode === 'month' && dateFilter.year === viewYear && dateFilter.month === idx;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setDateFilter({ mode: 'month', year: viewYear, month: idx, day: 1 });
                          setDateOpen(false);
                        }}
                        className={`py-2.5 rounded-[10px] text-[13px] font-medium transition-colors ${
                          active
                            ? 'bg-[#0a84ff]/20 text-[#0a84ff] font-semibold'
                            : 'ios-date-cell-box bg-[#1c1c1f] text-zinc-200 hover:bg-[#27272b]'
                        }`}
                      >
                        {m}
                      </button>
                    );
                  })}
                </div>
              )}

              {pickerTab === 'year' && (
                <div className="grid grid-cols-3 gap-1.5 py-1">
                  {availableYears.map((yr) => {
                    const active = dateFilter.mode === 'year' && dateFilter.year === yr;
                    return (
                      <button
                        key={yr}
                        type="button"
                        onClick={() => {
                          setDateFilter({ mode: 'year', year: yr, month: 0, day: 1 });
                          setDateOpen(false);
                        }}
                        className={`py-2.5 rounded-[10px] text-[14px] font-medium tabular-nums transition-colors ${
                          active
                            ? 'bg-[#0a84ff]/20 text-[#0a84ff] font-semibold'
                            : 'ios-date-cell-box bg-[#1c1c1f] text-zinc-200 hover:bg-[#27272b]'
                        }`}
                      >
                        {yr}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Minimal iOS footer */}
              <div className="ios-date-footer mt-3 pt-2.5 border-t border-[#262629] flex items-center justify-between text-[13px]">
                <button
                  type="button"
                  onClick={resetDate}
                  className={`font-medium transition-opacity hover:opacity-80 ${
                    isDateActive ? 'text-[#0a84ff]' : 'text-zinc-500'
                  }`}
                >
                  All time
                </button>
                {pickerTab === 'month' ? (
                  <button
                    type="button"
                    onClick={() => {
                      setDateFilter({ mode: 'year', year: viewYear, month: 0, day: 1 });
                      setDateOpen(false);
                    }}
                    className="font-medium text-[#0a84ff] hover:opacity-80 transition-opacity"
                  >
                    All {viewYear}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setDateFilter({ mode: 'today', year: now.getFullYear(), month: now.getMonth(), day: now.getDate() });
                      setViewYear(now.getFullYear());
                      setViewMonth(now.getMonth());
                      setDateOpen(false);
                    }}
                    className="font-medium text-[#0a84ff] hover:opacity-80 transition-opacity"
                  >
                    Today
                  </button>
                )}
              </div>
    </>
  );
  const dateButton = (
        <div ref={dateRef} className="relative">
          <button
            type="button"
            onClick={() => setDateOpen((v) => !v)}
            aria-haspopup="dialog"
            aria-expanded={dateOpen}
            aria-label={showDate ? undefined : `Filter by date: ${dateFilterLabel(dateFilter)}`}
            className={`apple-press ios-date-trigger inline-flex items-center gap-1.5 h-9 max-md:h-[34px] rounded-full text-[12.5px] font-medium border transition-colors ${showDate ? 'px-3.5 max-md:px-3' : 'w-[34px] justify-center'} ${
              isDateActive
                ? 'ios-date-trigger-active bg-[#0a84ff]/15 border-[#0a84ff]/40 text-[#5ac8fa]'
                : 'bg-white/[0.05] border-white/[0.07] text-zinc-300 hover:bg-white/[0.09] hover:text-white'
            }`}
          >
            <Calendar className="w-3.5 h-3.5 max-md:w-4 max-md:h-4 shrink-0" />
            {showDate && <span className="whitespace-nowrap">{dateFilterLabel(dateFilter)}</span>}
            {!showDate ? null : isDateActive ? (
              <span
                role="button"
                tabIndex={0}
                aria-label="Clear date filter"
                onClick={(e) => {
                  e.stopPropagation();
                  resetDate();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.stopPropagation();
                    resetDate();
                  }
                }}
                className="ml-0.5 w-4 h-4 rounded-full inline-flex items-center justify-center hover:bg-white/[0.18]"
              >
                <X className="w-3 h-3" />
              </span>
            ) : (
              <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${dateOpen ? 'rotate-180' : ''}`} />
            )}
          </button>
          {phone ? (
            <MobileBottomSheet open={dateOpen} onClose={() => setDateOpen(false)} label="Filter contacts by date">
              <div className="px-3 pb-1">{calendar}</div>
            </MobileBottomSheet>
          ) : (
            dateOpen && (
            <div
              role="dialog"
              aria-label="Filter contacts by date"
              className="ios-date-popover absolute right-0 mt-2 z-40 w-[296px] rounded-[22px] border border-[#262629] bg-[#141416]/95 backdrop-blur-2xl shadow-[0_22px_54px_rgba(0,0,0,0.68),inset_0_1px_0_rgba(255,255,255,0.06)] p-4"
            >
              {calendar}
            </div>
            )
          )}
        </div>
  );
  // One tap starts selecting; the card then opens up into select all, delete and close.
  const pickCard = (
        <div
          className="pick-card inline-flex items-center h-9 max-md:h-[34px] rounded-full border shrink-0"
          data-open={selecting}
        >
          <button
            type="button"
            disabled={shown.length === 0 || progress !== null}
            onClick={() => (selecting ? toggleAll() : setSelecting(true))}
            aria-label={selecting ? (allChosen ? 'Clear selection' : `Select all ${shown.length}`) : 'Select contacts'}
            title={selecting ? undefined : 'Select contacts to delete'}
            className="apple-press inline-flex items-center h-full pl-[8px] pr-[8px] rounded-full text-[12.5px] font-medium text-zinc-200 disabled:opacity-40"
          >
            <PickMark on={!selecting || allChosen} some={selecting && !allChosen && chosen.length > 0} />
            <span className="pick-reveal" data-open={selecting}>
              <span className="whitespace-nowrap tabular-nums">
                <span className="block pl-2">
                  {progress
                    ? `Deleting ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`
                    : chosen.length > 0
                      ? `${chosen.length.toLocaleString()} selected`
                      : 'Select all'}
                </span>
              </span>
            </span>
          </button>
          <span className="pick-reveal" data-open={selecting}>
            <span>
            <span className="flex items-center gap-1 pr-[3px]">
              <button
                type="button"
                disabled={chosen.length === 0 || progress !== null}
                onClick={() => setConfirming(true)}
                aria-label={`Delete ${people(chosen.length)}`}
                title="Delete selected"
                className="apple-press w-7 h-7 rounded-full flex items-center justify-center shrink-0 bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 disabled:opacity-35"
              >
                {progress ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                disabled={progress !== null}
                onClick={stopSelecting}
                aria-label="Stop selecting"
                title="Done"
                className="apple-press w-7 h-7 rounded-full flex items-center justify-center shrink-0 bg-white/[0.08] hover:bg-white/[0.14] text-zinc-300 disabled:opacity-35"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
            </span>
          </span>
        </div>
  );

  return (
    <div className="apple-enter flex-1 min-h-0 flex flex-col gap-3 lg:gap-4">
      {phone ? (
        <>
          <div className="flex items-center gap-2">
            <h2 className="page-title flex-1 min-w-0 truncate text-white">Contacts</h2>
            {/* While selecting, these fold away so the title and the count both fit. */}
            <div className="pick-reveal" data-open={!selecting}>
              <span>
                <span className="flex items-center gap-2">
                  {exportButton}
                  {dateButton}
                </span>
              </span>
            </div>
            {pickCard}
          </div>
          {searchBox}
          {channelTabs}
        </>
      ) : (
        <>
          <header className="flex items-center justify-between gap-4">
            <h2 className="page-title text-white">Contacts</h2>
            <div className="min-w-0 flex items-center justify-end gap-2">
              {searchBox}
              {dateButton}
              {exportButton}
              {pickCard}
            </div>
          </header>
          {/* Wide screens have them in the card on the left. */}
          <div className="lg:hidden">{channelTabs}</div>
        </>
      )}

      {deleteError && (
        <p role="alert" className="apple-enter text-xs text-rose-300 text-right">{deleteError}</p>
      )}
      <ConfirmDialog
        open={confirming}
        title={`Delete ${people(chosen.length)}?`}
        message={`Their chats, files and tickets are deleted too. This can't be undone.${
          blockedChosen > 0
            ? ` ${blockedChosen} of them ${blockedChosen === 1 ? 'is' : 'are'} blocked, and could write to you again.`
            : ''
        }`}
        onConfirm={() => void deleteChosen()}
        onCancel={() => setConfirming(false)}
      />

      {/* Same sizes as General & Setup. */}
      <div className="flex-1 min-h-0 flex gap-5">
      <div className="hidden lg:block w-60 shrink-0 min-h-0 overflow-y-auto no-scrollbar">
        <SideList
          label="Channels"
          groups={[
            {
              title: 'Channels',
              rows: filters.map((f) => ({
                id: f.id,
                title: f.id === 'all' ? 'All contacts' : f.label,
                detail: loading ? undefined : counts[f.id].toLocaleString(),
                ...CHANNEL_LOOK[f.id],
              })),
            },
          ]}
          page={channel}
          onOpen={setChannel}
        />
      </div>
      <div
        ref={scrollRef}
        data-zoom-scroll
        className="contact-list flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain no-scrollbar relative bg-white/[0.04] border border-white/[0.03] rounded-[22px]"
      >
      {loading ? (
        <BoneRows count={8} boxed={false} label="Loading contacts" />
      ) : shown.length === 0 ? (
        <EmptyState
          icon={Users}
          title={isDateActive ? 'No contacts in this period' : search ? 'No contacts match' : 'No contacts yet'}
          text={
            isDateActive
              ? `Nobody matched ${dateFilterLabel(dateFilter)}.`
              : search
                ? 'Try a different name, @username or email.'
                : 'People show up here once they write to you on any channel.'
          }
          action={isDateActive ? { label: 'Show all time', onClick: resetDate } : undefined}
        />
      ) : (
        <div role="list" data-selecting={selecting} className="arrive">
          <ListBlocks
            name="contacts"
            items={drawn}
            idOf={contactId}
            list={list}
            row={(c) => (
              <ContactRow
                key={c.subscriber_id}
                c={c}
                selecting={selecting}
                on={picked.has(c.subscriber_id)}
                leaving={leaving.has(c.subscriber_id)}
                busy={progress !== null}
                onPress={onPress}
              />
            )}
          />
        </div>
      )}
      {shown.length > rows && <div ref={endRef} aria-hidden className="h-px" />}
      {contacts.length >= 5000 && (
        <p className="px-4 py-3 text-xs text-zinc-500 text-center">
          Showing the latest 5,000 contacts. Use search or Export for older ones.
        </p>
      )}
      <OverlayScrollbar keep="contacts" topInset={16} bottomInset={16} />
      </div>
      </div>
    </div>
  );
}
