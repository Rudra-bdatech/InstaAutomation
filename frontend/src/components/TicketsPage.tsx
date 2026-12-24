import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  AlertTriangle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  Clock,
  Hourglass,
  Layers,
  Inbox,
  Search,
  ChevronDown,
  X,
  Ticket as TicketIcon,
  User,
  Users,
  UsersRound,
} from 'lucide-react';
import { api } from '../api';
import { isComingBack, preloadChat } from '../zoomTransition';
import { keepValue, keptValue, useKeptState } from '../reloadMemory';
import { BoneRows } from './Skeleton';
import { EmptyState } from './EmptyState';
import type { PersonRef } from './TeammateCard';
import type { OpenedContact } from './LiveInbox';
import { DarkSelect } from './DarkSelect';
import { EDIT_TEAM_KEY, useInboxTeams, type InboxTeam } from './InboxTeams';
import { TeamIcon, teamLook } from './teamIcons';
import { TeamPeek, TeamStrip, fetchTeamSummary, type TeamSummary } from './TicketTeamPeople';
import { TicketReportCard } from './TicketReportCard';
import { CATEGORIES, STATUS_LABEL, dueLabel, statusPill, type Ticket, type TrendingGroup } from './tickets';
import { SlidingPill } from './SlidingPill';
import { ChannelLogo, channelId } from './ChannelDot';
import { usePhone } from './SwipeChatRow';
import { SWIPE_ROW, useShowActive } from './swipeRow';
import OverlayScrollbar from './OverlayScrollbar';
import { TICKET_EVENT } from '../inboxNotify';
import { useListMotion } from '../inboxMotion';
import { PickMark } from './PickMark';
import { MAX_PICKED, TicketBulkBar, useBulkTickets } from './TicketBulk';

const FILTERS = [
  { id: 'active', label: 'Active', Icon: Inbox },
  { id: 'open', label: 'Open', Icon: CircleDot },
  { id: 'pending', label: 'Waiting on customer', Icon: Hourglass },
  { id: 'resolved', label: 'Resolved', Icon: CircleCheck },
  { id: 'closed', label: 'Closed', Icon: CircleX },
  { id: '', label: 'All', Icon: Layers },
] as const;

const toggle = (active: boolean) =>
  `apple-press text-[13px] px-3.5 h-9 max-md:h-8 max-md:px-3 rounded-full border whitespace-nowrap transition-colors ${
    active
      ? 'bg-white/[0.13] text-white border-white/[0.12] font-medium shadow-sm'
      : 'bg-white/[0.05] text-zinc-400 border-white/[0.06] hover:text-zinc-200'
  }`;

const VIEW_KEY = 'instaflow.tickets.view';

/** Side-list entry: 'all', 'mine', 'unassigned', 'none' (no team) or 'team:<id>'. */
type Folder = string;

interface Counts {
  all: number;
  mine: number;
  unassigned: number;
  teams: Record<string, number>;
  none: number;
  /** Within the picked person or team. */
  statuses?: Record<string, number>;
  overdue?: number;
}

/** Tickets that came back unchanged stay the same object, so their rows aren't drawn again. */
function keepSame(cur: Ticket[] | null, next: Ticket[]): Ticket[] {
  if (!cur?.length) return next;
  const had = new Map(cur.map((t) => [t.id, t]));
  return next.map((t) => {
    const old = had.get(t.id);
    return old && JSON.stringify(old) === JSON.stringify(t) ? old : t;
  });
}

interface Block {
  key: number;
  tickets: Ticket[];
}

const BLOCK = 25;
let lastBlock = 0;

/**
 * The list in blocks (see .ticket-block). A ticket stays in its block when others come or go, so
 * no row is built again; a new one joins the block of the ticket below it.
 */
function toBlocks(tickets: Ticket[], cur: Block[]): Block[] {
  const at = new Map<number, number>();
  for (const b of cur) for (const t of b.tickets) at.set(t.id, b.key);
  const out: Block[] = [];
  let next: number | null = null; // the block of the ticket below
  for (let i = tickets.length - 1; i >= 0; i--) {
    const known = at.get(tickets[i].id);
    if (known !== undefined) next = known;
    const last: Block | undefined = out[out.length - 1];
    if (next !== null) {
      if (last?.key === next) last.tickets.push(tickets[i]);
      else out.push({ key: next, tickets: [tickets[i]] });
    } else if (last && (i + 1) % BLOCK) last.tickets.push(tickets[i]);
    else out.push({ key: ++lastBlock, tickets: [tickets[i]] });
  }
  out.reverse().forEach((b) => b.tickets.reverse());
  return out;
}

const capital = (c: string) => c[0].toUpperCase() + c.slice(1);

function savedView(): 'list' | 'reports' {
  try {
    return localStorage.getItem(VIEW_KEY) === 'reports' ? 'reports' : 'list';
  } catch {
    return 'list';
  }
}

/** The list loads this many tickets at a time, and more on scrolling down. */
const PAGE = 100;
/** As far as it goes. */
const MOST = 2000;
const HIDE_EMPTY_KEY = 'instaflow.tickets.hideEmptyTeams';

/** The page as it was when a chat was opened from it, so coming back finds it the same. */
interface Left {
  projectId: number;
  filter: string;
  overdue: boolean;
  folder: Folder;
  category: string;
  q: string;
  counts: Counts | null;
  tickets: Ticket[] | null;
  teams: ReturnType<typeof useInboxTeams>['teams'];
  person: PersonRef | null;
  me: string | null;
  teamLive: boolean | null;
  trending: TrendingGroup[];
  openGroup: number | null;
}
let left: Left | null = null;

