import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Trash2, Users, X } from 'lucide-react';
import { DarkSelect } from './DarkSelect';
import type { CustomField, FieldValue } from './CustomFields';
import type { InboxTeam } from './InboxTeams';
import { TeamIcon } from './teamIcons';
import OverlayScrollbar from './OverlayScrollbar';

/* Inbox views: a named, saved set of Inbox filters (personal or shared with the team). */

export type ViewChannel = 'web' | 'instagram' | 'email' | 'whatsapp' | 'telegram';

export interface ViewFilters {
  status: 'open' | 'snoozed' | 'closed' | 'any';
  channels: ViewChannel[];
  tags: string[];
  /** '' anyone, '__me__' whoever opens it, '__none__' unassigned, else a username. */
  assignee: string;
  waiting: 'any' | 'waiting' | 'overdue';
  needs_human: boolean;
  /** Custom chat fields by id: '__set__' filled in, '__empty__' not, or the exact answer
   *  ('yes' / 'no' for yes-no fields). */
  fields?: Record<string, string>;
  /** '' any team, '__mine__' teams the viewer is in, '__none__' no team, else a team id. */
  team?: string;
}

export interface InboxViewItem {
  id: number;
  name: string;
  shared: boolean;
  owner: string;
  mine: boolean;
  can_edit: boolean;
  filters: ViewFilters;
}

export const EMPTY_FILTERS: ViewFilters = {
  status: 'open',
  channels: [],
  tags: [],
  assignee: '',
  waiting: 'any',
  needs_human: false,
  fields: {},
  team: '',
};

function fieldMatches(want: string, value: FieldValue | undefined): boolean {
  const filled = value !== undefined && value !== null && value !== '';
  if (want === '__set__') return filled;
  if (want === '__empty__') return !filled;
  if (!filled) return false;
  if (typeof value === 'boolean') return (value ? 'yes' : 'no') === want;
  return String(value).toLowerCase() === want.toLowerCase();
}

/** Does a chat belong in this view? Blocked chats never do (they have their own folder). */
export function matchesView<
  T extends {
    status?: string;
    channel?: string;
    conversation_status?: 'open' | 'snoozed' | 'closed';
    tags?: string[];
    assigned_to?: string | null;
    current_user?: string;
    waiting_since_ms?: number | null;
    needs_human?: boolean;
    fields?: Record<string, FieldValue>;
    team_id?: number | null;
  },
>(
  t: T,
  f: ViewFilters,
  ctx: {
    me: string | null;
    channelOf: (t: T) => string;
    statusOf: (t: T) => string;
    overdue: (t: T) => boolean;
    /** The project's chat field ids; conditions on other (deleted) fields are skipped. */
    fieldIds?: Set<string>;
    /** Ids of the teams the signed-in person is in. */
    myTeamIds?: Set<number>;
  },
): boolean {
  if (t.status === 'blocked') return false;
  if (f.status !== 'any' && ctx.statusOf(t) !== f.status) return false;
  if (f.channels.length && !f.channels.includes(ctx.channelOf(t) as ViewChannel)) return false;
  if (f.tags.length && !(t.tags ?? []).some((tag) => f.tags.includes(tag))) return false;
  if (f.assignee === '__none__' && t.assigned_to) return false;
  if (f.assignee === '__me__') {
    const me = t.current_user || ctx.me;
    if (!me || t.assigned_to !== me) return false;
  } else if (f.assignee && f.assignee !== '__none__' && t.assigned_to !== f.assignee) return false;
  if (f.waiting === 'waiting' && !t.waiting_since_ms) return false;
  if (f.waiting === 'overdue' && !ctx.overdue(t)) return false;
  if (f.needs_human && !t.needs_human) return false;
  if (f.team === '__none__' && t.team_id) return false;
  if (f.team === '__mine__' && !(t.team_id && ctx.myTeamIds?.has(t.team_id))) return false;
  if (f.team && f.team !== '__none__' && f.team !== '__mine__' && String(t.team_id ?? '') !== f.team) return false;
  for (const [id, want] of Object.entries(f.fields ?? {})) {
    // A view keeps working if one of its fields was deleted: that condition is skipped.
    if (ctx.fieldIds && !ctx.fieldIds.has(id)) continue;
    if (!fieldMatches(want, t.fields?.[id])) return false;
  }
  return true;
}

