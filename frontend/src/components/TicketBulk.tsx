import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { PickDrop } from './PickDrop';
import { DarkSelect } from './DarkSelect';
import type { InboxTeam } from './InboxTeams';
import { TeamIcon } from './teamIcons';
import { Toast } from './Toast';
import { CATEGORIES, STATUS_LABEL, type Ticket, type TicketStatus } from './tickets';
import { useStillRows } from '../stillRows';

/** What changes: exactly one of these. */
type Change = Partial<Pick<Ticket, 'status' | 'assignee' | 'team_id' | 'category'>>;

/** A change waits this long before it is saved, so Undo can stop it before a customer hears. */
const HOLD_MS = 6000;
/** A deleted row folds away before the list is read again (.contact-row). */
const FOLD_MS = 320;
/** The server changes at most this many at once. */
export const MAX_PICKED = 200;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const isActive = (s: TicketStatus) => s === 'open' || s === 'pending';

interface Held {
  ids: ReadonlySet<number>;
  change: Change;
  text: string;
  saving?: boolean;
}

/** Ticking several tickets and changing them together. */
export function useBulkTickets({
  projectId,
  tickets,
  belongs,
  reload,
}: {
  projectId: number;
  tickets: Ticket[] | null;
  /** Would this ticket be in the list on screen? */
  belongs: (t: Ticket) => boolean;
  reload: () => Promise<void>;
}) {
  const [selecting, setSelecting] = useState(false);
  useStillRows(selecting);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [held, setHeld] = useState<Held | null>(null);
  const [asking, setAsking] = useState<{ change: Change; done: string; title: string; message: string; verb: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [gone, setGone] = useState<ReadonlySet<number>>(new Set());
  const waiting = useRef<{ held: Held; timer: number } | null>(null);
  const mounted = useRef(true);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  const preview = (t: Ticket): Ticket => (held?.ids.has(t.id) ? { ...t, ...held.change } : t);
  /** The change takes this ticket out of the list on screen: its row folds away. */
  const leaves = (t: Ticket) => gone.has(t.id) || (Boolean(held?.ids.has(t.id)) && !belongs(preview(t)));
  const shown = (tickets ?? []).filter((t) => !leaves(t));
  // Only what the filters show right now is changed, never a hidden pick.
  const chosen = shown.filter((t) => picked.has(t.id));
  const all = shown.length > 0 && chosen.length >= Math.min(shown.length, MAX_PICKED);

  const save = async (work: Held) => {
    try {
      // Not api(): it must go to the project these tickets are from, also when that was
      // switched, and still arrive when the page is being closed.
      const res = await fetch('/api/tickets/bulk', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', 'X-Project-Id': String(projectId) },
        body: JSON.stringify({ ids: [...work.ids], ...work.change }),
      });
      const data = await res.json().catch(() => null);
      if (!mounted.current) return;
      if (!res.ok) {
        setNote(typeof data?.detail === 'string' ? data.detail : 'Couldn’t change the tickets. Try again.');
      } else if (data?.skipped?.length) {
        const skipped = data.skipped as { number: string; open_number: string }[];
        setNote(
          skipped.length === 1
            ? `#${skipped[0].number} stayed as it was: that customer already has #${skipped[0].open_number} open`
            : `${count(skipped.length, 'ticket')} stayed as they were: those customers already have one open`,
        );
      }
      await reloadRef.current();
    } catch {
      if (mounted.current) setNote('Couldn’t reach the server. The tickets are unchanged.');
    }
    // The list now has the saved change (or, after an error, the old state again).
    if (mounted.current) setHeld((cur) => (cur?.ids === work.ids ? null : cur));
  };

  /** Saves a waiting change now instead of when its time is up. */
  const flush = async () => {
    const w = waiting.current;
    if (!w) return;
    window.clearTimeout(w.timer);
    waiting.current = null;
    if (mounted.current) setHeld((cur) => (cur?.ids === w.held.ids ? { ...cur, saving: true } : cur));
    await save(w.held);
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    mounted.current = true;
    // Leaving the page doesn't drop the change.
    const onHide = () => void flushRef.current();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      mounted.current = false;
      void flushRef.current();
    };
  }, []);

  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 6000);
    return () => window.clearTimeout(t);
  }, [note]);

  const stop = () => {
    setSelecting(false);
    setPicked(new Set());
  };
  useEffect(() => {
    if (!selecting || asking || confirming || deleting) return;
    const onKey = (e: KeyboardEvent) => {
      // Escape first closes an open menu.
      if (e.key === 'Escape' && !document.querySelector('[aria-haspopup="listbox"][aria-expanded="true"]')) stop();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selecting, asking, confirming, deleting]);

  const apply = (change: Change, done: string) => {
    if (!chosen.length) return;
    void flush(); // one change waits at a time
    const work: Held = { ids: new Set(chosen.map((t) => t.id)), change, text: `${count(chosen.length, 'ticket')} ${done}` };
    setNote(null);
    setHeld(work);
    waiting.current = { held: work, timer: window.setTimeout(() => void flushRef.current(), HOLD_MS) };
    stop();
  };

  const undo = () => {
    if (waiting.current) window.clearTimeout(waiting.current.timer);
    waiting.current = null;
    setHeld(null);
  };

  /** For good: no waiting and no Undo, so it is asked first. */
  const remove = async () => {
    const ids = chosen.map((t) => t.id);
    setConfirming(false);
    if (!ids.length) return;
    setNote(null);
    setDeleting(true);
    await flush(); // a change still waiting goes first
    try {
      // Not api(): the project must stay the one these tickets are from, even if it's switched.
      const res = await fetch('/api/tickets/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Project-Id': String(projectId) },
        body: JSON.stringify({ ids }),
      });
      if (!res.ok) throw new Error();
    } catch {
      if (!mounted.current) return;
      setDeleting(false);
      setNote('Couldn’t delete the tickets. Try again.');
      return;
    }
    if (!mounted.current) return;
    setGone(new Set(ids));
    setDeleting(false);
    stop();
    setNote(`${count(ids.length, 'ticket')} deleted`);
    await new Promise((done) => window.setTimeout(done, FOLD_MS));
    if (mounted.current) await reloadRef.current();
    if (mounted.current) setGone(new Set());
  };

  const setStatus = (status: TicketStatus) => {
    const done = status === 'pending' ? 'now waiting on the customer' : status === 'open' ? 'opened' : status;
    // Resolving and reopening write to the customer.
    const told = new Set(
      chosen
        .filter((t) => (status === 'resolved' ? t.status !== 'resolved' : isActive(status) && !isActive(t.status)))
        .map((t) => t.subscriber_id),
    ).size;
    if (!told) {
      apply({ status }, done);
      return;
    }
    const many = count(chosen.length, 'ticket');
    const who = `${count(told, 'customer')} ${told === 1 ? 'gets' : 'get'} a message that their ticket is`;
    setAsking({
      change: { status },
      done,
      title: status === 'resolved' ? `Resolve ${many}?` : `Reopen ${many}?`,
      message:
        status === 'resolved'
          ? `${who} solved, and can rate it. Their ${told === 1 ? 'chat is' : 'chats are'} closed too.`
          : `${who} open again.`,
      verb: status === 'resolved' ? 'Resolve' : 'Reopen',
    });
  };

  const ui: ReactNode = (
    <>
      <ConfirmDialog
        open={asking !== null}
        title={asking?.title ?? ''}
        message={asking?.message}
        confirmLabel={asking?.verb}
        destructive={false}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking) apply(asking.change, asking.done);
          setAsking(null);
        }}
      />
      <ConfirmDialog
        open={confirming}
        title={`Delete ${count(chosen.length, 'ticket')}?`}
        message="Notes and history are deleted too. The customers and their chats stay, and nobody gets a message. This can't be undone."
        onConfirm={() => void remove()}
        onCancel={() => setConfirming(false)}
      />
      {held && !held.saving ? (
        <Toast text={held.text} action="Undo" onAction={undo} />
      ) : note ? (
        <Toast text={note} />
      ) : null}
    </>
  );

  return {
    selecting,
    start: () => setSelecting(true),
    stop,
    picked,
    toggle: (id: number) => {
      if (!picked.has(id) && chosen.length >= MAX_PICKED) {
        setNote(`You can change ${MAX_PICKED} tickets at a time`);
        return;
      }
      setPicked((cur) => {
        const next = new Set(cur);
        if (!next.delete(id)) next.add(id);
        return next;
      });
    },
    toggleAll: () => {
      if (!all && shown.length > MAX_PICKED) setNote(`Picked the newest ${MAX_PICKED}: that is the most at a time`);
      setPicked(all ? new Set() : new Set(shown.slice(0, MAX_PICKED).map((t) => t.id)));
    },
    /** How many "Select all" picks. */
    most: Math.min(shown.length, MAX_PICKED),
    shown,
    chosen,
    all,
    preview,
    leaves,
    apply,
    setStatus,
    askDelete: () => setConfirming(true),
    deleting,
    ui,
  };
}

