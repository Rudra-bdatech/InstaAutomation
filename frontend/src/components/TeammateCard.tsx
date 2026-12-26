import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, MoreHorizontal, type LucideIcon } from 'lucide-react';
import { api } from '../api';
import { useLiveReload } from '../live';
import { smallPhoto } from '../smallPhoto';
import { MobileBottomSheet } from './MobileBottomSheet';
import { usePhone } from './SwipeChatRow';
import { TeamIcon } from './teamIcons';

/** Someone who can answer chats in the selected project. */
export interface ProjectPerson {
  username: string;
  display_name: string;
  role: 'admin' | 'manager' | 'agent';
  /** Has HelpAssist open right now, on any page. */
  online: boolean;
  /** Switched "Take new chats" off. */
  away: boolean;
  avatar_url?: string | null;
  open_chats: number;
  open_tickets: number;
  teams: { id: number; name: string; icon?: string | null; color?: string | null }[];
}

/** Whose chats or tickets another page should show. */
export interface PersonRef {
  username: string;
  name: string;
  you?: boolean;
}

export type OpenWork = (list: 'chats' | 'tickets', person: PersonRef) => void;

const REFRESH_MS = 20_000;
/** Also when a chat or ticket changes hands, someone goes Away, or access changes. */
const TEAM_NEWS = /^(team|account|projects|lead|ticket|conversation|handover|agent\.away|reconnected)\b/;