/** A short line describing a view's conditions, e.g. "Open · Email · #refund · Unassigned". */
export function describeFilters(
  f: ViewFilters,
  people: { username: string; display_name: string }[],
  customFields: CustomField[] = [],
  teams: InboxTeam[] = [],
): string {
  const parts: string[] = [];
  parts.push(f.status === 'any' ? 'Any status' : STATUS_LABEL[f.status]);
  if (f.channels.length) parts.push(f.channels.map((c) => CHANNEL_LABEL[c]).join(', '));
  if (f.tags.length) parts.push(f.tags.map((t) => `#${t}`).join(' '));
  if (f.assignee === '__me__') parts.push('Assigned to me');
  else if (f.assignee === '__none__') parts.push('Unassigned');
  else if (f.assignee) parts.push(`Assigned to ${people.find((p) => p.username === f.assignee)?.display_name ?? f.assignee}`);
  if (f.waiting === 'waiting') parts.push('Waiting for reply');
  if (f.waiting === 'overdue') parts.push('Overdue');
  if (f.needs_human) parts.push('Handed over by bot');
  if (f.team === '__mine__') parts.push('My teams');
  else if (f.team === '__none__') parts.push('No team');
  else if (f.team) parts.push(`Team: ${teams.find((t) => String(t.id) === f.team)?.name ?? 'deleted team'}`);
  for (const [id, want] of Object.entries(f.fields ?? {})) {
    const field = customFields.find((c) => c.id === id);
    if (!field) continue;
    const answer =
      want === '__set__' ? 'filled in' : want === '__empty__' ? 'empty' : want === 'yes' ? 'Yes' : want === 'no' ? 'No' : want;
    parts.push(`${field.label}: ${answer}`);
  }
  return parts.join(' · ');
}

const STATUS_LABEL: Record<Exclude<ViewFilters['status'], 'any'>, string> = {
  open: 'Open',
  snoozed: 'Snoozed',
  closed: 'Closed',
};
const CHANNEL_LABEL: Record<ViewChannel, string> = {
  web: 'Chatbot',
  instagram: 'Instagram',
  email: 'Email',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
};

/* ------------------------------------------------------------------------------------------- */

export interface ViewDraft {
  id?: number;
  name: string;
  shared: boolean;
  filters: ViewFilters;
  canDelete?: boolean;
}

const chip = (on: boolean) =>
  `inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border transition-colors ${
    on
      ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
      : 'bg-transparent border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
  }`;

function Label({ children }: { children: React.ReactNode }) {
  return <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 mb-2">{children}</div>;
}