const NOBODY = '__nobody__';
const pick =
  'filter-round min-w-0 max-md:flex-1 [&>button]:max-md:px-2 [&>button]:max-md:justify-center max-md:[&>button>svg]:hidden';

/** The choices for the ticked tickets, under the filters. */
export function TicketBulkBar({
  bulk,
  teams,
  me,
}: {
  bulk: ReturnType<typeof useBulkTickets>;
  teams: InboxTeam[];
  me: string | null;
}) {
  const [people, setPeople] = useState<{ username: string; display_name: string }[]>([]);
  const { selecting } = bulk;
  useEffect(() => {
    if (!selecting) return;
    api('/api/inbox/team')
      .then((r) => (r.ok ? r.json() : []))
      .then(setPeople)
      .catch(() => undefined);
  }, [selecting]);
  const off = bulk.chosen.length === 0 || bulk.deleting;
  const name = (username: string) =>
    username === me ? 'you' : (people.find((p) => p.username === username)?.display_name ?? username);
  return (
    // The negative margin cancels the page's gap: closed, it takes no room at all.
    <PickDrop open={selecting} className="-mt-3">
      <div className="pt-3 flex flex-wrap items-center gap-2">
        <DarkSelect
          className={pick}
          ariaLabel="Set status"
          placeholder="Status"
          disabled={off}
          value=""
          onChange={(v) => bulk.setStatus(v as TicketStatus)}
          options={(Object.keys(STATUS_LABEL) as TicketStatus[]).map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
        />
        <DarkSelect
          className={pick}
          ariaLabel="Assign to"
          placeholder="Assign"
          disabled={off}
          value=""
          onChange={(v) =>
            v === NOBODY ? bulk.apply({ assignee: null }, 'unassigned') : bulk.apply({ assignee: v }, `assigned to ${name(v)}`)
          }
          options={[
            ...(me ? [{ value: me, label: 'Me' }] : []),
            ...people.filter((p) => p.username !== me).map((p) => ({ value: p.username, label: p.display_name })),
            { value: NOBODY, label: 'Nobody' },
          ]}
        />
        {teams.length > 0 && (
          <DarkSelect
            className={pick}
            ariaLabel="Send to team"
            placeholder="Team"
            disabled={off}
            value=""
            onChange={(v) =>
              v === NOBODY
                ? bulk.apply({ team_id: null }, 'without a team now')
                : bulk.apply({ team_id: Number(v) }, `sent to ${teams.find((t) => String(t.id) === v)?.name ?? 'the team'}`)
            }
            options={[
              ...teams.map((t) => ({ value: String(t.id), label: t.name, icon: <TeamIcon team={t} size="xs" /> })),
              { value: NOBODY, label: 'No team' },
            ]}
          />
        )}
        <DarkSelect
          className={pick}
          ariaLabel="Set category"
          placeholder="Category"
          disabled={off}
          value=""
          onChange={(v) => bulk.apply({ category: v }, `moved to ${v[0].toUpperCase()}${v.slice(1)}`)}
          options={CATEGORIES.map((c) => ({ value: c, label: c[0].toUpperCase() + c.slice(1) }))}
        />
      </div>
    </PickDrop>
  );
}