/** One ticket. Drawn again only when something in it changes: there can be many. */
const TicketRow = memo(function TicketRow({
  t,
  team,
  due,
  late,
  phone,
  selecting,
  on,
  leaving,
  onPress,
}: {
  t: Ticket;
  team: InboxTeam | null;
  due: string | null;
  late: boolean;
  phone: boolean;
  selecting: boolean;
  on: boolean;
  leaving: boolean;
  onPress: (t: Ticket) => void;
}) {
  const who = t.contact?.username ? `@${t.contact.username}` : t.contact?.name || t.contact_email || 'Customer';
  const look = team && teamLook(team);
  const TeamMark = look?.icon.Icon;
  // A pill of its own: inside a clipped text line its border lost its bottom edge.
  const teamPill = team && look && TeamMark && (
    <span
      className="shrink-0 inline-flex items-center gap-1 h-[18px] pl-1.5 pr-2 rounded-full border text-[9px] font-medium leading-none whitespace-nowrap"
      style={{ color: look.fg, backgroundColor: `${look.fg}1a`, borderColor: `${look.fg}4d` }}
    >
      <TeamMark className="w-2.5 h-2.5" strokeWidth={2.5} aria-hidden />
      {team.name}
    </span>
  );
  const status = (
    <span className={`shrink-0 whitespace-nowrap text-[10px] font-semibold px-2 py-px rounded-full ${statusPill(t.status)}`}>
      {STATUS_LABEL[t.status]}
    </span>
  );
  const rating = t.rating != null && (
    <span className="shrink-0 text-[11px] text-amber-300" title={t.rating_comment || `Rated ${t.rating}/5`}>
      ★ {t.rating}/5
    </span>
  );
  const from = (
    <span className="flex items-center gap-1.5 text-[11.5px] text-zinc-500 min-w-0">
      <ChannelLogo channel={channelId(t.channel)} />
      <span className="truncate">
        {who} · {capital(t.category)}
      </span>
    </span>
  );
  const when = (
    <span className={`shrink-0 text-[11px] ${late ? 'text-rose-300' : 'text-zinc-400'}`}>
      {due ?? new Date(t.updated_at_ms).toLocaleDateString()}
    </span>
  );
  return (
    <div data-thread={`t:${t.id}`} className="contact-row" data-leaving={leaving}>
    <button
      type="button"
      data-zoom-id={`t:${t.id}`}
      role={selecting ? 'checkbox' : undefined}
      aria-checked={selecting ? on : undefined}
      onPointerDown={(e) => {
        if (!selecting && e.button === 0) preloadChat(t.subscriber_id);
      }}
      onClick={() => onPress(t)}
      className={`min-h-0 overflow-hidden w-full flex items-center gap-3 text-left px-4 border-t border-[#262629] transition-colors ${
        on ? 'bg-[#0a84ff]/[0.09]' : 'hover:bg-white/[0.02] active:bg-white/[0.04]'
      }`}
    >
    <span className="pick-slot">
      <PickMark on={on} />
    </span>
    <span
      className={`flex-1 min-w-0 ${
        phone
          ? 'block py-2.5'
          : 'py-3 grid items-center gap-3 grid-cols-[4.75rem_minmax(0,1fr)_7.5rem_7rem_8rem] 2xl:gap-4 2xl:grid-cols-[7rem_minmax(0,1fr)_8rem_9rem_14rem]'
      }`}
    >
      {phone ? (
        <>
          <span className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate text-[11px] text-zinc-500">
              <span className="text-xs font-semibold text-white">#{t.number}</span> · {t.assignee || 'Unassigned'}
            </span>
            {when}
          </span>
          <span className="block mt-0.5 text-sm text-zinc-200 truncate">{t.subject}</span>
          <span className="mt-1 flex items-center justify-between gap-2">
            {from}
            <span className="shrink-0 flex items-center gap-1.5">
              {rating}
              {teamPill}
              {status}
            </span>
          </span>
        </>
      ) : (
        <>
          <span className="text-xs font-semibold text-white">#{t.number}</span>
          <span className="min-w-0">
            <span className="block text-sm text-zinc-200 truncate">{t.subject}</span>
            <span className="block mt-0.5">{from}</span>
          </span>
          <span className="flex items-center gap-2">
            {status}
            {rating}
          </span>
          {when}
          <span className="min-w-0 flex items-center gap-1.5 text-[11px] text-zinc-400">
            {teamPill}
            <span className="min-w-0 truncate">{t.assignee || 'Unassigned'}</span>
          </span>
        </>
      )}
    </span>
    </button>
    </div>
  );
});

/** Rows are built this far above and below the screen. */
const NEAR_PX = 2000;

/**
 * One block of rows. Far from the screen only its height is left, so the page stays as quick with
 * thousands of tickets as with a hundred.
 */
function TicketBlock({ tickets, row }: { tickets: Ticket[]; row: (t: Ticket) => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(true);
  const count = useRef(tickets.length);
  count.current = tickets.length;
  const rowHeight = useRef(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        if (!e.isIntersecting && el.childElementCount) rowHeight.current = e.boundingClientRect.height / count.current;
        setNear(e.isIntersecting);
      },
      { root: el.closest('.ticket-list'), rootMargin: `${NEAR_PX}px 0px` },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="ticket-block"
      style={{ '--rows': tickets.length, height: near ? undefined : rowHeight.current * tickets.length } as CSSProperties}
    >
      {near && tickets.map(row)}
    </div>
  );
}

