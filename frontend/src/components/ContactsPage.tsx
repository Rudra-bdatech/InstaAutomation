import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Calendar, ChevronDown, ChevronLeft, ChevronRight, Download, Loader2, Mail, Pencil, Search, Tag, Ticket, Users, X } from 'lucide-react';
import { downloadFile, TZ_OFFSET_MIN } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { ContactTagBar, type TagCount } from './ContactTagBar';
import { DarkSelect } from './DarkSelect';
import { ManageTags } from './ManageTags';
import { Toast } from './Toast';
import { EmptyState } from './EmptyState';
import { useKeptState } from '../reloadMemory';
import { isComingBack, preloadChat } from '../zoomTransition';
import { useStillRows } from '../stillRows';
import { BoneRows } from './Skeleton';
import { avatarTint, formatListTime, tagDot } from './LiveInbox';
import { SlidingPill } from './SlidingPill';
import { ChannelLogo, channelId, channelName, type ChannelId } from './ChannelDot';
import { MobileBottomSheet } from './MobileBottomSheet';
import { usePhone } from './SwipeChatRow';
import { PickCard } from './PickCard';
import { PickMark } from './PickMark';
import { ListBlocks, useNearEnd } from './ListBlocks';
import OverlayScrollbar from './OverlayScrollbar';
import { InstagramGlyph, TelegramGlyph, WhatsAppGlyph } from './brandIcons';
import { SideList, type SideRow } from './SideList';
import { SearchHints } from './SearchHints';

/** Not a tag: tags never start with a space. */
const MANAGE_TAGS = ' manage';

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
  /** When anyone last wrote in the chat. */
  last_message_at?: number | null;
  tags?: string[];
  /** Tickets not resolved or closed yet. */
  active_tickets?: number;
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
const TAG_BATCH = 500; // the same, for tags
const NOTE_MS = 6000;
const LEAVE_MS = 320; // matches .contact-row in index.css

const people = (n: number) => `${n.toLocaleString()} contact${n === 1 ? '' : 's'}`;

const MAX_TAGS = 2; // shown in a row; the rest are counted

