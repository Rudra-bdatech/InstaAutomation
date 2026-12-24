import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRightLeft, Check, CircleDashed } from 'lucide-react';
import { api, jsonBody } from '../api';
import { useInboxTeams } from './InboxTeams';
import { MobileBottomSheet } from './MobileBottomSheet';
import { usePhone } from './SwipeChatRow';
import { TeamIcon } from './teamIcons';
import { smallPhoto } from '../smallPhoto';
import { statusOf, type CardAction, type ProjectPerson } from './TeammateCard';

interface Work {
  chats: number;
  tickets: number;
}

interface Overview {
  /** Open work per username, also of people who can't sign in any more. */
  work: Record<string, Work>;
  /** Handed-over work that can be taken back, and who has it (null: nobody). */
  lent: Record<string, Work & { with: (string | null)[] }>;
}

interface Owner {
  username: string;
  name: string;
  you: boolean;
}

/** "2 chats and 1 ticket" */
export function workText({ chats, tickets }: Work, open = false): string {
  const part = (n: number, word: string) => (n ? `${n} ${open ? 'open ' : ''}${word}${n === 1 ? '' : 's'}` : '');
  return [part(chats, 'chat'), part(tickets, 'ticket')].filter(Boolean).join(' and ');
}

const total = (w: Work | undefined) => (w ? w.chats + w.tickets : 0);