/** The selected project's people, kept up to date while the page is on screen. */
export function useProjectPeople() {
  const [people, setPeople] = useState<ProjectPerson[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await api('/api/inbox/team');
      if (!res.ok) throw new Error();
      setPeople(await res.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    const refresh = () => {
      if (!document.hidden) void load();
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);
  useLiveReload(load, { when: TEAM_NEWS });
  return { people, failed, load };
}

/** "4 people · 2 online", beside the page's title. */
export function TeamCount({ total, people }: { total: number; people: ProjectPerson[] | null }) {
  if (!people) return null;
  const online = people.filter((p) => p.online).length;
  return (
    <span className="text-[13px] text-zinc-400 whitespace-nowrap">
      {total} {total === 1 ? 'person' : 'people'} · {online} online
    </span>
  );
}

export const TEAM_GRID = 'arrive grid gap-3 grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(270px,1fr))]';
export const chipCls =
  'inline-flex items-center gap-1.5 max-w-full text-[11px] leading-4 px-2.5 py-1 rounded-full bg-white/[0.06] text-zinc-300';

export type CardStatus = 'online' | 'away' | 'offline' | 'invited' | 'disabled' | null;

export function statusOf(person: ProjectPerson | undefined): CardStatus {
  return !person ? null : person.away ? 'away' : person.online ? 'online' : 'offline';
}

const STATUS: Record<Exclude<CardStatus, null>, { label: string; text: string; dot?: string; hint?: string }> = {
  online: { label: 'Online', text: 'text-emerald-400', dot: 'bg-emerald-400', hint: 'Has HelpAssist open right now' },
  away: { label: 'Away', text: 'text-amber-400', dot: 'bg-amber-400', hint: 'Isn’t taking new chats' },
  offline: { label: 'Offline', text: 'text-zinc-400', dot: 'bg-zinc-500', hint: 'Doesn’t have HelpAssist open' },
  invited: { label: 'Invite pending', text: 'text-amber-400' },
  disabled: { label: 'Disabled', text: 'text-rose-400' },
};

export interface CardAction {
  label: string;
  icon: LucideIcon;
  danger?: boolean;
  onClick: () => void;
}

function Face({ name, url, status }: { name: string; url?: string | null; status: CardStatus }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  const look = status ? STATUS[status] : null;
  return (
    <div className="relative w-12 h-12 shrink-0">
      {url && !broken ? (
        <img
          src={smallPhoto(url)}
          alt=""
          onError={() => setBroken(true)}
          className={`w-full h-full rounded-full object-cover ${status === 'disabled' ? 'opacity-50' : ''}`}
        />
      ) : (
        <div className="w-full h-full rounded-full bg-emerald-500/15 flex items-center justify-center text-lg font-semibold text-emerald-300 uppercase">
          {name.charAt(0)}
        </div>
      )}
      {look?.dot && (
        <span
          title={look.hint}
          className={`team-dot absolute bottom-0 right-0 w-3 h-3 rounded-full transition-colors duration-300 ${look.dot}`}
        />
      )}
    </div>
  );
}

function CardMenu({ name, actions }: { name: string; actions: CardAction[] }) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || phone) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open, phone]);
  const items = (cls: string, icon: string) =>
    actions.map((a) => (
      <button
        key={a.label}
        type="button"
        role="menuitem"
        onClick={() => {
          setOpen(false);
          a.onClick();
        }}
        className={`w-full flex items-center text-left transition-colors ${cls} ${
          a.danger ? 'text-rose-300 hover:bg-rose-500/10' : 'text-zinc-100 hover:bg-white/[0.07]'
        }`}
      >
        <a.icon className={`${icon} shrink-0 ${a.danger ? '' : 'text-zinc-400'}`} />
        {a.label}
      </button>
    ));
  return (
    <div ref={ref} className="relative -mr-1.5 self-start">
      <button
        type="button"
        aria-label={`Actions for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`apple-press w-9 h-9 flex items-center justify-center rounded-full transition-colors hover:text-white hover:bg-white/[0.07] ${
          open ? 'text-white bg-white/[0.07]' : 'text-zinc-400'
        }`}
      >
        <MoreHorizontal className="w-[18px] h-[18px]" />
      </button>
      {phone ? (
        <MobileBottomSheet open={open} onClose={() => setOpen(false)} title={name}>
          <div role="menu" className="mx-3 mb-2 rounded-2xl bg-white/[0.05] overflow-hidden divide-y divide-white/[0.06]">
            {items('gap-3 px-4 min-h-[50px] text-[15px]', 'w-[18px] h-[18px]')}
          </div>
        </MobileBottomSheet>
      ) : (
        open && (
          <div
            role="menu"
            className="team-menu absolute right-0 z-30 mt-1 w-56 rounded-xl bg-[#232327] border border-white/[0.08] p-1 shadow-[0_12px_40px_rgba(0,0,0,0.5)]"
          >
            {items('gap-2.5 px-2.5 py-2 rounded-lg text-[13px]', 'w-3.5 h-3.5')}
          </div>
        )
      )}
    </div>
  );
}

function Count({ value, one, many, onOpen }: { value?: number; one: string; many: string; onOpen?: () => void }) {
  const box = 'rounded-2xl bg-white/[0.06] px-3 py-2.5';
  const inside = (
    <>
      <span className="block text-xl font-semibold tracking-[-0.02em] tabular-nums leading-6 text-white">{value ?? '–'}</span>
      <span className="block text-xs text-zinc-400">{value === 1 ? one : many}</span>
    </>
  );
  // Nothing to open: just a number.
  if (!onOpen || !value) return <div className={box}>{inside}</div>;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`${box} apple-press group relative text-left transition-colors hover:bg-white/[0.09]`}
    >
      {inside}
      <ChevronRight
        aria-hidden
        className="absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 group-hover:text-zinc-200 transition-colors"
      />
    </button>
  );
}

/** One teammate: who they are, whether they are there, and how much they have open. */
export function TeammateCard({
  name,
  avatarUrl,
  role,
  you,
  status,
  counts,
  onOpen,
  chips,
  teams = [],
  actions = [],
  children,
}: {
  name: string;
  avatarUrl?: string | null;
  role: 'admin' | 'manager' | 'agent';
  you?: boolean;
  status: CardStatus;
  /** Left out for people with nothing to count, like someone who hasn't joined yet. */
  counts?: { chats?: number; tickets?: number };
  /** Opens the chats or tickets behind a number. */
  onOpen?: (list: 'chats' | 'tickets') => void;
  chips?: ReactNode;
  teams?: ProjectPerson['teams'];
  actions?: CardAction[];
  /** Shown in place of the numbers (or below them): a note, a button, a question. */
  children?: ReactNode;
}) {
  const look = status ? STATUS[status] : null;
  return (
    <article
      aria-label={name}
      className="min-w-0 flex flex-col gap-3.5 bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-4"
    >
      <div className="flex items-center gap-3">
        <Face name={name} url={avatarUrl} status={status} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span title={name} className="truncate text-[15px] leading-5 font-semibold text-white">{name}</span>
            {you && (
              <span className="shrink-0 text-[11px] leading-4 px-1.5 rounded-full bg-white/[0.1] text-zinc-200">You</span>
            )}
          </div>
          <div className="mt-0.5 text-[13px] leading-[18px] text-zinc-400 truncate">
            {look && (
              <>
                <span title={look.hint} className={look.text}>{look.label}</span>
                <span aria-hidden> · </span>
              </>
            )}
            {role === 'admin' ? 'Admin' : role === 'manager' ? 'Project manager' : 'Agent'}
          </div>
        </div>
        {actions.length > 0 && <CardMenu name={name} actions={actions} />}
      </div>
      {counts && (
        <div className="grid grid-cols-2 gap-2">
          <Count value={counts.chats} one="open chat" many="open chats" onOpen={onOpen && (() => onOpen('chats'))} />
          <Count
            value={counts.tickets}
            one="open ticket"
            many="open tickets"
            onOpen={onOpen && (() => onOpen('tickets'))}
          />
        </div>
      )}
      {children}
      {(teams.length > 0 || chips) && (
        <div className="flex flex-wrap gap-1.5">
          {teams.map((t) => (
            <span key={t.id} title="Team" className={chipCls}>
              <TeamIcon team={t} size="xs" className="!rounded-full -ml-1" />
              <span className="truncate">{t.name}</span>
            </span>
          ))}
          {chips}
        </div>
      )}
    </article>
  );
}
