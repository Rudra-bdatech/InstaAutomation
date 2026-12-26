import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Globe,
  Instagram,
  LayoutGrid,
  List,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { api, jsonBody, type ProjectSummary } from '../api';
import { useLiveReload } from '../live';
import { ConfirmDialog } from './ConfirmDialog';
import { SlidingPill } from './SlidingPill';
import { smallPhoto } from '../smallPhoto';

interface ProjectOverview extends ProjectSummary {
  contacts: number;
  needs_reply: number;
  answer_rate: number | null;
  last_activity_ms: number | null;
  website_live: boolean;
  website_set_up: boolean;
  avatar_url: string;
  color: string;
}

type View = 'grid' | 'list';
const VIEW_KEY = 'instaflow.projects.view';

const ICON_TINTS = [
  'bg-violet-500/20 text-violet-200',
  'bg-sky-500/20 text-sky-200',
  'bg-emerald-500/20 text-emerald-200',
  'bg-amber-500/20 text-amber-200',
  'bg-pink-500/20 text-pink-200',
  'bg-teal-500/20 text-teal-200',
];

function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

function initials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

/** A brand colour worth showing: a valid hex that isn't the near-black default. */
function brandColor(hex: string): string | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  const n = parseInt(hex.slice(1), 16);
  const lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum < 40 ? null : hex;
}