async function send<T>(path: string, body?: unknown): Promise<T> {
  const res = await api(`/api/inbox/handover${path}`, { method: 'POST', ...(body ? jsonBody(body) : {}) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(typeof data?.detail === 'string' ? data.detail : 'That didn’t work. Try again.');
  return data as T;
}

const errorText = (e: unknown) =>
  e instanceof TypeError || !(e instanceof Error) ? 'Couldn’t reach the server. Check your connection.' : e.message;

export const smallBtn =
  'apple-press min-h-[36px] text-[13px] font-medium px-3.5 rounded-full bg-white/[0.06] text-white hover:bg-white/[0.09] disabled:opacity-50';

/** Handing over a teammate's open work, for the Team page (admins: anyone's, agents: their own). */
export function useHandOver({
  people,
  reload,
  currentUsername,
}: {
  people: ProjectPerson[] | null;
  /** Fetch the cards' numbers again. */
  reload: () => Promise<void>;
  currentUsername: string;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [giving, setGiving] = useState<Owner | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; undoId?: string } | null>(null);
  const asked = useRef(0);
  const running = useRef(false); // fast double clicks arrive before the button turns off

  const load = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const res = await api('/api/inbox/handover');
      const data = res.ok ? await res.json() : null;
      if (data && mine === asked.current) setOverview(data);
    } catch {
      /* offline: the next refresh brings it */
    }
  }, []);
  // The cards refresh every 20 seconds; this keeps up with them.
  useEffect(() => {
    if (people) void load();
  }, [people, load]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.undoId ? 10_000 : 4_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const refresh = () => Promise.all([load(), reload()]);

  const run = async (key: string, work: () => Promise<string | null>) => {
    if (running.current) return;
    running.current = true;
    setBusy(key);
    try {
      const text = await work();
      if (text) setToast({ text });
      await refresh();
    } catch (e) {
      setToast({ text: errorText(e) });
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const takeBack = (owner: Owner) =>
    run(owner.username, async () => {
      const moved = await send<Work>('/take-back', { owner: owner.username });
      return total(moved)
        ? `${workText(moved)} back with ${owner.you ? 'you' : owner.name}`
        : 'Nothing left to take back';
    });
  const leave = (owner: Owner) =>
    run(owner.username, async () => {
      await send('/leave', { owner: owner.username });
      return null;
    });
  const undo = (undoId: string) => {
    setToast(null);
    return run('undo', async () => {
      const moved = await send<Work>(`/${undoId}/undo`);
      return total(moved) ? `Undone: ${workText(moved)} moved back` : 'Nothing to undo: the work has changed since';
    });
  };

  const ownerOf = (username: string, name: string): Owner => ({ username, name, you: username === currentUsername });

  /** The card menu's entry, when there is something to hand over. */
  const action = (username: string, name: string): CardAction[] =>
    total(overview?.work[username])
      ? [
          {
            label: username === currentUsername ? 'Hand over my work' : 'Hand over work',
            icon: ArrowRightLeft,
            onClick: () => setGiving(ownerOf(username, name)),
          },
        ]
      : [];

  /** On the owner's card: what others are looking after for them. */
  const lentNote = (username: string, name: string): ReactNode => {
    const lent = overview?.lent[username];
    if (!lent || !total(lent)) return null;
    const owner = ownerOf(username, name);
    const names = lent.with.filter((w): w is string => w !== null);
    const one = total(lent) === 1;
    const where = names.length
      ? `with ${names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(' and ')}${
          names.length < lent.with.length ? ', or unassigned' : ''
        }`
      : 'unassigned';
    return (
      <div className="space-y-2.5">
        <p className="text-[13px] leading-[18px] text-zinc-300">
          {owner.you ? 'Your ' : `${name}’s `}
          {workText(lent)} {one ? 'is' : 'are'} {where}.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy !== null} onClick={() => void takeBack(owner)} className={smallBtn}>
            {busy === username ? 'Moving…' : one ? 'Take it back' : 'Take them back'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void leave(owner)}
            title="Leave the work where it is and stop asking"
            className="apple-press min-h-[36px] text-[13px] px-2.5 rounded-full text-zinc-400 hover:text-white disabled:opacity-50"
          >
            {one ? 'Leave it' : 'Leave them'}
          </button>
        </div>
      </div>
    );
  };

  const ui = (
    <>
      <HandOverWindow
        owner={giving}
        work={giving ? overview?.work[giving.username] : undefined}
        people={people ?? []}
        onClose={() => setGiving(null)}
        onDone={(text, undoId) => {
          setGiving(null);
          setToast({ text, undoId });
          void refresh();
        }}
      />
      {toast &&
        createPortal(
          <div
            role="status"
            className="fixed z-[110] left-1/2 -translate-x-1/2 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] md:bottom-6 w-max max-w-[calc(100vw-2rem)]"
          >
            <div className="ios-view-push flex items-center gap-3 rounded-[22px] bg-[#2a2a2e] border border-white/[0.1] shadow-[0_12px_40px_rgba(0,0,0,0.45)] pl-4 pr-1.5 min-h-[44px] text-[13px] text-white">
              <span className="py-2 pr-2.5">{toast.text}</span>
              {toast.undoId && (
                <button
                  type="button"
                  onClick={() => void undo(toast.undoId!)}
                  className="apple-press shrink-0 min-h-[36px] px-3.5 rounded-full font-semibold text-sky-400 hover:bg-white/[0.07]"
                >
                  Undo
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );

  return { overview, action, lentNote, ui, open: (username: string, name: string) => setGiving(ownerOf(username, name)) };
}

type Choice = `user:${string}` | `team:${number}` | 'nobody';

function HandOverWindow({
  owner,
  work,
  people,
  onClose,
  onDone,
}: {
  owner: Owner | null;
  work: Work | undefined;
  people: ProjectPerson[];
  onClose: () => void;
  onDone: (text: string, undoId?: string) => void;
}) {
  const phone = usePhone();
  const { teams, reload } = useInboxTeams();
  // Keep the last person on screen while the sheet slides away.
  const last = useRef<Owner | null>(null);
  if (owner) last.current = owner;
  const shown = owner ?? last.current;
  const [chats, setChats] = useState(true);
  const [tickets, setTickets] = useState(true);
  const [to, setTo] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false); // fast double clicks arrive before the button turns off
  const titleId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const username = owner?.username;

  useEffect(() => {
    if (!username) return;
    setChats(true);
    setTickets(true);
    setTo(null);
    setError(null);
    void reload();
  }, [username, reload]);

  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  useEffect(() => {
    if (!username || phone) return;
    const before = document.activeElement as HTMLElement | null;
    boxRef.current?.focus();
    return () => before?.focus?.();
  }, [username, phone]);
  useEffect(() => {
    if (!username || phone) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [username, phone, close]);

  if (!shown) return null;
  const has = work ?? { chats: 0, tickets: 0 };
  const picked = { chats: chats ? has.chats : 0, tickets: tickets ? has.tickets : 0 };

  const submit = async () => {
    if (!to || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const moved = await send<Work & { undo_id: string | null }>('', {
        owner: shown.username,
        chats: picked.chats > 0,
        tickets: picked.tickets > 0,
        to_user: to.startsWith('user:') ? to.slice(5) : null,
        to_team: to.startsWith('team:') ? Number(to.slice(5)) : null,
      });
      const name =
        to === 'nobody'
          ? 'Unassigned'
          : to.startsWith('team:')
            ? teams.find((t) => `team:${t.id}` === to)?.name
            : people.find((p) => `user:${p.username}` === to)?.display_name;
      if (total(moved)) onDone(`${workText(moved)} moved to ${name}`, moved.undo_id ?? undefined);
      else onDone('Nothing left to hand over');
    } catch (e) {
      setError(errorText(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const tick = (on: boolean, set: (v: boolean) => void, text: string) => (
    <label className="flex items-center gap-3 px-3.5 min-h-[44px] text-[14px] text-zinc-100 cursor-pointer">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} className="accent-sky-500 w-4 h-4" />
      {text}
    </label>
  );
  const choice = (id: Choice, icon: ReactNode, label: string, detail?: ReactNode) => (
    <button
      key={id}
      type="button"
      role="radio"
      aria-checked={to === id}
      onClick={() => setTo(id)}
      className={`w-full flex items-center gap-3 px-3.5 min-h-[48px] text-left transition-colors ${
        to === id ? 'bg-sky-500/[0.16]' : 'hover:bg-white/[0.05]'
      }`}
    >
      <span className="w-7 h-7 shrink-0 flex items-center justify-center">{icon}</span>
      <span className="flex-1 min-w-0 truncate text-[14px] text-white">{label}</span>
      {detail && <span className="shrink-0 text-[12px] text-zinc-400">{detail}</span>}
      <Check className={`w-4 h-4 shrink-0 text-sky-400 ${to === id ? '' : 'invisible'}`} strokeWidth={2.75} />
    </button>
  );
  const group = 'rounded-2xl bg-white/[0.06] overflow-hidden divide-y divide-white/[0.06]';
  const chosen = people.find((p) => `user:${p.username}` === to);

  const body = (
    <div className="flex flex-col min-h-0 gap-3">
      <div className={`${group} shrink-0`}>
        {has.chats > 0 && tick(chats, setChats, workText({ chats: has.chats, tickets: 0 }, true))}
        {has.tickets > 0 && tick(tickets, setTickets, workText({ chats: 0, tickets: has.tickets }, true))}
        {total(has) === 0 && <p className="px-3.5 py-3 text-[14px] text-zinc-400">Nothing open right now.</p>}
      </div>
      <div className="px-1 -mb-1.5 text-[12px] text-zinc-400 shrink-0">Give to</div>
      <div
        role="radiogroup"
        aria-label="Give to"
        className={`${group} md:overflow-y-auto md:overscroll-contain no-scrollbar md:min-h-[96px]`}
      >
        {people
          .filter((p) => p.username !== shown.username)
          .map((p) => {
            const status = statusOf(p);
            return choice(
              `user:${p.username}`,
              p.avatar_url ? (
                <img src={smallPhoto(p.avatar_url)} alt="" className="w-7 h-7 rounded-full object-cover" />
              ) : (
                <span className="w-7 h-7 rounded-full bg-emerald-500/15 flex items-center justify-center text-[12px] font-semibold text-emerald-300 uppercase">
                  {p.display_name.charAt(0)}
                </span>
              ),
              p.display_name,
              status === 'online' ? <span className="text-emerald-400">Online</span> : status === 'away' ? <span className="text-amber-400">Away</span> : 'Offline',
            );
          })}
        {teams.map((t) => choice(`team:${t.id}`, <TeamIcon team={t} size="xs" />, t.name, 'Team'))}
        {choice('nobody', <CircleDashed className="w-[18px] h-[18px] text-zinc-400" />, 'Nobody', 'Unassigned')}
      </div>
      {chosen?.away && (
        <p className="px-1 text-[12px] leading-4 text-amber-400 shrink-0">
          {chosen.display_name} is away right now, so customers may have to wait.
        </p>
      )}
      {error && <p role="alert" className="px-1 text-[13px] leading-[18px] text-rose-300 shrink-0">{error}</p>}
      <div className="grid grid-cols-2 gap-2 pt-1 shrink-0">
        <button
          type="button"
          onClick={close}
          disabled={busy}
          className="apple-press min-h-[44px] md:min-h-[38px] rounded-full text-sm font-medium bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={!to || total(picked) === 0 || busy}
          className="apple-press min-h-[44px] md:min-h-[38px] rounded-full text-sm font-medium text-white bg-sky-500 hover:bg-sky-600 disabled:opacity-40"
        >
          {busy ? 'Moving…' : 'Hand over'}
        </button>
      </div>
    </div>
  );
  const title = shown.you ? 'Hand over your work' : `Hand over ${shown.name}’s work`;

  if (phone) {
    return (
      <MobileBottomSheet
        open={owner !== null}
        onClose={close}
        label={title}
        header={<h2 className="px-5 pb-1.5 text-[17px] font-semibold tracking-tight text-white truncate">{title}</h2>}
      >
        <div className="px-2 pb-1">{body}</div>
      </MobileBottomSheet>
    );
  }
  if (!owner) return null;
  return createPortal(
    <div
      onClick={close}
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-[3px] flex items-center justify-center p-4 apple-backdrop"
    >
      <div
        ref={boxRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[24rem] max-h-[min(36rem,calc(100dvh-2rem))] flex flex-col gap-3.5 rounded-[22px] bg-[#232327] border border-white/[0.08] shadow-[0_24px_60px_rgba(0,0,0,0.5)] p-5 apple-enter focus:outline-none"
      >
        <h2 id={titleId} className="shrink-0 text-[16px] font-semibold tracking-[-0.01em] text-white truncate">
          {title}
        </h2>
        {body}
      </div>
    </div>,
    document.body,
  );
}