/** How many of these contacts have each tag, most used first. */
function countTags(contacts: ContactItem[]): TagCount[] {
  const n = new Map<string, number>();
  for (const c of contacts) for (const t of c.tags ?? []) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** The person's tickets and tags. Phones have room for one of them: a ticket matters more. */
function ContactChips({ tags, tickets, paused }: { tags: string[]; tickets: number; paused: boolean }) {
  if (!tags.length && !tickets) return null;
  const more = tags.length - MAX_TAGS;
  const pill = 'shrink-0 items-center gap-1 px-2 rounded-full text-[10.5px] leading-[18px]';
  return (
    <span className="shrink-0 flex items-center gap-1.5">
      {tags.slice(0, MAX_TAGS).map((tag, i) => (
        <span
          key={tag}
          title={tag}
          className={`${pill} ${tickets || paused || i ? 'hidden md:inline-flex' : 'inline-flex'} max-w-[84px] md:max-w-[120px] bg-white/[0.06] text-zinc-300`}
        >
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tagDot(tag)}`} />
          <span className="truncate">{tag}</span>
        </span>
      ))}
      {more > 0 && (
        <span title={tags.slice(MAX_TAGS).join(', ')} className="hidden md:inline text-[10.5px] tabular-nums text-zinc-500">
          +{more}
        </span>
      )}
      {tickets > 0 && (
        <span
          title={`${tickets} active ${tickets === 1 ? 'ticket' : 'tickets'}`}
          className={`${pill} inline-flex bg-sky-500/15 font-medium text-sky-300 tabular-nums`}
        >
          <Ticket className="w-3 h-3" aria-hidden />
          {tickets}
          <span className="max-md:sr-only">active {tickets === 1 ? 'ticket' : 'tickets'}</span>
        </span>
      )}
    </span>
  );
}

/** One contact. Drawn again only when something in it changes: there can be thousands. */
const ContactRow = memo(function ContactRow({
  c,
  selecting,
  on,
  leaving,
  busy,
  when,
  first,
  onPress,
}: {
  c: ContactItem;
  selecting: boolean;
  on: boolean;
  leaving: boolean;
  busy: boolean;
  /** The date at the end of the row. */
  when: string;
  /** The tag the list is filtered by: always seen, never in the "+2". */
  first: string;
  onPress: (subscriberId: string) => void;
}) {
  const name = displayName(c);
  const tags = c.tags ?? [];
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
          className={`pick-move relative my-3 w-9 h-9 rounded-full border flex items-center justify-center text-[13px] font-semibold shrink-0 ${avatarTint(c.subscriber_id)}`}
        >
          {initials(name)}
          <ContactPic url={c.profile_pic_url} />
        </span>
        <span className="pick-move pick-room min-w-0 flex-1">
          <span data-vt="name" className="block w-fit max-w-full text-sm leading-[1.5] font-semibold tracking-tight text-white truncate">{name}</span>
          <span className="block text-xs text-zinc-500 truncate">{detail(c)}</span>
        </span>
        {c.status !== 'active' && (
          <span className={`text-[11px] px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-300 capitalize shrink-0 ${c.active_tickets ? 'max-md:hidden' : ''}`}>
            {c.status}
          </span>
        )}
        <ContactChips tags={tags.includes(first) ? [first, ...tags.filter((t) => t !== first)] : tags} tickets={c.active_tickets ?? 0} paused={c.status !== 'active'} />
        <span
          title={`${c.last_message_at ? `Last message ${formatContactDate(new Date(c.last_message_at).toISOString())}, a` : 'A'}dded ${formatContactDate(c.created_at)}`}
          className="hidden md:inline text-[11.5px] text-zinc-500 tabular-nums shrink-0 w-24 text-right"
        >
          {when}
        </span>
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

const SEARCH_HINTS = ['Names', 'Email addresses', 'Usernames'];

const contactId = (c: ContactItem) => c.subscriber_id;

/** What was on screen when a chat was opened, for coming back from it. */
let left: { projectId: number | null; channel: ChannelId; tag: string; date: DateFilterState; rows: number } | null = null;

/** Everyone who chatted with the project, Apple Contacts style. Clicking opens their chat. */
export function ContactsPage({
  contacts,
  loading,
  search,
  onSearch,
  onOpen,
  projectId,
  onDeleted,
  onTagged,
  onTagRenamed,
}: {
  projectId: number | null;
  onDeleted: (subscriberIds: string[]) => void;
  /** These contacts got the tag, or lost it. */
  onTagged: (subscriberIds: string[], tag: string, removed: boolean) => void;
  /** Everyone's `from` is now called `to`, or gone. */
  onTagRenamed: (from: string, to: string | null) => void;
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
  const [tag, setTag] = useKeptState('contacts.tag', was?.tag ?? '');
  const [tagging, setTagging] = useState(false);
  const [managingTags, setManagingTags] = useState(false);
  const [note, setNote] = useState<{ text: string; undo?: () => void } | null>(null);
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
  useStillRows(selecting);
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
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  useEffect(() => {
    if (!selecting || confirming || progress || dateOpen) return;
    const onKey = (e: KeyboardEvent) => {
      // Escape first closes an open menu.
      if (e.key === 'Escape' && !document.querySelector('[aria-haspopup][aria-expanded="true"]')) stopSelecting();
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
    const params = new URLSearchParams({ q: search, channel, tag, tz_offset_min: String(TZ_OFFSET_MIN) });
    const error = await downloadFile(`/api/exports/contacts.csv?${params}`);
    setExporting(false);
    if (error) window.alert(error);
  };
  const dateMatched = useMemo(
    () =>
      dateFilter.mode === 'all'
        ? contacts // latest message first
        : contacts
            .filter((c) => matchesDateFilter(c.created_at, dateFilter))
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
    [contacts, dateFilter],
  );
  // The channels count what the tag leaves.
  const tagMatched = useMemo(
    () => (tag ? dateMatched.filter((c) => c.tags?.includes(tag)) : dateMatched),
    [dateMatched, tag],
  );
  const counts = {
    all: tagMatched.length,
    web: 0,
    instagram: 0,
    email: 0,
    whatsapp: 0,
    telegram: 0,
  };
  for (const c of tagMatched) counts[channelOf(c)] += 1;
  const shown = useMemo(
    () => (channel === 'all' ? tagMatched : tagMatched.filter((c) => channelOf(c) === channel)),
    [tagMatched, channel],
  );
  // A search doesn't take tags out of the menu.
  const everyTag = useRef<TagCount[]>([]);
  const allTags = useMemo(() => {
    const now = countTags(contacts);
    if (!search) everyTag.current = now;
    else {
      const known = new Set(everyTag.current.map((t) => t.tag));
      everyTag.current = [...everyTag.current, ...now.filter((t) => !known.has(t.tag))];
    }
    return everyTag.current;
  }, [contacts, search]);
  const tagRows = tag && !allTags.some((t) => t.tag === tag) ? [{ tag, count: 0 }, ...allTags] : allTags;
  const usedChannels = useMemo(() => new Set(contacts.map(channelOf)), [contacts]);
  // The first 100, and 100 more each time the end comes near. Another list starts over.
  const list = JSON.stringify([projectId, channel, tag, dateFilter, search]);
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
  const chosenTags = selecting ? countTags(chosen) : [];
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
    left = { projectId, channel, tag, date: dateFilter, rows };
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
  const changeTag = async (ids: string[], name: string, remove: boolean, undoing = false) => {
    setNote(null);
    setTagging(true);
    const changed: string[] = [];
    let failed = false;
    for (let i = 0; i < ids.length && !failed; i += TAG_BATCH) {
      try {
        // Not api(): as with deleting, the project must stay the one these contacts are from.
        const res = await fetch('/api/contacts/tags', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Project-Id': String(projectId) },
          body: JSON.stringify({ subscriber_ids: ids.slice(i, i + TAG_BATCH), tag: name, remove }),
        });
        if (!res.ok) throw new Error();
        changed.push(...((await res.json()) as { changed: string[] }).changed);
      } catch {
        failed = true;
      }
    }
    if (!mounted.current) return;
    if (remove && name === tag) {
      // They no longer belong in this list: their rows fold away.
      setLeaving(new Set(changed));
      await new Promise((r) => window.setTimeout(r, LEAVE_MS));
      if (!mounted.current) return;
    }
    onTagged(changed, name, remove);
    setLeaving(new Set());
    setTagging(false);
    if (!undoing && !failed) stopSelecting();
    setNote({
      text: failed
        ? `Something went wrong. “${name}” was ${remove ? 'removed from' : 'added to'} ${changed.length.toLocaleString()} of ${people(ids.length)}.`
        : undoing
          ? 'Undone'
          : changed.length
            ? `“${name}” ${remove ? 'removed from' : 'added to'} ${people(changed.length)}`
            : `They already had “${name}”`,
      undo: changed.length && !undoing ? () => void changeTag(changed, name, !remove, true) : undefined,
    });
  };
  const chosenIds = () => chosen.map((c) => c.subscriber_id);
  const closeTags = useCallback(() => setManagingTags(false), []);
  const isDateActive = dateFilter.mode !== 'all';
  // The calendar picks by the day someone was added, so then that is the date to show.
  const whenOf = (c: ContactItem) =>
    isDateActive || !c.last_message_at
      ? `Added ${formatContactDate(c.created_at)}`
      : formatListTime(c.last_message_at, Date.now());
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
      // Not by what the tag leaves: a channel would come and go with every tag.
      .filter((id) => usedChannels.has(id) || channel === id)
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
            aria-label="Search name, @username or email"
            className="w-full h-9 max-md:h-[34px] rounded-full bg-white/[0.06] border border-white/[0.06] pl-9 pr-3 text-base md:text-sm text-white focus:outline-none focus:border-white/[0.18] transition-colors"
          />
          {!search && <SearchHints words={SEARCH_HINTS} className="left-[37px] text-[14px]" />}
        </label>
  );
  const tagRenamed = (from: string, to: string | null) => {
    setNote(null); // its Undo would bring the old name back
    everyTag.current = everyTag.current.filter((t) => t.tag !== from);
    if (tag === from) setTag(to ?? '');
    onTagRenamed(from, to);
  };
  const tagPicker = tagRows.length > 0 && (
    <DarkSelect
      className="filter-round beside-search shrink-0 max-md:max-w-[42%] md:max-w-[180px]"
      ariaLabel="Filter by tag"
      align="right"
      value={tag}
      onChange={(v) => (v === MANAGE_TAGS ? setManagingTags(true) : setTag(v))}
      options={[
        { value: '', label: 'All tags', icon: <Tag className="w-3.5 h-3.5 shrink-0 text-zinc-400" /> },
        ...tagRows.map((t) => ({
          value: t.tag,
          label: t.tag,
          icon: <span className={`w-2 h-2 rounded-full shrink-0 ${tagDot(t.tag)}`} />,
        })),
        { value: MANAGE_TAGS, label: 'Manage tags…', icon: <Pencil className="w-3.5 h-3.5 shrink-0 text-zinc-400" /> },
      ]}
    />
  );
  const exportButton = (
        <button
          type="button"
          onClick={() => void exportCsv()}
          disabled={exporting}
          title="Download the contacts shown (search, channel and tag apply) as a CSV file for Excel"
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
              className={`relative z-10 flex-1 md:flex-none whitespace-nowrap px-1.5 md:px-3.5 py-1.5 rounded-full text-[12.5px] md:text-[13px] font-medium transition-colors duration-200 ${
                channel === f.id ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'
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
    <PickCard
      selecting={selecting}
      all={allChosen}
      count={chosen.length}
      disabled={shown.length === 0}
      busy={
        progress
          ? `Deleting ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`
          : tagging && selecting
            ? 'Saving…'
            : undefined
      }
      what="contacts"
      allLabel={`Select all ${shown.length}`}
      onStart={() => setSelecting(true)}
      onToggleAll={toggleAll}
      onDelete={() => setConfirming(true)}
      onStop={stopSelecting}
    />
  );

  return (
    <div data-pick-page data-pick-open={selecting} className="apple-enter flex-1 min-h-0 flex flex-col gap-3 lg:gap-4">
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
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0">{searchBox}</div>
            {tagPicker}
          </div>
          {channelTabs}
        </>
      ) : (
        <>
          <header className="flex items-center justify-between gap-4">
            <h2 className="page-title text-white">Contacts</h2>
            <div className="min-w-0 flex items-center justify-end gap-2">
              {searchBox}
              <div className="hidden lg:block shrink-0">{tagPicker}</div>
              {dateButton}
              {exportButton}
              {pickCard}
            </div>
          </header>
          {/* Wide screens have them in the card on the left. */}
          <div className="lg:hidden flex items-center justify-between gap-3">
            {channelTabs}
            {tagPicker}
          </div>
        </>
      )}
      <ContactTagBar
        open={selecting}
        disabled={!chosen.length || tagging || progress !== null}
        all={allTags}
        onChosen={chosenTags}
        onAdd={(name) => void changeTag(chosenIds(), name, false)}
        onRemove={(name) => void changeTag(chosenIds(), name, true)}
      />
      {note && <Toast text={note.text} action={note.undo && 'Undo'} onAction={note.undo} />}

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
      <ManageTags open={managingTags} onClose={closeTags} onChanged={tagRenamed} />

      {/* Same sizes as General & Setup. */}
      <div className="flex-1 min-h-0 flex gap-5">
      <div className="pick-down hidden lg:block w-60 shrink-0 min-h-0 overflow-y-auto no-scrollbar">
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
      <div className="pick-clip flex-1 min-w-0 min-h-0 flex flex-col">
      <div
        ref={scrollRef}
        data-zoom-scroll
        className="pick-down contact-list flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain no-scrollbar relative bg-white/[0.04] border border-white/[0.03] rounded-[22px]"
      >
      {loading ? (
        <BoneRows count={8} boxed={false} label="Loading contacts" />
      ) : shown.length === 0 ? (
        <EmptyState
          icon={Users}
          title={tag ? `Nobody here is tagged “${tag}”` : isDateActive ? 'No contacts in this period' : search ? 'No contacts match' : 'No contacts yet'}
          text={
            tag
              ? 'Another channel, period or search may have them.'
              : isDateActive
              ? `Nobody matched ${dateFilterLabel(dateFilter)}.`
              : search
                ? 'Try a different name, @username or email.'
                : 'People show up here once they write to you on any channel.'
          }
          action={tag ? { label: 'Show all tags', onClick: () => setTag('') } : isDateActive ? { label: 'Show all time', onClick: resetDate } : undefined}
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
                busy={progress !== null || tagging}
                when={whenOf(c)}
                first={tag}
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
      <OverlayScrollbar keep="contacts" topInset={16} bottomInset={selecting ? 64 : 16} />
      </div>
      </div>
      </div>
    </div>
  );
}