function ago(ms: number | null): string {
  if (!ms) return 'No chats yet';
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (mins < 1) return 'Last chat just now';
  if (mins < 60) return `Last chat ${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `Last chat ${hours}h ago`;
  return `Last chat ${Math.round(hours / 24)}d ago`;
}

function ProjectIcon({ p, size }: { p: ProjectOverview; size: 'md' | 'sm' }) {
  const [broken, setBroken] = useState(false);
  const box =
    size === 'md'
      ? 'w-[52px] h-[52px] rounded-[14px] text-[15px] shadow-[0_2px_10px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.14)]'
      : 'w-9 h-9 rounded-[10px] text-[12px] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]';
  if (p.avatar_url && !broken) {
    return (
      <img
        src={smallPhoto(p.avatar_url)}
        alt=""
        onError={() => setBroken(true)}
        className={`${box} object-cover shrink-0`}
      />
    );
  }
  const color = brandColor(p.color);
  return (
    <span
      style={color ? { backgroundColor: color, color: '#ffffff' } : undefined}
      className={`${box} flex items-center justify-center font-semibold shrink-0 ${color ? '' : ICON_TINTS[p.id % ICON_TINTS.length]}`}
    >
      {initials(p.name)}
    </span>
  );
}

function Chips({ p }: { p: ProjectOverview }) {
  const website = p.website_live ? 'Website live' : p.website_set_up ? 'Website set up' : 'Website not set up';
  const dot = (on: boolean) => `w-1.5 h-1.5 rounded-full shrink-0 ${on ? 'bg-emerald-400' : 'bg-zinc-600'}`;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400">
      <span
        className="inline-flex items-center gap-1.5"
        title={
          p.website_live
            ? 'Visitors chatted on the website in the last 7 days'
            : p.website_set_up
              ? 'Websites are allowed, but no visitors in the last 7 days'
              : 'No website set up for the chat yet'
        }
      >
        <span className={dot(p.website_live)} />
        <Globe className="w-3.5 h-3.5 text-zinc-500" /> {website}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className={dot(p.ig_connected)} />
        <Instagram className="w-3.5 h-3.5 text-zinc-500" />
        {p.ig_connected ? (p.ig_handle ? `@${p.ig_handle}` : 'Instagram') : 'Instagram not connected'}
      </span>
    </div>
  );
}

function Stat({
  value,
  label,
  tone = 'text-white',
  onOpen,
  opens,
}: {
  value: string;
  label: string;
  tone?: string;
  /** Opens what is behind the number. */
  onOpen?: () => void;
  opens?: string;
}) {
  const number = `block text-2xl font-semibold tracking-[-0.03em] tabular-nums leading-none ${tone}`;
  if (!onOpen) {
    return (
      <div className="min-w-0">
        <span className={number}>{value}</span>
        <span className="block text-[11px] text-zinc-500 truncate mt-1.5">{label}</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation(); // the card itself opens the project's Dashboard
        onOpen();
      }}
      aria-label={opens}
      title={opens}
      // Bigger to tap than it looks, without moving the number out of line. No box on hover: it
      // would crowd the numbers beside it, so the words light up and the arrow leans forward.
      className="apple-press group/stat min-w-0 max-w-full justify-self-start text-left -m-2 p-2 rounded-xl"
    >
      <span className={number}>{value}</span>
      <span className="flex items-center gap-0.5 text-[11px] text-zinc-500 group-hover/stat:text-white transition-colors mt-1.5">
        <span className="truncate">{label}</span>
        <ChevronRight aria-hidden className="w-3 h-3 shrink-0 transition-transform duration-200 group-hover/stat:translate-x-0.5 motion-reduce:transform-none" />
      </span>
    </button>
  );
}

function CardMenu({
  onRename,
  onSettings,
  onDelete,
  canDelete,
}: {
  onRename: () => void;
  onSettings: () => void;
  /** Admins only. */
  onDelete?: () => void;
  canDelete: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const item = 'w-full flex items-center gap-2.5 text-left px-2.5 py-2 rounded-lg text-[13px] transition-colors';
  return (
    <div ref={ref} className="relative" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-label="More actions"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`p-1.5 rounded-full text-zinc-500 hover:text-white hover:bg-white/[0.07] transition-opacity focus-visible:opacity-100 ${
          open ? 'opacity-100' : 'md:opacity-0 md:group-hover:opacity-100'
        }`}
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 w-44 rounded-xl bg-[#232327] border border-white/[0.08] p-1 shadow-[0_12px_40px_rgba(0,0,0,0.5)]"
        >
          <button
            role="menuitem"
            className={`${item} text-zinc-100 hover:bg-white/[0.07]`}
            onClick={() => {
              setOpen(false);
              onRename();
            }}
          >
            <Pencil className="w-3.5 h-3.5 text-zinc-400" /> Rename
          </button>
          <button
            role="menuitem"
            className={`${item} text-zinc-100 hover:bg-white/[0.07]`}
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            <Settings className="w-3.5 h-3.5 text-zinc-400" /> Settings
          </button>
          {onDelete && <button
            role="menuitem"
            disabled={!canDelete}
            title={canDelete ? undefined : "You can't delete your only project"}
            className={`${item} text-rose-300 hover:bg-rose-500/10 disabled:opacity-40 disabled:pointer-events-none`}
            onClick={() => {
              setOpen(false);
              onDelete();
            }}
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>}
        </div>
      )}
    </div>
  );
}

/** Messages here, and the bell for the other projects. */
const ANY_PROJECT = /^(bell$|message|lead|conversation|reconnected)/;

/** Every brand at a glance: its chatbot, its channels, and whether anything needs attention. */
export function ProjectsPage({
  projects,
  isAdmin,
  currentId,
  onSelect,
  onOpenSettings,
  onOpenNeedsReply,
  onChanged,
}: {
  projects: ProjectSummary[];
  /** Only admins make and delete projects; a manager sees their own here. */
  isAdmin: boolean;
  currentId: number | null;
  onSelect: (id: number) => void;
  onOpenSettings: (id: number) => void;
  /** The Inbox of that project, on the chats that need a reply. */
  onOpenNeedsReply: (id: number) => void;
  onChanged: () => Promise<void>;
}) {
  const [view, setView] = useState<View>(savedView);
  const [overview, setOverview] = useState<ProjectOverview[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [pendingDelete, setPendingDelete] = useState<ProjectOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const res = await api('/api/projects/overview');
      if (!res.ok) {
        setError((await res.json().catch(() => null))?.detail ?? 'Could not load project overview');
        return;
      }
      setOverview(await res.json());
    } catch {
      setError('Could not load project overview');
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, projects]);
  useLiveReload(loadOverview, { gap: 5000, when: ANY_PROJECT });

  const chooseView = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* storage blocked */
    }
  };

  const call = async (path: string, init: RequestInit) => {
    setError(null);
    const res = await api(path, init);
    if (!res.ok) {
      setError((await res.json().catch(() => null))?.detail ?? 'Something went wrong');
      return null;
    }
    return res;
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingBusy || !newName.trim()) return;
    setCreatingBusy(true);
    try {
      const res = await call('/api/projects', { method: 'POST', ...jsonBody({ name: newName.trim() }) });
      if (res) {
        const created: ProjectSummary = await res.json();
        setNewName('');
        setCreating(false);
        await onChanged();
        onSelect(created.id);
      }
    } finally {
      setCreatingBusy(false);
    }
  };

  const rename = async (id: number) => {
    if (editName.trim() && (await call(`/api/projects/${id}`, { method: 'PATCH', ...jsonBody({ name: editName.trim() }) }))) {
      await onChanged();
    }
    setEditingId(null);
  };

  const remove = async (p: ProjectOverview) => {
    if (await call(`/api/projects/${p.id}`, { method: 'DELETE' })) await onChanged();
  };

  // Show the list straight away from the props; the numbers fill in when they arrive.
  const rows: ProjectOverview[] = projects.map(
    (p) =>
      overview?.find((o) => o.id === p.id) ?? {
        ...p,
        contacts: 0,
        needs_reply: 0,
        answer_rate: null,
        last_activity_ms: null,
        website_live: false,
        website_set_up: false,
        avatar_url: '',
        color: '',
      },
  );
  const field =
    'min-w-0 flex-1 h-9 bg-black/20 border border-white/[0.1] rounded-xl px-3 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.25]';

  const nameOrEdit = (p: ProjectOverview) =>
    editingId === p.id ? (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void rename(p.id);
        }}
        onClick={(e) => e.stopPropagation()}
        className="flex items-center gap-1.5"
      >
        <input
          autoFocus
          value={editName}
          onChange={(e) => setEditName(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setEditingId(null)}
          maxLength={128}
          aria-label="Project name"
          className={field}
        />
        <button
          type="submit"
          disabled={!editName.trim()}
          aria-label="Save name"
          className="p-2 rounded-full text-emerald-400 hover:bg-white/[0.07] disabled:opacity-40 disabled:pointer-events-none"
        >
          <Check className="w-4 h-4" />
        </button>
      </form>
    ) : (
      <div className="text-[15px] font-semibold text-white truncate">{p.name}</div>
    );

  const subline = (p: ProjectOverview) =>
    p.id === currentId ? (
      <div className="inline-flex items-center gap-1.5 text-xs text-sky-400">
        <span className="w-4 h-4 rounded-full bg-sky-500 text-white flex items-center justify-center">
          <Check className="w-2.5 h-2.5" strokeWidth={3} />
        </span>
        Current project
      </div>
    ) : (
      <div className="text-xs text-zinc-500">{ago(p.last_activity_ms)}</div>
    );

  const menu = (p: ProjectOverview) => (
    <CardMenu
      canDelete={projects.length > 1}
      onRename={() => {
        setEditingId(p.id);
        setEditName(p.name);
      }}
      onSettings={() => onOpenSettings(p.id)}
      onDelete={isAdmin ? () => setPendingDelete(p) : undefined}
    />
  );

  const stats = (p: ProjectOverview) => (
    <>
      <Stat value={String(p.contacts)} label="contacts" />
      <Stat
        value={String(p.needs_reply)}
        label="need reply"
        tone={p.needs_reply ? 'text-amber-300' : 'text-white'}
        onOpen={p.needs_reply ? () => onOpenNeedsReply(p.id) : undefined}
        opens={`Open the ${p.needs_reply === 1 ? 'chat' : `${p.needs_reply} chats`} in ${p.name} that need${p.needs_reply === 1 ? 's' : ''} a reply`}
      />
      <Stat value={p.answer_rate == null ? '—' : `${p.answer_rate}%`} label="bot answered" />
    </>
  );

  const createForm = (
    <form onSubmit={create} className="flex items-center gap-2 w-full">
      <input
        autoFocus
        value={newName}
        onChange={(e) => setNewName(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && setCreating(false)}
        placeholder="Brand or client name"
        maxLength={128}
        aria-label="New project name"
        className={field}
      />
      <button
        disabled={creatingBusy || !newName.trim()}
        className="apple-press shrink-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-4 h-9 rounded-full disabled:opacity-40"
      >
        {creatingBusy ? 'Creating…' : 'Create'}
      </button>
      <button
        type="button"
        aria-label="Cancel"
        onClick={() => {
          setCreating(false);
          setNewName('');
        }}
        className="p-2 rounded-full text-zinc-500 hover:text-white hover:bg-white/[0.07]"
      >
        <X className="w-4 h-4" />
      </button>
    </form>
  );

  return (
    <div className="space-y-5">
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete project?"
        message={
          pendingDelete
            ? `“${pendingDelete.name}” and its contacts, messages, automations and chatbot are deleted. This can't be undone.`
            : undefined
        }
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete);
          setPendingDelete(null);
        }}
      />

      <header className="flex items-center justify-between gap-3">
        <h2 className="page-title text-white">Projects</h2>
        <div className="flex items-center gap-2">
          <div
            className="relative flex items-center rounded-full bg-white/[0.05] border border-white/[0.07] p-0.5"
            role="tablist"
            aria-label="View"
          >
            <SlidingPill activeKey={view} className="bg-white/[0.14] shadow-sm" />
            {(['grid', 'list'] as const).map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={view === v}
                aria-label={v === 'grid' ? 'Grid view' : 'List view'}
                title={v === 'grid' ? 'Grid view' : 'List view'}
                onClick={() => chooseView(v)}
                data-active={view === v}
                className={`relative z-10 w-8 h-7 rounded-full flex items-center justify-center transition-colors duration-200 ${
                  view === v ? 'text-white' : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                {v === 'grid' ? <LayoutGrid className="w-3.5 h-3.5" /> : <List className="w-3.5 h-3.5" />}
              </button>
            ))}
          </div>
          {isAdmin && <button
            onClick={() => setCreating(true)}
            className="apple-press shrink-0 inline-flex items-center gap-1.5 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm pl-3 pr-3.5 py-1.5 rounded-full"
          >
            <Plus className="w-4 h-4" /> New project
          </button>}
        </div>
      </header>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 px-3 py-2 rounded-xl">{error}</div>
      )}

      {view === 'grid' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {rows.map((p) => (
            <div
              key={p.id}
              onClick={() => p.id !== currentId && editingId !== p.id && onSelect(p.id)}
              className={`group rounded-[22px] bg-white/[0.04] border border-white/[0.03] p-5 flex flex-col gap-4 transition-colors ${
                p.id === currentId ? '' : 'cursor-pointer hover:bg-white/[0.06]'
              }`}
            >
              <div className="flex items-center gap-3.5">
                <ProjectIcon p={p} size="md" />
                <div className="min-w-0 flex-1">
                  {nameOrEdit(p)}
                  {subline(p)}
                </div>
                {menu(p)}
              </div>
              <Chips p={p} />
              <div className="grid grid-cols-3 gap-2">{stats(p)}</div>
            </div>
          ))}
          {creating ? (
            <div className="self-start rounded-[22px] bg-white/[0.04] border border-white/[0.03] p-4 flex items-center">{createForm}</div>
          ) : isAdmin && (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="apple-press self-start rounded-[22px] bg-white/[0.02] hover:bg-white/[0.04] border border-white/[0.03] px-5 py-4 flex items-center gap-3.5 text-left text-zinc-400 hover:text-zinc-200 transition-colors"
            >
              <span className="w-10 h-10 rounded-full bg-white/[0.06] flex items-center justify-center shrink-0">
                <Plus className="w-4 h-4" />
              </span>
              <span>
                <span className="block text-sm font-medium">New project</span>
                <span className="block text-xs text-zinc-500">One brand or client</span>
              </span>
            </button>
          )}
        </div>
      ) : (
        <ul className="rounded-[22px] bg-white/[0.04] border border-white/[0.03] overflow-hidden">
          {creating && <li className="px-4 py-3">{createForm}</li>}
          {rows.map((p, i) => (
            <li
              key={p.id}
              onClick={() => p.id !== currentId && editingId !== p.id && onSelect(p.id)}
              className={`group flex items-center gap-3 px-4 py-3 transition-colors ${
                creating || i > 0 ? 'border-t border-white/[0.05]' : ''
              } ${p.id === currentId ? '' : 'cursor-pointer hover:bg-white/[0.04]'}`}
            >
              <ProjectIcon p={p} size="sm" />
              <div className="min-w-0 flex-1 lg:flex-none lg:w-56">
                {nameOrEdit(p)}
                {subline(p)}
              </div>
              <div className="hidden lg:block flex-1 min-w-0">
                <Chips p={p} />
              </div>
              <div className="hidden md:grid grid-cols-3 gap-4 w-72 shrink-0">{stats(p)}</div>
              {menu(p)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