export function ViewEditor({
  draft,
  tags,
  people,
  customFields = [],
  teams = [],
  count,
  saving,
  error,
  onSave,
  onDelete,
  onClose,
}: {
  draft: ViewDraft;
  /** Tags in use in this project's chats. */
  tags: string[];
  people: { username: string; display_name: string }[];
  /** The project's custom chat fields. */
  customFields?: CustomField[];
  /** The project's teams. */
  teams?: InboxTeam[];
  /** How many loaded chats match the draft right now. */
  count: (f: ViewFilters) => number;
  saving: boolean;
  error: string | null;
  onSave: (d: ViewDraft) => void;
  onDelete: (() => void) | null;
  onClose: () => void;
}) {
  const [d, setD] = useState<ViewDraft>(draft);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (patch: Partial<ViewFilters>) => setD((cur) => ({ ...cur, filters: { ...cur.filters, ...patch } }));
  const toggleIn = <K extends 'channels' | 'tags'>(key: K, value: ViewFilters[K][number]) =>
    setD((cur) => {
      const list = cur.filters[key] as string[];
      const next = list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
      return { ...cur, filters: { ...cur.filters, [key]: next } };
    });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const allTags = Array.from(new Set([...tags, ...d.filters.tags])).sort((a, b) => a.localeCompare(b));
  const matching = count(d.filters);
  const canSave = d.name.trim().length > 0 && !saving;

  return createPortal(
    <div
      onClick={onClose}
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-[3px] flex items-end sm:items-center justify-center sm:p-4 apple-backdrop"
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="view-editor-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (canSave) onSave({ ...d, name: d.name.trim() });
        }}
        className="w-full sm:max-w-md max-h-[92vh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-[#1c1c1f] border border-white/[0.08] shadow-[0_24px_60px_rgba(0,0,0,0.5)] apple-enter"
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <h2 id="view-editor-title" className="text-[15px] font-semibold tracking-[-0.01em] text-white">
            {d.id ? 'Edit view' : 'New view'}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 -mr-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pb-4 space-y-5 overflow-y-auto no-scrollbar relative">
          <OverlayScrollbar topInset={0} />
          <div>
            <Label>Name</Label>
            <input
              value={d.name}
              onChange={(e) => setD({ ...d, name: e.target.value })}
              maxLength={60}
              autoFocus
              placeholder="e.g. Refunds waiting for reply"
              className="w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2]"
            />
          </div>

          <div>
            <Label>Status</Label>
            <div className="flex flex-wrap gap-2">
              {(['open', 'snoozed', 'closed', 'any'] as const).map((s) => (
                <button key={s} type="button" onClick={() => set({ status: s })} className={chip(d.filters.status === s)}>
                  {s === 'any' ? 'Any' : STATUS_LABEL[s]}
                </button>
              ))}
            </div>
          </div>

          <div>
            <Label>Channels</Label>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => set({ channels: [] })} className={chip(d.filters.channels.length === 0)}>
                All
              </button>
              {(['web', 'instagram', 'email'] as const).map((c) => (
                <button key={c} type="button" onClick={() => toggleIn('channels', c)} className={chip(d.filters.channels.includes(c))}>
                  {CHANNEL_LABEL[c]}
                </button>
              ))}
            </div>
          </div>

          <div>
            <Label>Assigned to</Label>
            <DarkSelect
              value={d.filters.assignee}
              onChange={(v) => set({ assignee: v })}
              ariaLabel="Assigned to"
              size="md"
              className="w-full"
              options={[
                { value: '', label: 'Anyone' },
                { value: '__me__', label: 'Me (whoever opens the view)' },
                { value: '__none__', label: 'Nobody (unassigned)' },
                ...people.map((p) => ({ value: p.username, label: p.display_name })),
              ]}
            />
          </div>

          <div>
            <Label>Waiting</Label>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['any', 'Any'],
                  ['waiting', 'Waiting for our reply'],
                  ['overdue', 'Overdue'],
                ] as const
              ).map(([v, label]) => (
                <button key={v} type="button" onClick={() => set({ waiting: v })} className={chip(d.filters.waiting === v)}>
                  {label}
                </button>
              ))}
            </div>
            <label className="mt-3 flex items-center gap-2.5 text-sm text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={d.filters.needs_human}
                onChange={(e) => set({ needs_human: e.target.checked })}
                className="w-4 h-4 accent-sky-500"
              />
              Only chats the bot handed to the team
            </label>
          </div>

          {teams.length > 0 && (
            <div>
              <Label>Team</Label>
              <DarkSelect
                ariaLabel="Team"
                className="w-full"
                value={d.filters.team ?? ''}
                onChange={(v) => set({ team: v })}
                options={[
                  { value: '', label: 'Any team' },
                  { value: '__mine__', label: 'My teams (whoever opens the view)' },
                  { value: '__none__', label: 'No team' },
                  ...teams.map((t) => ({ value: String(t.id), label: t.name, icon: <TeamIcon team={t} size="xs" /> })),
                ]}
              />
            </div>
          )}

          {customFields.length > 0 && (
            <div>
              <Label>Custom fields</Label>
              <div className="space-y-2">
                {customFields.map((cf) => {
                  const current = d.filters.fields?.[cf.id] ?? '';
                  const answers =
                    cf.type === 'select'
                      ? cf.options.map((o) => ({ value: o, label: o }))
                      : cf.type === 'yesno'
                        ? [
                            { value: 'yes', label: 'Yes' },
                            { value: 'no', label: 'No' },
                          ]
                        : [];
                  return (
                    <div key={cf.id} className="flex items-center justify-between gap-3">
                      <span className="text-sm text-zinc-300 truncate">{cf.label}</span>
                      <DarkSelect
                        ariaLabel={`Filter by ${cf.label}`}
                        align="right"
                        className="min-w-[140px] max-w-[200px]"
                        value={current}
                        onChange={(v) => {
                          const next = { ...(d.filters.fields ?? {}) };
                          if (v) next[cf.id] = v;
                          else delete next[cf.id];
                          set({ fields: next });
                        }}
                        options={[
                          { value: '', label: 'Any' },
                          { value: '__set__', label: 'Filled in' },
                          { value: '__empty__', label: 'Empty' },
                          ...answers,
                        ]}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {allTags.length > 0 && (
            <div>
              <Label>Tags {d.filters.tags.length > 1 && <span className="normal-case tracking-normal text-zinc-600">(any of them)</span>}</Label>
              <div className="flex flex-wrap gap-2">
                {allTags.map((t) => (
                  <button key={t} type="button" onClick={() => toggleIn('tags', t)} className={chip(d.filters.tags.includes(t))}>
                    #{t}
                  </button>
                ))}
              </div>
            </div>
          )}

          <label className="flex items-start gap-2.5 rounded-xl bg-black/20 border border-white/[0.06] p-3 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={d.shared}
              onChange={(e) => setD({ ...d, shared: e.target.checked })}
              className="w-4 h-4 mt-0.5 accent-sky-500"
            />
            <span>
              <span className="flex items-center gap-1.5 text-sm text-zinc-200">
                <Users className="w-3.5 h-3.5 text-zinc-400" /> Share with the team
              </span>
              <span className="block text-xs text-zinc-500 mt-0.5">
                Everyone on this project sees it. Otherwise only you do.
              </span>
            </span>
          </label>

          {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg">{error}</div>}
        </div>

        <div className="flex items-center justify-between gap-2 px-5 py-4 border-t border-white/[0.06]">
          <div className="text-xs text-zinc-500">
            {matching} chat{matching === 1 ? '' : 's'} match now
          </div>
          <div className="flex items-center gap-2">
            {onDelete &&
              (confirmDelete ? (
                <button
                  type="button"
                  onClick={onDelete}
                  disabled={saving}
                  className="apple-press h-9 px-4 rounded-full text-sm font-medium bg-rose-500 hover:bg-rose-600 text-white disabled:opacity-50"
                >
                  Delete view
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  aria-label="Delete view"
                  className="p-2 rounded-full text-zinc-400 hover:text-rose-300 hover:bg-white/[0.07]"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              ))}
            <button
              type="submit"
              disabled={!canSave}
              className="apple-press h-9 px-5 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200 disabled:opacity-50"
            >
              {saving ? 'Saving…' : d.id ? 'Save' : 'Create view'}
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}