/** All tickets of the project, with filters; clicking one opens its chat in the Inbox. */
export function TicketsPage({
  projectId,
  onOpenChat,
  onEditTeams,
  startOnList = false,
  startPerson = null,
  startFolder,
}: {
  projectId: number;
  /** `row` is the data-zoom-id of what was clicked: it grows into the chat. */
  onOpenChat: (contact: OpenedContact, row: string) => void;
  /** Admins: open the team editor (Settings). */
  onEditTeams?: () => void;
  /** Open on the ticket list, also when Reports was open last. */
  startOnList?: boolean;
  /** Open on this teammate's tickets (their number on the Team page was clicked). */
  startPerson?: PersonRef | null;
  /** Open on this folder, e.g. "team:3" (a bell about that team's tickets was clicked). */
  startFolder?: Folder;
}) {
  // Side list with many teams: search, your teams first, others foldable, empty ones hideable.
  const [teamSearch, setTeamSearch] = useState('');
  const [othersOpen, setOthersOpen] = useState(true);
  const [hideEmpty, setHideEmpty] = useState(() => {
    try {
      return localStorage.getItem(HIDE_EMPTY_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggleHideEmpty = () => {
    setHideEmpty((v) => {
      try {
        localStorage.setItem(HIDE_EMPTY_KEY, v ? '0' : '1');
      } catch {
        /* storage blocked */
      }
      return !v;
    });
  };
  const [peek, setPeek] = useState<{ data: TeamSummary; top: number; left: number } | null>(null);
  const peekTimer = useRef<number | null>(null);
  const startPeek = (teamId: number, el: HTMLElement) => {
    if (peekTimer.current) window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => {
      const rect = el.getBoundingClientRect();
      void fetchTeamSummary(teamId).then((data) => {
        if (data) setPeek({ data, top: Math.min(rect.top, window.innerHeight - 260), left: rect.right + 8 });
      });
    }, 350);
  };
  const endPeek = () => {
    if (peekTimer.current) window.clearTimeout(peekTimer.current);
    peekTimer.current = null;
    setPeek(null);
  };
  const [was] = useState(() => (isComingBack() && left?.projectId === projectId ? left : null));
  const [filter, setFilter] = useKeptState<string>('tickets.filter', was?.filter ?? 'active');
  const [overdue, setOverdue] = useKeptState('tickets.overdue', was?.overdue ?? false);
  const [folder, setFolder] = useKeptState<Folder>(
    'tickets.folder',
    startPerson ? `person:${startPerson.username}` : (startFolder ?? was?.folder ?? 'all'),
  );
  const [person] = useKeptState<PersonRef | null>('tickets.person', startPerson ?? was?.person ?? null);
  const [category, setCategory] = useKeptState('tickets.category', was?.category ?? '');
  const [counts, setCounts] = useState<Counts | null>(was?.counts ?? null);
  const [me, setMe] = useState<string | null>(was?.me ?? null);
  const { teams: loadedTeams } = useInboxTeams(projectId);
  const teams = loadedTeams.length ? loadedTeams : (was?.teams ?? loadedTeams);
  const teamOf = (id: number | null) => teams.find((t) => t.id === id) ?? null;
  const [q, setQ] = useKeptState('tickets.q', was?.q ?? '');
  const [tickets, setTickets] = useState<Ticket[] | null>(was?.tickets ?? null);
  /** The filters `tickets` was loaded with: another filter shows another list, nothing slides. */
  const [loadedFor, setLoadedFor] = useState('');
  const [teamLive, setTeamLive] = useState<boolean | null>(was?.teamLive ?? null);
  const [trending, setTrending] = useState<TrendingGroup[]>(was?.trending ?? []);
  const [openGroup, setOpenGroup] = useState<number | null>(was?.openGroup ?? null);
  const openChat = (t: Pick<Ticket, 'id' | 'subscriber_id'> & Partial<Ticket>, row: string) => {
    left = {
      projectId, filter, overdue, folder, category, q, counts, tickets, teams, person, me, teamLive, trending, openGroup,
    };
    onOpenChat(
      {
        subscriber_id: t.subscriber_id,
        username: t.contact?.username ?? null,
        first_name: t.contact?.name ?? null,
        channel: t.channel ?? 'web',
        email: t.contact_email ?? null,
      },
      row,
    );
  };
  const [view, setView] = useState<'list' | 'reports'>(() => (startOnList ? 'list' : savedView()));

  const chooseView = (v: 'list' | 'reports') => {
    setView(v);
    if (v !== 'list') bulk.stop();
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* storage blocked */
    }
  };
  const [now, setNow] = useState(Date.now());
  const phone = usePhone();

  // Only the newest request may fill the list: a slow older one (other filters) is dropped.
  const loadSeq = useRef(0);
  const loading = useRef(false);
  /** How many tickets the list holds: a refresh asks for all of them again. */
  const want = useRef(keptValue<number>('tickets.want') ?? Math.max(PAGE, was?.tickets?.length ?? 0));
  useEffect(() => keepValue('tickets.want', () => want.current), []);
  const wantFor = useRef<string | null>(null);
  const [hasMore, setHasMore] = useState((was?.tickets?.length ?? 0) >= PAGE);
  const [moreFailed, setMoreFailed] = useState(false);
  const filters = (() => {
    const params = new URLSearchParams();
    if (filter) params.set('status', filter);
    if (overdue) params.set('overdue', 'true');
    if (category) params.set('category', category);
    if (q.trim()) params.set('q', q.trim());
    if (folder === 'mine') params.set('mine', 'true');
    else if (folder === 'unassigned') params.set('unassigned', 'true');
    else if (folder.startsWith('person:')) params.set('assignee', folder.slice(7));
    else if (folder === 'none') params.set('team', 'none');
    else if (folder.startsWith('team:')) params.set('team', folder.slice(5));
    return params.toString();
  })();
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    loading.current = true;
    // Another list starts with its newest again.
    if (wantFor.current !== null && wantFor.current !== filters) want.current = PAGE;
    wantFor.current = filters;
    const limit = want.current;
    try {
      const [res, countRes] = await Promise.all([
        api(`/api/tickets?${filters}&limit=${limit}`),
        api(`/api/tickets/counts?${filters}`),
      ]);
      if (!res.ok) return;
      const data: Ticket[] = await res.json();
      const countData = countRes.ok ? await countRes.json() : null;
      if (seq !== loadSeq.current) return;
      setTickets((cur) => keepSame(cur, data));
      setHasMore(data.length >= limit);
      setMoreFailed(false);
      setLoadedFor(filters);
      setCounts(countData);
    } finally {
      if (seq === loadSeq.current) loading.current = false;
    }
  }, [filters]);

  /** The next older tickets. Waits for a refresh that is under way; the list calls again after it. */
  const loadMore = async () => {
    const last = tickets?.[tickets.length - 1];
    if (!last || loading.current || loadedFor !== filters) return;
    const seq = ++loadSeq.current;
    loading.current = true;
    setMoreFailed(false);
    try {
      const res = await api(`/api/tickets?${filters}&limit=${PAGE}&before=${last.id}`);
      if (!res.ok) throw new Error('older tickets');
      const older: Ticket[] = await res.json();
      if (seq !== loadSeq.current) return;
      want.current = Math.min(MOST, (tickets?.length ?? 0) + PAGE);
      setTickets((cur) => [...(cur ?? []), ...older]);
      setHasMore(older.length >= PAGE);
    } catch {
      if (seq === loadSeq.current) setMoreFailed(true);
    } finally {
      if (seq === loadSeq.current) loading.current = false;
    }
  };
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

  // A ticket was raised or changed: show it now. Many at once (a bulk change) are one refresh.
  useEffect(() => {
    let timer = 0;
    const onTicket = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        setNow(Date.now());
        void load();
      }, 500);
    };
    window.addEventListener(TICKET_EVENT, onTicket);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(TICKET_EVENT, onTicket);
    };
  }, [load]);

  useEffect(() => {
    api('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setMe(d?.username ?? d?.sub ?? null))
      .catch(() => setMe(null));
  }, []);

  // A team that was deleted can't stay picked.
  useEffect(() => {
    if (folder.startsWith('team:') && teams.length && !teams.some((t) => `team:${t.id}` === folder)) {
      setFolder('all');
    }
  }, [teams, folder]);

  /** Would this ticket be in the list on screen? (After a change that is still waiting.) */
  const belongs = (t: Ticket) => {
    const active = t.status === 'open' || t.status === 'pending';
    if (filter === 'active' ? !active : filter && t.status !== filter) return false;
    if (overdue && !(active && t.first_response_at_ms === null && t.due_at_ms < now)) return false;
    if (category && t.category !== category) return false;
    if (folder === 'mine') return t.assignee === me;
    if (folder === 'unassigned') return !t.assignee;
    if (folder.startsWith('person:')) return t.assignee === folder.slice(7);
    if (folder === 'none') return !teamOf(t.team_id);
    if (folder.startsWith('team:')) return t.team_id === Number(folder.slice(5));
    return true;
  };
  const bulk = useBulkTickets({ projectId, tickets, belongs, reload: load });
  const { selecting } = bulk;

  const statusCount = (id: string) => {
    const by = counts?.statuses ?? {};
    if (id === 'active') return (by.open ?? 0) + (by.pending ?? 0);
    return id ? (by[id] ?? 0) : Object.values(by).reduce((a, b) => a + b, 0);
  };

  const folders: { id: Folder; label: string; icon: JSX.Element; count: number; mine?: boolean }[] = [
    { id: 'all', label: 'All', icon: <Inbox className="w-4 h-4" />, count: counts?.all ?? 0 },
    { id: 'mine', label: 'Mine', icon: <User className="w-4 h-4" />, count: counts?.mine ?? 0 },
    {
      id: 'unassigned',
      label: 'Unassigned',
      icon: <CircleDashed className="w-4 h-4" />,
      count: counts?.unassigned ?? 0,
    },
    ...(person && folder.startsWith('person:')
      ? [
          {
            id: folder,
            label: person.you ? 'Your tickets' : `${person.name}’s tickets`,
            icon: <User className="w-4 h-4" />,
            count: Object.keys(counts?.statuses ?? {}).length ? statusCount(filter) : (tickets?.length ?? 0),
          },
        ]
      : []),
  ];
  const teamFolders = [
    ...teams.map((t) => ({
      id: `team:${t.id}`,
      label: t.name,
      team: t as { name: string; icon: string | null; color: string | null } | null,
      count: counts?.teams[String(t.id)] ?? 0,
      mine: Boolean(me && (t.members ?? []).includes(me)),
    })),
    { id: 'none', label: 'No team', team: null, count: counts?.none ?? 0, mine: false },
  ];
  const needle = teamSearch.trim().toLowerCase();
  const visibleTeam = (f: { id: string; label: string; count: number }) =>
    (!needle || f.label.toLowerCase().includes(needle)) && (!hideEmpty || f.count > 0 || f.id === folder);
  const realTeams = teamFolders.filter((f) => f.id !== 'none');
  const yourTeams = realTeams.filter((f) => f.mine && visibleTeam(f));
  const otherTeams = realTeams.filter((f) => !f.mine && visibleTeam(f));
  const noTeam = teamFolders.find((f) => f.id === 'none')!;
  const hiddenCount = realTeams.length - yourTeams.length - otherTeams.length;
  const folderLabel =
    folders.find((f) => f.id === folder)?.label ?? teamFolders.find((f) => f.id === folder)?.label ?? 'All';

  // "No active refund tickets in Billing" — says exactly which filters are on.
  const emptyTitle = (() => {
    const status = FILTERS.find((f) => f.id === filter);
    const words = [
      'No',
      overdue ? 'overdue' : '',
      filter && status && filter !== 'pending' ? status.label.toLowerCase() : '',
      category,
      'tickets',
      filter === 'pending' ? 'waiting on the customer' : '',
    ].filter(Boolean);
    let where = '';
    if (folder === 'mine') where = ' assigned to you';
    else if (folder === 'unassigned') where = ' with nobody assigned';
    else if (folder === 'none') where = ' without a team';
    else if (folder.startsWith('person:')) where = ` assigned to ${person?.you ? 'you' : person?.name}`;
    else if (folder.startsWith('team:')) where = ` in ${folderLabel}`;
    return words.join(' ') + where + (q.trim() ? ` matching “${q.trim()}”` : '');
  })();
  const filtered = folder !== 'all' || category || overdue || q.trim() || filter !== 'active';

  const sideHead = 'px-2 mt-5 mb-2 text-[11px] font-medium uppercase tracking-wide text-zinc-500';
  const sideCount = (n: number) => n > 0 && <span className="text-[12px] tabular-nums text-zinc-500">{n}</span>;

  const sideRow = (active: boolean) =>
    `w-full flex items-center justify-between gap-2 px-2 py-[7px] rounded-md transition-colors ${
      active ? 'bg-sky-500/[0.16] text-white' : 'text-zinc-300 hover:bg-white/[0.05] hover:text-white'
    }`;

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
      api('/api/tickets/trending')
        .then((r) => (r.ok ? r.json() : []))
        .then((d: TrendingGroup[]) => setTrending(Array.isArray(d) ? d : []))
        .catch(() => setTrending([]));
    };
    refresh();
    const t = setInterval(refresh, 30000);
    return () => clearInterval(t);
  }, [load, projectId]);

  const SHORT: Record<string, string> = {
    active: 'active', open: 'open', pending: 'waiting', resolved: 'resolved', closed: 'closed', '': 'in total',
  };
  // A different filter starts at the top of its list.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [folder, filter, category, overdue, q, view]);

  // Another list gets blocks of its own.
  const blocksRef = useRef<{ of: string; blocks: Block[] }>({ of: '', blocks: [] });
  const blocks = useMemo(() => {
    const cur = blocksRef.current.of === loadedFor ? blocksRef.current.blocks : [];
    return toBlocks(tickets ?? [], cur);
  }, [tickets, loadedFor]);
  useEffect(() => {
    blocksRef.current = { of: loadedFor, blocks };
  }, [blocks, loadedFor]);

  // Well before the end is reached, so scrolling normally never has to wait.
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const end = endRef.current;
    if (!end || moreFailed) return;
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && void loadMoreRef.current(), {
      root: scrollRef.current,
      rootMargin: '1600px 0px',
    });
    seen.observe(end);
    return () => seen.disconnect();
  }, [tickets, loadedFor, hasMore, moreFailed, view]);

  // "Select all" picks up to 200, so have that many here.
  useEffect(() => {
    if (selecting && hasMore && !moreFailed && (tickets?.length ?? 0) < MAX_PICKED) void loadMoreRef.current();
  }, [selecting, hasMore, moreFailed, tickets]);

  const pressRef = useRef<(t: Ticket) => void>(() => undefined);
  pressRef.current = (t) => (selecting ? bulk.toggle(t.id) : openChat(t, `t:${t.id}`));
  const onPress = useCallback((t: Ticket) => pressRef.current(t), []);

  const pickFolder = (id: Folder) => {
    setFolder(id);
    if (view !== 'list') chooseView('list');
  };

  const pickStatus = (id: string) => {
    setFilter(id);
    if (view !== 'list') chooseView('list');
  };

  // New tickets slide in and resolved ones slide away, like chats in the Inbox.
  useListMotion(scrollRef, view === 'list' ? (tickets ?? []).map((t) => `t:${t.id}`) : [], `${view} ${loadedFor}`);

  const filterBar = useShowActive<HTMLDivElement>(`${view} ${filter}`);

  return (
    // Same shape as the Inbox: a full-height side card and a card whose list scrolls on its own.
    <div className="flex-1 flex min-w-0 min-h-0 h-full gap-1.5 overflow-hidden">
      <nav
        aria-label="Ticket folders"
        data-vt="side"
        className="hidden lg:flex w-52 shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex-col p-1.5 min-h-0 overflow-y-auto overscroll-contain no-scrollbar relative"
      >
        <div className="flex items-center gap-2 pl-2 pr-1 pt-1.5 mb-2 min-h-[32px]">
          <span className="flex-1 min-w-0 text-[15px] font-semibold tracking-tight text-white truncate">Tickets</span>
          <span className="shrink-0 text-[12px] text-zinc-500 tabular-nums">
            {counts ? `${counts.all} ${SHORT[filter] ?? ''}` : ''}
          </span>
        </div>
        {/* One status and one person or team are picked at a time; Overdue narrows any of them. */}
        <div className="space-y-px text-[13px]" role="group" aria-label="Status">
          {FILTERS.map(({ id, label, Icon }) => {
            const active = view === 'list' && filter === id;
            return (
              <button key={id || 'any'} type="button" onClick={() => pickStatus(id)} aria-pressed={active} className={sideRow(active)}>
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0 text-sky-400" />
                  <span className="truncate">{id ? label : 'Any status'}</span>
                </span>
                {sideCount(statusCount(id))}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              setOverdue(view === 'list' ? !overdue : true);
              if (view !== 'list') chooseView('list');
            }}
            aria-pressed={view === 'list' && overdue}
            title={overdue ? 'Show all of them again' : 'Only tickets waiting too long for a first reply'}
            className={sideRow(view === 'list' && overdue)}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Clock className={`w-4 h-4 shrink-0 ${counts?.overdue ? 'text-amber-400' : 'text-sky-400'}`} />
              <span className="truncate">Overdue only</span>
            </span>
            {view === 'list' && overdue ? (
              <X className="w-3.5 h-3.5 shrink-0 text-zinc-400" aria-hidden />
            ) : (
              Boolean(counts?.overdue) && (
                <span className="text-[12px] tabular-nums text-amber-400 font-semibold">{counts?.overdue}</span>
              )
            )}
          </button>
        </div>
        <div className={sideHead}>Assigned to</div>
        <div className="space-y-px text-[13px]" role="group" aria-label="Assigned to">
          {folders.map((f) => (
            <button key={f.id} type="button" onClick={() => pickFolder(f.id)} className={sideRow(view === 'list' && folder === f.id)}>
              <span className="flex items-center gap-2.5 min-w-0">
                <span className="text-sky-400">{f.id === 'all' ? <Users className="w-4 h-4" /> : f.icon}</span>
                <span className="truncate">{f.id === 'all' ? 'Everyone' : f.label}</span>
              </span>
              {sideCount(f.count)}
            </button>
          ))}
        </div>
        {teams.length > 0 && (
          <>
            <div className="flex items-center justify-between gap-2 px-2 mt-5 mb-2">
              <span className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">Teams</span>
              <button
                type="button"
                onClick={toggleHideEmpty}
                aria-pressed={hideEmpty}
                title="Hide teams with no tickets in this view"
                className={`text-[11px] ${hideEmpty ? 'text-sky-300' : 'text-zinc-500 hover:text-zinc-300'}`}
              >
                {hideEmpty ? 'Show all' : 'Hide empty'}
              </button>
            </div>
            {teams.length > 5 && (
              <label className="relative block mb-1.5 px-0.5">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  value={teamSearch}
                  onChange={(e) => setTeamSearch(e.target.value)}
                  placeholder="Search teams…"
                  aria-label="Search teams"
                  className="w-full h-8 rounded-lg bg-white/[0.05] border border-white/[0.06] pl-8 pr-2 text-[13px] text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.18]"
                />
              </label>
            )}
            {(() => {
              const row = (f: (typeof teamFolders)[number]) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => pickFolder(f.id)}
                  onMouseEnter={(e) => f.id.startsWith('team:') && startPeek(Number(f.id.slice(5)), e.currentTarget)}
                  onMouseLeave={endPeek}
                  className={sideRow(view === 'list' && folder === f.id)}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {f.team ? (
                      <TeamIcon team={f.team} />
                    ) : (
                      <UsersRound className="w-4 h-4 mx-0.5 shrink-0 text-zinc-500" />
                    )}
                    <span className="truncate">{f.label}</span>
                    {f.mine && <span className="shrink-0 text-[9px] uppercase tracking-wide text-sky-300/80">You</span>}
                  </span>
                  {f.count > 0 && <span className="text-[12px] tabular-nums text-zinc-500">{f.count}</span>}
                </button>
              );
              const sub = 'px-2 pt-2 pb-1 text-[10px] uppercase tracking-wide text-zinc-600';
              return (
                <div className="space-y-px text-[13px]">
                  {yourTeams.length > 0 && otherTeams.length > 0 && <div className={sub}>Your teams</div>}
                  {yourTeams.map(row)}
                  {yourTeams.length > 0 && otherTeams.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOthersOpen((v) => !v)}
                      aria-expanded={othersOpen}
                      className={`${sub} w-full flex items-center justify-between hover:text-zinc-400`}
                    >
                      <span>Other teams ({otherTeams.length})</span>
                      <ChevronDown className={`w-3 h-3 transition-transform ${othersOpen ? '' : '-rotate-90'}`} />
                    </button>
                  )}
                  {(othersOpen || yourTeams.length === 0) && otherTeams.map(row)}
                  {yourTeams.length + otherTeams.length === 0 && (
                    <div className="px-2 py-1.5 text-[12px] text-zinc-500">
                      {needle ? `No team matches “${teamSearch.trim()}”` : 'No team has tickets here'}
                    </div>
                  )}
                  {!needle && row(noTeam)}
                  {hiddenCount > 0 && !needle && hideEmpty && (
                    <div className="px-2 pt-1 text-[11px] text-zinc-600">{hiddenCount} empty hidden</div>
                  )}
                </div>
              );
            })()}
          </>
        )}
        <OverlayScrollbar />
      </nav>
      {peek && <TeamPeek data={peek.data} top={peek.top} left={peek.left} />}

      {/* <main> so the light theme styles its cards the same as on other pages. */}
      <main data-vt="page" className="flex-1 min-w-0 min-h-0 bg-[#141416] border border-[#262629] rounded-xl flex flex-col overflow-hidden">
        {/* Fixed top: title (phones), Tickets/Reports, alerts and filters. */}
        {/* Wide screens have the statuses in the side list, so the rest fits on one line. */}
        <div className="shrink-0 px-3 md:px-4 pt-3 pb-3 space-y-3 lg:space-y-0 lg:flex lg:flex-wrap lg:items-center lg:gap-x-3">
          <div className="flex items-center justify-between gap-3 lg:order-2 lg:ml-auto">
            <h2 className="page-title lg:hidden text-white">Tickets</h2>
            <div className="flex items-center gap-2 ml-auto">
              {teamLive !== null && (
                <span
                  className="hidden sm:inline-flex items-center gap-1.5 text-[11px] text-zinc-400"
                  title="What visitors see in the chatbot right now"
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${teamLive ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
                  {teamLive ? 'Team online' : 'Team away'}
                </span>
              )}
              <div className="relative shrink-0 flex items-center rounded-full bg-white/[0.05] border border-white/[0.07] p-0.5 text-xs" role="tablist">
                <SlidingPill activeKey={view} className="bg-white/[0.14] shadow-sm" />
                {(['list', 'reports'] as const).map((v) => (
                  <button
                    key={v}
                    role="tab"
                    aria-selected={view === v}
                    onClick={() => chooseView(v)}
                    data-active={view === v}
                    className={`apple-press relative z-10 px-3.5 py-1.5 rounded-full font-medium transition-colors ${
                      view === v ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {v === 'list' ? 'Tickets' : 'Reports'}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {trending.map((g, i) => (
            <div key={i} className="lg:order-3 lg:w-full lg:mt-3 bg-amber-500/[0.08] border border-amber-400/20 rounded-xl px-3 py-2 text-xs">
              <div className="flex items-center gap-2 text-amber-100">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span className="flex-1 min-w-0 truncate" title={g.subject}>
                  <span className="font-semibold">{g.count} similar tickets today:</span>{' '}
                  <span className="text-amber-100/80">“{g.subject}”</span>
                </span>
                <button
                  type="button"
                  onClick={() => setOpenGroup(openGroup === i ? null : i)}
                  className="shrink-0 text-amber-300 hover:text-amber-200 font-medium"
                >
                  {openGroup === i ? 'Hide' : 'View'}
                </button>
              </div>
              {openGroup === i && (
                <div className="mt-2 pl-[22px] flex flex-wrap gap-1.5">
                  {g.tickets.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      data-zoom-id={`g:${t.id}`}
                      onPointerDown={(e) => e.button === 0 && preloadChat(t.subscriber_id)}
                      onClick={() => openChat(t, `g:${t.id}`)}
                      title={t.subject}
                      className="px-2 py-1 rounded-lg bg-black/20 border border-amber-400/20 text-amber-100 hover:border-amber-300/50"
                    >
                      #{t.number} · {STATUS_LABEL[t.status]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}

          {view === 'list' && folder.startsWith('team:') && (
            <div className="lg:order-3 lg:w-full lg:mt-3">
            <TeamStrip
              teamId={Number(folder.slice(5))}
              refreshKey={tickets}
              onEditTeams={
                onEditTeams
                  ? () => {
                      try {
                        sessionStorage.setItem(EDIT_TEAM_KEY, folder.slice(5));
                      } catch {
                        /* storage blocked: Settings opens without the team picked */
                      }
                      onEditTeams();
                    }
                  : undefined
              }
            />
            </div>
          )}
          {view === 'list' && (
            <div className="flex flex-wrap items-center gap-2 lg:order-1 lg:flex-1 lg:min-w-0">
              {/* Narrow screens: the side list folds into one picker. */}
              <div className="lg:hidden max-md:order-1">
                <DarkSelect
                  className="filter-round"
                  ariaLabel="Show tickets"
                  value={folder}
                  onChange={setFolder}
                  options={[
                    ...folders.map((f) => ({ value: f.id, label: `${f.label}${f.count ? ` (${f.count})` : ''}` })),
                    // Your teams first, then the rest, then "No team" (same order as the side list).
                    ...(teams.length
                      ? [...realTeams.filter((f) => f.mine), ...realTeams.filter((f) => !f.mine), noTeam].map((f) => ({
                          value: f.id,
                          label: `${f.label}${f.count ? ` (${f.count})` : ''}`,
                          icon: f.team ? <TeamIcon team={f.team} size="xs" /> : undefined,
                        }))
                      : []),
                  ]}
                />
              </div>
              <div
                ref={filterBar}
                className={`lg:hidden relative flex flex-nowrap items-center rounded-full bg-white/[0.05] border border-white/[0.06] p-0.5 overflow-x-auto max-w-full max-md:w-full max-md:order-none ${SWIPE_ROW}`}
              >
                <SlidingPill activeKey={filter} className="bg-white/[0.13] shadow-sm" />
                {FILTERS.map((f) => (
                  <button
                    key={f.id || 'all'}
                    onClick={() => setFilter(f.id)}
                    data-active={filter === f.id}
                    className={`apple-press relative z-10 px-3.5 py-1.5 rounded-full text-[13px] whitespace-nowrap transition-colors ${
                      filter === f.id ? 'text-white font-medium' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <button onClick={() => setOverdue((v) => !v)} aria-pressed={overdue} className={`lg:hidden max-md:order-2 ${toggle(overdue)}`}>
                Overdue
              </button>
              <DarkSelect
                className="max-md:order-1 filter-round"
                ariaLabel="Filter by category"
                value={category}
                onChange={setCategory}
                options={[
                  { value: '', label: 'All categories' },
                  ...CATEGORIES.map((c) => ({ value: c, label: capital(c) })),
                ]}
              />
              <div className="max-md:-order-1 max-md:w-full flex items-center justify-end gap-2 md:flex-1 md:min-w-[220px] md:ml-auto lg:justify-start">
              <label className="relative flex-1 min-w-0 md:max-w-xs">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search #TKT, name, email…"
                  aria-label="Search tickets"
                  className="w-full h-9 max-md:h-[34px] rounded-full bg-white/[0.06] border border-white/[0.06] pl-9 pr-3 text-base max-md:placeholder:text-[14px] md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.18] transition-colors"
                />
              </label>
              {/* One tap starts selecting, as on the Contacts page. */}
              <div className="pick-card inline-flex items-center h-9 max-md:h-[34px] rounded-full border shrink-0" data-open={selecting}>
                <button
                  type="button"
                  disabled={!selecting && !bulk.shown.length}
                  onClick={() => (selecting ? bulk.toggleAll() : bulk.start())}
                  aria-label={
                    selecting ? (bulk.all ? 'Clear selection' : `Select all ${bulk.most}`) : 'Select tickets'
                  }
                  title={selecting ? undefined : 'Select tickets to change together'}
                  className="apple-press inline-flex items-center h-full px-[8px] rounded-full text-[12.5px] font-medium text-zinc-200 disabled:opacity-40"
                >
                  <PickMark on={!selecting || bulk.all} some={selecting && !bulk.all && bulk.chosen.length > 0} />
                  <span className="pick-reveal" data-open={selecting}>
                    <span className="whitespace-nowrap tabular-nums">
                      <span className="block pl-2">
                        {bulk.chosen.length ? `${bulk.chosen.length} selected` : 'Select all'}
                      </span>
                    </span>
                  </span>
                </button>
                <span className="pick-reveal" data-open={selecting}>
                  <span>
                    <span className="flex items-center pr-[3px]">
                      <button
                        type="button"
                        onClick={bulk.stop}
                        aria-label="Stop selecting"
                        title="Done"
                        className="apple-press w-7 h-7 rounded-full flex items-center justify-center shrink-0 bg-white/[0.08] hover:bg-white/[0.14] text-zinc-300"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  </span>
                </span>
              </div>
              </div>
            </div>
          )}
          {view === 'list' && <TicketBulkBar bulk={bulk} teams={teams} me={me} />}
        </div>

        {/* Only this part scrolls: the reports, or the ticket list inside its own rounded box. */}
        <div className={`flex-1 min-h-0 flex flex-col ${view === 'list' ? 'px-3 md:px-4 pb-3 md:pb-4' : ''}`}>
        <div
          ref={scrollRef}
          data-zoom-scroll
          className={`flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar relative ${
            view === 'list' ? 'ticket-list bg-white/[0.04] border border-white/[0.03] rounded-[22px]' : ''
          }`}
        >
          {view === 'reports' ? (
            <div className="px-3 md:px-4 pb-3 md:pb-4">
              <TicketReportCard projectId={projectId} />
            </div>
          ) : (
            <>
              {tickets === null ? (
                <BoneRows count={8} lead="none" boxed={false} label="Loading tickets" />
              ) : tickets.length === 0 ? (
                <EmptyState
                  icon={TicketIcon}
                  title={emptyTitle}
                  text={
                    filtered
                      ? 'Your filters are hiding the rest.'
                      : 'When a visitor raises a ticket from the chatbot, or a teammate creates one in the Inbox, it shows up here.'
                  }
                  action={
                    filtered
                      ? {
                          label: 'Clear filters',
                          onClick: () => {
                            setFilter('active');
                            setOverdue(false);
                            setFolder('all');
                            setCategory('');
                            setQ('');
                          },
                        }
                      : undefined
                  }
                />
              ) : (
                <div className="arrive" data-selecting={selecting}>
                  {blocks.map((block) => (
                  <TicketBlock
                    key={block.key}
                    tickets={block.tickets}
                    row={(saved) => {
                    const t = bulk.preview(saved);
                    const due = dueLabel(t, now);
                    return (
                      <TicketRow
                        key={t.id}
                        t={t}
                        team={teamOf(t.team_id)}
                        due={due?.text ?? null}
                        late={Boolean(due?.overdue)}
                        phone={phone}
                        selecting={selecting}
                        on={selecting && bulk.picked.has(t.id)}
                        leaving={bulk.leaves(saved)}
                        onPress={onPress}
                      />
                    );
                    }}
                  />
                  ))}
                  {hasMore && tickets.length < MOST ? (
                    <div ref={endRef} className="h-12 flex items-center justify-center text-xs text-zinc-500">
                      {moreFailed ? (
                        <button type="button" onClick={() => void loadMore()} className="font-medium text-sky-300 hover:text-sky-200">
                          Couldn’t load older tickets. Try again
                        </button>
                      ) : (
                        'Loading older tickets…'
                      )}
                    </div>
                  ) : (
                    statusCount(filter) > tickets.length &&
                    tickets.length >= MOST && (
                      <div className="px-4 py-3 text-center text-xs text-zinc-500">
                        Showing the newest {tickets.length} of {statusCount(filter)}. Search or filter to find older ones.
                      </div>
                    )
                  )}
                </div>
              )}
            </>
          )}
          <OverlayScrollbar keep="tickets" bottomInset={16} topInset={view === 'list' ? 16 : 0} />
        </div>
        </div>
      </main>
      {bulk.ui}
    </div>
  );
}
