import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useKeptState } from '../reloadMemory';
import { EmptyState } from './EmptyState';
import { SlidingPill } from './SlidingPill';
import { ListBlocks } from './ListBlocks';
import { BoneRows } from './Skeleton';
import {
  Bell,
  BookOpen,
  Box,
  Check,
  Compass,
  CreditCard,
  Download,
  EyeOff,
  ExternalLink,
  FileText,
  Gift,
  Globe,
  GripVertical,
  Heart,
  Loader2,
  Lock,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Phone,
  Plus,
  Rocket,
  RotateCcw,
  Search,
  Settings,
  Shield,
  Sparkles,
  Tag,
  Trash2,
  Truck,
  User,
  UserCheck,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { api, jsonBody } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { DarkSelect } from './DarkSelect';
import {
  HelpArticleEditor,
  type HelpArticle,
  type HelpCollection,
  type HelpSection,
} from './HelpArticleEditor';
import { MobileBottomSheet, SheetGroup, SheetRow } from './MobileBottomSheet';
import { useSlideAway } from './PopUp';
import { HelpSiteSettings } from './HelpSiteSettings';
import { HelpImport } from './HelpImport';
import { HelpInsights } from './HelpInsights';
import { PageTour, TourButton, useTour, type TourStep } from './PageTour';
import { PickCard } from './PickCard';
import { PickMark } from './PickMark';
import { SearchHints } from './SearchHints';

const SEARCH_HINTS = ['Article titles', 'Descriptions'];

export const COLLECTION_ICONS: Record<string, LucideIcon> = {
  book: BookOpen,
  rocket: Rocket,
  truck: Truck,
  rotate: RotateCcw,
  card: CreditCard,
  shield: Shield,
  user: User,
  settings: Settings,
  message: MessageCircle,
  sparkles: Sparkles,
  box: Box,
  tag: Tag,
  gift: Gift,
  wrench: Wrench,
  globe: Globe,
  heart: Heart,
  bell: Bell,
  lock: Lock,
  phone: Phone,
  file: FileText,
};

interface Overview {
  help_url: string | null;
  collections: HelpCollection[];
  sections?: HelpSection[];
  articles: HelpArticle[];
}

type Filter = 'all' | 'none' | number;

async function errorText(res: Response): Promise<string> {
  const data = await res.json().catch(() => null);
  return typeof data?.detail === 'string' ? data.detail : 'Something went wrong';
}

function ago(ms: number): string {
  const d = Date.now() - ms;
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  if (d < 30 * 86_400_000) return `${Math.floor(d / 86_400_000)}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function CollectionDialog({
  initial,
  onClose,
  onSaved,
}: {
  initial: HelpCollection | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [icon, setIcon] = useState(initial?.icon ?? 'book');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { phone, open, close } = useSlideAway(onClose);

  const save = async () => {
    if (!title.trim() || saving) return;
    setSaving(true);
    const res = await api(initial ? `/api/help/collections/${initial.id}` : '/api/help/collections', {
      method: initial ? 'PATCH' : 'POST',
      ...jsonBody({ title, description, icon }),
    });
    setSaving(false);
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    onSaved();
    close();
  };

  const heading = initial ? 'Edit collection' : 'New collection';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save();
  };
  const fields = (
    <>
        <div className="space-y-1.5">
          <label className="text-xs text-zinc-400">Name</label>
          <input
            autoFocus={!phone}
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Shipping & delivery"
            className="w-full bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2]"
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs text-zinc-400">Description</label>
          <textarea
            value={description}
            maxLength={400}
            rows={2}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="One line about what's inside"
            className="w-full resize-none bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2]"
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs text-zinc-400">Icon</label>
          <div className="grid grid-cols-7 md:grid-cols-10 gap-1">
            {Object.entries(COLLECTION_ICONS).map(([key, Icon]) => (
              <button
                key={key}
                type="button"
                title={key}
                onClick={() => setIcon(key)}
                className={`h-10 md:h-8 rounded-lg flex items-center justify-center ${
                  icon === key ? 'bg-white text-[#0a0a0a]' : 'text-zinc-400 hover:text-white hover:bg-white/[0.07]'
                }`}
              >
                <Icon size={15} />
              </button>
            ))}
          </div>
        </div>
        {error && <p className="text-xs text-rose-300">{error}</p>}
        <div className="grid grid-cols-2 md:flex md:justify-end gap-2 pt-1">
          <button type="button" onClick={close} className={`px-4 py-1.5 min-h-[44px] md:min-h-0 rounded-full text-sm text-zinc-300 hover:bg-white/[0.07] ${phone ? 'bg-white/[0.08]' : ''}`}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || !title.trim()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 min-h-[44px] md:min-h-0 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200 disabled:opacity-40"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            {initial ? 'Save' : 'Create'}
          </button>
        </div>
    </>
  );

  if (phone) {
    return (
      <MobileBottomSheet
        open={open}
        onClose={close}
        label={heading}
        header={<h2 className="px-5 pb-2 text-[17px] font-semibold tracking-tight text-white">{heading}</h2>}
      >
        <form onSubmit={submit} className="px-3 pb-1 space-y-4">{fields}</form>
      </MobileBottomSheet>
    );
  }
  return (
    <div className="fixed inset-0 z-[90] bg-black/50 backdrop-blur-[3px] flex items-center justify-center p-4 apple-backdrop" onClick={onClose}>
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
        className="w-full max-w-md rounded-[22px] bg-[#1c1d22] border border-white/[0.08] p-5 space-y-4 shadow-2xl apple-enter"
      >
        <p className="text-base font-semibold text-white">{heading}</p>
        {fields}
      </form>
    </div>
  );
}

const HELP_CENTER_TOUR: TourStep[] = [
  {
    title: 'Welcome to your Help Center',
    body: 'This is a public website of help articles that your customers can search and read on their own. Your chatbot also reads every published article and uses it to answer questions. Here is a 1-minute tour.',
  },
  {
    target: 'new-article',
    title: 'Write an article',
    body: 'Start here. Write a guide like "How do I track my order?", then publish it. Drafts stay hidden from customers until you publish them.',
  },
  {
    target: 'import',
    title: 'Already have help pages?',
    body: 'Paste a link to your current help site (Zendesk, Intercom, Freshdesk, WordPress…) and each page becomes an article, so you don\'t have to rewrite them.',
  },
  {
    target: 'collections',
    title: 'Collections',
    body: 'Group articles into topics like "Shipping" or "Returns". They show as categories on your help site. Use + to add one, and drag to change the order.',
  },
  {
    target: 'articles',
    title: 'Your articles',
    body: 'Search, filter by Published or Drafts, and click an article to edit it. Tick the boxes to publish, move or delete many at once.',
  },
  {
    target: 'views',
    title: 'Insights',
    body: 'See what customers search for and which searches found nothing. That is your list of articles to write next.',
  },
  {
    target: 'site-settings',
    title: 'Make it yours',
    body: 'Set the web address, logo, brand colour, header image and footer links, and switch the help site on or off.',
  },
  {
    target: 'view-site',
    title: 'See it live',
    body: 'Open your help site exactly as customers see it.',
  },
  {
    target: 'tour-button',
    title: 'Need this again?',
    body: 'Click "Take a tour" any time to replay this guide.',
  },
];

const articleId = (a: HelpArticle) => a.id;

export function HelpCenterPage({
  projectId,
  projectName,
  openArticleId = null,
  onArticleOpened,
}: {
  projectId: number;
  projectName?: string;
  /** Opens this article in the editor straight away (e.g. one just drafted from a chat). */
  openArticleId?: number | null;
  onArticleOpened?: () => void;
}) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useKeptState<Filter>('help.filter', 'all');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useKeptState<'any' | 'published' | 'draft'>('help.status', 'any');
  const [editingId, setEditingId] = useKeptState<number | null>('help.article', openArticleId);
  useEffect(() => {
    if (openArticleId != null) onArticleOpened?.();
    // Only on arrival: the editor is already open, so the request is done.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [collectionDialog, setCollectionDialog] = useState<HelpCollection | 'new' | null>(null);
  const [deleteCollection, setDeleteCollection] = useState<HelpCollection | null>(null);
  /** On phones: the collection or section whose ⋯ was tapped (there is no mouse to point with). */
  const [rowMenu, setRowMenu] = useState<{ collection: HelpCollection } | { section: HelpSection } | null>(null);
  const lastRowMenu = useRef(rowMenu); // keeps the words while the sheet slides away
  if (rowMenu) lastRowMenu.current = rowMenu;
  const [creating, setCreating] = useState(false);
  const [siteOpen, setSiteOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkNote, setBulkNote] = useState<string | null>(null);
  const [bulkDelete, setBulkDelete] = useState(false);
  // Opening or closing an article starts at the top of the page.
  useEffect(() => {
    document.querySelector('main')?.scrollTo({ top: 0 });
  }, [editingId]);
  const [view, setView] = useKeptState<'articles' | 'insights'>('help.view', 'articles');
  const tour = useTour('help-center', data !== null);
  const [dragCol, setDragCol] = useState<number | null>(null);
  const [dragArticle, setDragArticle] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [dragSection, setDragSection] = useState<number | null>(null);
  const [sectionDraft, setSectionDraft] = useState<{ id: number | 'new'; title: string } | null>(null);
  const [deleteSection, setDeleteSection] = useState<HelpSection | null>(null);

  const load = useCallback(async () => {
    const res = await api('/api/help');
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    setData(await res.json());
  }, []);

  const firstProject = useRef(projectId);
  useEffect(() => {
    setData(null);
    // Switching project closes the open article (but not one asked for on arrival).
    if (projectId !== firstProject.current) setEditingId(null);
    firstProject.current = projectId;
    setFilter('all');
    setSelected(new Set());
    void load();
  }, [projectId, load]);

  const newArticle = async (title = '', sectionId: number | null = null) => {
    setCreating(true);
    const res = await api('/api/help/articles', {
      method: 'POST',
      ...jsonBody({
        title,
        collection_id: typeof filter === 'number' ? filter : null,
        section_id: typeof filter === 'number' ? sectionId : null,
      }),
    });
    setCreating(false);
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    const a: HelpArticle = await res.json();
    setEditingId(a.id);
  };

  const removeCollection = async (c: HelpCollection) => {
    setDeleteCollection(null);
    const res = await api(`/api/help/collections/${c.id}`, { method: 'DELETE' });
    if (!res.ok) setError(await errorText(res));
    if (filter === c.id) setFilter('all');
    void load();
  };

  const reorderCollections = async (fromId: number, toId: number) => {
    if (!data || fromId === toId) return;
    const ids = data.collections.map((c) => c.id);
    ids.splice(ids.indexOf(fromId), 1);
    ids.splice(ids.indexOf(toId), 0, fromId);
    setData({ ...data, collections: ids.map((id) => data.collections.find((c) => c.id === id)!) });
    await api('/api/help/collections/order', { method: 'PUT', ...jsonBody({ ids }) });
  };

  /** Drop an article onto a collection or section (moves it to the end), or onto another
   *  article (before it, in that article's section). */
  const dropArticle = async (
    articleId: number,
    collectionId: number | null,
    beforeId: number | null,
    sectionId: number | null = null,
  ) => {
    if (!data) return;
    const inTarget = data.articles
      .filter(
        (a) =>
          a.collection_id === collectionId &&
          (a.section_id ?? null) === sectionId &&
          a.id !== articleId,
      )
      .map((a) => a.id);
    const at = beforeId == null ? inTarget.length : Math.max(0, inTarget.indexOf(beforeId));
    inTarget.splice(at, 0, articleId);
    const res = await api('/api/help/articles/order', {
      method: 'PUT',
      ...jsonBody({ collection_id: collectionId, section_id: sectionId, ids: inTarget }),
    });
    if (!res.ok) setError(await errorText(res));
    void load();
  };

  const saveSection = async () => {
    if (!sectionDraft || typeof filter !== 'number') return;
    const title = sectionDraft.title.trim();
    if (!title) {
      setSectionDraft(null);
      return;
    }
    const res =
      sectionDraft.id === 'new'
        ? await api('/api/help/sections', { method: 'POST', ...jsonBody({ collection_id: filter, title }) })
        : await api(`/api/help/sections/${sectionDraft.id}`, { method: 'PATCH', ...jsonBody({ title }) });
    setSectionDraft(null);
    if (!res.ok) setError(await errorText(res));
    void load();
  };

  const removeSection = async (s: HelpSection) => {
    setDeleteSection(null);
    const res = await api(`/api/help/sections/${s.id}`, { method: 'DELETE' });
    if (!res.ok) setError(await errorText(res));
    void load();
  };

  const reorderSections = async (fromId: number, toId: number) => {
    if (!data || fromId === toId || typeof filter !== 'number') return;
    const ids = (data.sections ?? []).filter((s) => s.collection_id === filter).map((s) => s.id);
    ids.splice(ids.indexOf(fromId), 1);
    ids.splice(ids.indexOf(toId), 0, fromId);
    const res = await api('/api/help/sections/order', {
      method: 'PUT',
      ...jsonBody({ collection_id: filter, ids }),
    });
    if (!res.ok) setError(await errorText(res));
    void load();
  };

  const visible = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.articles.filter((a) => {
      if (filter === 'none' && a.collection_id != null) return false;
      if (typeof filter === 'number' && a.collection_id !== filter) return false;
      if (statusFilter !== 'any' && a.status !== statusFilter) return false;
      if (q && !`${a.title} ${a.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data, filter, query, statusFilter]);

  // Only articles still on screen stay selected (changing the filter or search narrows it).
  const visibleIds = new Set(visible.map((a) => a.id));
  const chosen = [...selected].filter((id) => visibleIds.has(id));
  const allChosen = visible.length > 0 && chosen.length === visible.length;
  const toggleOne = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () => setSelected(allChosen ? new Set() : new Set(visible.map((a) => a.id)));

  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const runBulk = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!chosen.length) return;
    setBulkBusy(true);
    setBulkNote(null);
    setError(null);
    const res = await api('/api/help/articles/bulk', { method: 'POST', ...jsonBody({ ids: chosen, action, ...extra }) });
    setBulkBusy(false);
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    const out: { done: number; skipped: { id: number; title: string; reason: string }[] } = await res.json();
    const verb: Record<string, string> = {
      publish: 'Published', unpublish: 'Unpublished', move: 'Moved', audience: 'Updated', delete: 'Deleted',
    };
    const n = (k: number) => `${k} article${k === 1 ? '' : 's'}`;
    let note = `${verb[action] ?? 'Updated'} ${n(out.done)}.`;
    if (out.skipped.length) {
      const first = out.skipped.slice(0, 3).map((x) => `“${x.title}” (${x.reason.toLowerCase()})`).join(', ');
      note += ` Skipped ${n(out.skipped.length)}: ${first}${out.skipped.length > 3 ? '…' : ''}.`;
    }
    setBulkNote(note);
    setSelected(new Set(out.skipped.map((x) => x.id))); // what was skipped stays selected, to fix
    if (!out.skipped.length) setSelecting(false);
    void load();
  };

  if (editingId != null && data) {
    // Shown inside the app's page area, so the left menu stays (like every other page).
    return (
      <div className="apple-enter">
        <HelpArticleEditor
          key={editingId}
          articleId={editingId}
          collections={data.collections}
          sections={data.sections ?? []}
          articles={data.articles}
          onClose={() => setEditingId(null)}
          onChanged={() => void load()}
        />
      </div>
    );
  }

  const colName = (id: number | null) =>
    id == null ? 'No collection' : (data?.collections.find((c) => c.id === id)?.title ?? '');
  const published = data?.articles.filter((a) => a.status === 'published').length ?? 0;
  const noneCount = data?.articles.filter((a) => a.collection_id == null).length ?? 0;
  const heading =
    filter === 'all' ? 'All articles' : filter === 'none' ? 'No collection' : colName(filter);

  const navRow = (key: string, active: boolean, children: React.ReactNode, onClick: () => void, drop?: number | null) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      onDragOver={(e) => {
        if (dragArticle != null && drop !== undefined) {
          e.preventDefault();
          setDropTarget(key);
        }
      }}
      onDragLeave={() => setDropTarget((t) => (t === key ? null : t))}
      onDrop={(e) => {
        e.preventDefault();
        setDropTarget(null);
        if (dragArticle != null && drop !== undefined) void dropArticle(dragArticle, drop, null);
        setDragArticle(null);
      }}
      className={`w-full flex items-center gap-2.5 h-9 px-3 rounded-xl text-sm transition-colors ${
        dropTarget === key ? 'bg-[#0a84ff]/25 ring-1 ring-[#0a84ff]' : active ? 'bg-white/[0.09] text-white' : 'text-zinc-400 hover:text-white hover:bg-white/[0.05]'
      }`}
    >
      {children}
    </button>
  );

  const renderRow = (a: HelpArticle) => {
    const rated = a.helpful + a.not_helpful;
    return (
      <div
        key={a.id}
        draggable={!selecting && (typeof filter === 'number' || filter === 'none')}
        onDragStart={(e) => {
          setDragArticle(a.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => {
          setDragArticle(null);
          setDropTarget(null);
        }}
        onDragOver={(e) => {
          if (dragArticle != null && dragArticle !== a.id && filter !== 'all') e.preventDefault();
        }}
        onDrop={(e) => {
          if (dragArticle != null && filter !== 'all') {
            e.preventDefault();
            void dropArticle(dragArticle, a.collection_id, a.id, a.section_id ?? null);
            setDragArticle(null);
          }
        }}
        onClick={() => (selecting ? toggleOne(a.id) : setEditingId(a.id))}
        className={`group border-t border-white/[0.04] flex max-md:flex-wrap items-center gap-3 px-4 py-3 cursor-pointer hover:bg-white/[0.03] ${dragArticle === a.id ? 'opacity-40' : ''} ${selected.has(a.id) ? 'bg-white/[0.04]' : ''}`}
      >
        <button
          type="button"
          role="checkbox"
          tabIndex={selecting ? 0 : -1}
          aria-hidden={!selecting}
          aria-checked={selected.has(a.id)}
          aria-label={`Select ${a.title || 'Untitled article'}`}
          onClick={(e) => {
            if (!selecting) return; // hidden: the tap is for the row
            e.stopPropagation();
            toggleOne(a.id);
          }}
          className="pick-slot"
        >
          <PickMark on={selected.has(a.id)} />
        </button>
        <div className="pick-move pick-room flex-1 min-w-0">
          <p className="text-sm font-medium text-white truncate">{a.title || 'Untitled article'}</p>
          <p className="text-xs text-zinc-500 truncate mt-0.5">
            {filter === 'all' && <span>{colName(a.collection_id)} · </span>}
            {a.description || `Edited ${ago(a.updated_at_ms)}`}
          </p>
        </div>
        <div className="hidden sm:flex items-center gap-5 text-xs text-zinc-400 shrink-0">
          <span className="w-14 text-right" title="Views">{a.status === 'published' ? a.views.toLocaleString() : ''}</span>
          <span className="w-12 text-right" title="Found it helpful">
            {rated ? `${Math.round((a.helpful / rated) * 100)}%` : a.status === 'published' ? '—' : ''}
          </span>
        </div>
        {/* Phones: the badges go under the title, so the title has the whole line. */}
        <div className="md:contents max-md:w-full max-md:pl-[30px] max-md:-mt-1.5 flex items-center gap-1.5">
          <span
            className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full ${
              a.status === 'draft'
                ? 'bg-white/[0.07] text-zinc-300'
                : a.has_unpublished_changes
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'bg-emerald-500/15 text-emerald-300'
            }`}
          >
            {a.status === 'draft' ? 'Draft' : a.has_unpublished_changes ? 'Changes' : 'Published'}
          </span>
          {a.internal && (
            <span title="Internal: only your team can see it" className="shrink-0 inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300">
              <Lock size={10} /> Internal
            </span>
          )}
          {a.audience === 'signed_in' && (
            <span title="Only customers signed in on your website can read it" className="shrink-0 inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300">
              <UserCheck size={10} /> Signed-in
            </span>
          )}
        </div>
      </div>
    );
  };

  const grouped = typeof filter === 'number';
  const colSections = grouped ? (data?.sections ?? []).filter((x) => x.collection_id === filter) : [];
  const sectionIds = new Set(colSections.map((x) => x.id));
  const looseRows = grouped ? visible.filter((a) => a.section_id == null || !sectionIds.has(a.section_id)) : [];

  /** A section heading in the article list: drop articles on it, drag it to reorder. */
  const sectionHeader = (sec: HelpSection | null, title: string, count: number) => {
    const key = sec ? `s${sec.id}` : 'loose';
    const editing = sec && sectionDraft?.id === sec.id;
    return (
      <div
        key={key}
        draggable={sec != null && !editing}
        onDragStart={(e) => {
          if (!sec) return;
          setDragSection(sec.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => setDragSection(null)}
        onDragOver={(e) => {
          if (dragArticle != null || (dragSection != null && sec)) {
            e.preventDefault();
            setDropTarget(key);
          }
        }}
        onDragLeave={() => setDropTarget((t) => (t === key ? null : t))}
        onDrop={(e) => {
          e.preventDefault();
          setDropTarget(null);
          if (dragArticle != null && typeof filter === 'number') {
            void dropArticle(dragArticle, filter, null, sec ? sec.id : null);
            setDragArticle(null);
          } else if (dragSection != null && sec) {
            void reorderSections(dragSection, sec.id);
            setDragSection(null);
          }
        }}
        className={`group relative flex items-center gap-2 px-4 pt-4 pb-2 ${
          dropTarget === key ? 'bg-[#0a84ff]/15' : ''
        } ${dragSection === sec?.id ? 'opacity-40' : ''}`}
      >
        {sec && <GripVertical size={12} className="absolute left-1 top-[19px] text-zinc-600 opacity-0 group-hover:opacity-100 cursor-grab" />}
        {editing ? (
          <input
            autoFocus
            value={sectionDraft.title}
            maxLength={120}
            onChange={(e) => setSectionDraft({ id: sec.id, title: e.target.value })}
            onBlur={() => void saveSection()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
              if (e.key === 'Escape') setSectionDraft(null);
            }}
            className="flex-1 bg-black/20 border border-white/[0.12] rounded-lg px-2 py-1 text-base md:text-xs font-semibold text-white focus:outline-none"
          />
        ) : (
          <p className={`flex-1 text-xs font-semibold uppercase tracking-wide ${sec ? 'text-zinc-300' : 'text-zinc-500'}`}>
            {title} <span className="ml-1 font-normal normal-case tracking-normal text-zinc-500">{count}</span>
          </p>
        )}
        {sec && !editing && (
          <button
            type="button"
            onClick={() => setRowMenu({ section: sec })}
            aria-label={`Options for ${sec.title}`}
            aria-haspopup="dialog"
            className="apple-press md:hidden -my-3 -mr-2 w-10 h-10 shrink-0 rounded-full inline-flex items-center justify-center text-zinc-400"
          >
            <MoreHorizontal size={16} />
          </button>
        )}
        {sec && !editing && (
          <div className="hidden md:group-hover:flex items-center">
            <button type="button" title="New article in this section" onClick={() => void newArticle('', sec.id)} className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08]"><Plus size={12} /></button>
            <button type="button" title="Rename" onClick={() => setSectionDraft({ id: sec.id, title: sec.title })} className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08]"><Pencil size={12} /></button>
            <button type="button" title="Delete section" onClick={() => setDeleteSection(sec)} className="p-1 rounded-md text-zinc-400 hover:text-rose-300 hover:bg-white/[0.08]"><Trash2 size={12} /></button>
          </div>
        )}
      </div>
    );
  };

  const rowsOf = (key: string, articles: HelpArticle[]) => (
    <ListBlocks name="articles" items={articles} idOf={articleId} list={`${key} ${filter} ${statusFilter} ${query}`} row={renderRow} />
  );

  return (
    <div className="space-y-4">
      <PageTour steps={HELP_CENTER_TOUR} open={tour.open} onClose={tour.close} />
      <div className="flex md:flex-wrap items-center gap-2 md:gap-3">
        <div className="flex-1 min-w-0 md:min-w-[200px] flex items-center gap-2">
          <h2 className="page-title text-white whitespace-nowrap">
            Help Center{projectName && <span className="max-md:hidden text-zinc-500 font-normal"> · {projectName}</span>}
          </h2>
          <TourButton
            className="max-md:hidden"
            onClick={() => {
              setView('articles');
              tour.start();
            }}
          />
        </div>
        {data?.help_url && (
          <a
            href={data.help_url}
            target="_blank"
            rel="noreferrer"
            data-tour="view-site"
            className="max-md:hidden inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-sm text-zinc-200 bg-white/[0.06] hover:bg-white/[0.1]"
          >
            <ExternalLink size={14} /> View help site
          </a>
        )}
        <button
          type="button"
          onClick={() => setSiteOpen(true)}
          data-tour="site-settings"
          className="max-md:hidden inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-sm text-zinc-200 bg-white/[0.06] hover:bg-white/[0.1]"
        >
          <Settings size={14} /> Site settings
        </button>
        <button
          type="button"
          onClick={() => setImportOpen(true)}
          data-tour="import"
          disabled={!data}
          className="max-md:hidden inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-sm text-zinc-200 bg-white/[0.06] hover:bg-white/[0.1] disabled:opacity-50"
        >
          <Download size={14} /> Import
        </button>
        <button
          type="button"
          onClick={() => void newArticle()}
          disabled={creating || !data}
          data-tour="new-article"
          className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-4 md:px-5 py-2 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200 disabled:opacity-50"
        >
          {creating ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} New article
        </button>
        {/* Phones: the other actions live in one menu. The tour points at it for them. */}
        <span data-tour="view-site" className="md:hidden shrink-0 inline-flex">
          <span data-tour="site-settings" className="inline-flex">
            <span data-tour="import" className="inline-flex">
              <button
                type="button"
                onClick={() => setMoreOpen(true)}
                aria-label="More Help Center options"
                aria-haspopup="dialog"
                className="apple-press w-9 h-9 rounded-full inline-flex items-center justify-center text-zinc-200 bg-white/[0.06]"
              >
                <MoreHorizontal size={16} />
              </button>
            </span>
          </span>
        </span>
        <MobileBottomSheet open={moreOpen} onClose={() => setMoreOpen(false)}>
          <div className="px-2 pt-1 pb-2 space-y-3">
            <SheetGroup>
              {data?.help_url && (
                <SheetRow
                  icon={<ExternalLink size={18} className="text-zinc-400" />}
                  label="View help site"
                  onClick={() => {
                    setMoreOpen(false);
                    window.open(data.help_url ?? '', '_blank', 'noopener,noreferrer');
                  }}
                />
              )}
              <SheetRow
                icon={<Settings size={18} className="text-zinc-400" />}
                label="Site settings"
                onClick={() => {
                  setMoreOpen(false);
                  setSiteOpen(true);
                }}
              />
              <SheetRow
                icon={<Download size={18} className="text-zinc-400" />}
                label="Import articles"
                disabled={!data}
                onClick={() => {
                  setMoreOpen(false);
                  setImportOpen(true);
                }}
              />
            </SheetGroup>
            <SheetGroup>
              <SheetRow
                icon={<Compass size={18} className="text-zinc-400" />}
                label="Take a tour"
                onClick={() => {
                  setMoreOpen(false);
                  setView('articles');
                  tour.start();
                }}
              />
            </SheetGroup>
          </div>
        </MobileBottomSheet>
      </div>

      {(() => {
        const row = rowMenu ?? lastRowMenu.current;
        if (!row) return null;
        const name = 'collection' in row ? row.collection.title : row.section.title;
        const then = (act: () => void) => () => {
          setRowMenu(null);
          act();
        };
        return (
          <MobileBottomSheet
            open={rowMenu !== null}
            onClose={() => setRowMenu(null)}
            label={`Options for ${name}`}
            header={<h2 className="px-5 pb-2 text-[17px] font-semibold tracking-tight text-white truncate max-w-[100vw]">{name}</h2>}
          >
            <div className="px-2 pb-1 space-y-3">
              <SheetGroup>
                {'collection' in row ? (
                  <SheetRow
                    icon={<Pencil size={18} className="text-zinc-400" />}
                    label="Edit collection"
                    onClick={then(() => setCollectionDialog(row.collection))}
                  />
                ) : (
                  <>
                    <SheetRow
                      icon={<Plus size={18} className="text-zinc-400" />}
                      label="New article here"
                      onClick={then(() => void newArticle('', row.section.id))}
                    />
                    <SheetRow
                      icon={<Pencil size={18} className="text-zinc-400" />}
                      label="Rename section"
                      onClick={then(() => setSectionDraft({ id: row.section.id, title: row.section.title }))}
                    />
                  </>
                )}
              </SheetGroup>
              <SheetGroup>
                <SheetRow
                  icon={<Trash2 size={18} className="text-rose-400" />}
                  label={'collection' in row ? 'Delete collection' : 'Delete section'}
                  onClick={then(() =>
                    'collection' in row ? setDeleteCollection(row.collection) : setDeleteSection(row.section),
                  )}
                />
              </SheetGroup>
            </div>
          </MobileBottomSheet>
        );
      })()}

      {bulkNote && (
        <div className="flex items-center gap-2 rounded-xl bg-white/[0.05] border border-white/[0.08] px-3 py-2 text-sm text-zinc-200">
          <span className="flex-1">{bulkNote}</span>
          <button type="button" onClick={() => setBulkNote(null)} className="p-1 rounded-full text-zinc-400 hover:text-white"><X size={14} /></button>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-xl bg-rose-500/10 border border-rose-500/20 px-3 py-2 text-sm text-rose-200">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)}><X size={14} /></button>
        </div>
      )}

      <div data-tour="views" className="relative flex items-center rounded-full bg-white/[0.05] border border-white/[0.08] p-0.5 w-fit">
        <SlidingPill activeKey={view} className="bg-white/[0.14] shadow-sm" />
        {(['articles', 'insights'] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => setView(v)}
            data-active={view === v}
            className={`relative z-10 px-4 py-1.5 rounded-full text-sm font-medium transition-colors duration-200 ${view === v ? 'text-white' : 'text-zinc-400 hover:text-white'}`}
          >
            {v === 'articles' ? 'Articles' : 'Insights'}
          </button>
        ))}
      </div>

      {view === 'insights' ? (
        <HelpInsights
          projectId={projectId}
          onOpenArticle={(id) => setEditingId(id)}
          onWrite={(title) => void newArticle(title.charAt(0).toUpperCase() + title.slice(1))}
        />
      ) : !data ? (
        <div className="grid md:grid-cols-[240px_1fr] gap-5 items-start">
          <BoneRows count={4} lead="none" label="Loading collections" />
          <BoneRows count={7} lead="square" label="Loading articles" />
        </div>
      ) : (
        <div className="grid md:grid-cols-[240px_1fr] gap-5 items-start">
          {/* Collections */}
          <div data-tour="collections" className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-2 space-y-0.5 md:sticky md:top-4">
            {navRow('all', filter === 'all', <><FileText size={15} /> <span className="flex-1 text-left">All articles</span><span className="max-md:mr-7 text-xs text-zinc-500">{data.articles.length}</span></>, () => setFilter('all'))}
            <div className="flex items-center justify-between px-3 pt-3 pb-1">
              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">Collections</p>
              <button type="button" title="New collection" onClick={() => setCollectionDialog('new')} className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.07]">
                <Plus size={14} />
              </button>
            </div>
            {data.collections.length === 0 && (
              <p className="px-3 py-2 text-xs text-zinc-500">Group articles into sections like "Shipping" or "Returns".</p>
            )}
            {data.collections.map((c) => {
              const Icon = COLLECTION_ICONS[c.icon] ?? BookOpen;
              const key = `c${c.id}`;
              return (
                <div
                  key={c.id}
                  draggable
                  onDragStart={(e) => {
                    setDragCol(c.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => setDragCol(null)}
                  onDragOver={(e) => {
                    if (dragCol != null) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    if (dragCol != null) {
                      e.preventDefault();
                      void reorderCollections(dragCol, c.id);
                      setDragCol(null);
                    }
                  }}
                  className={`group relative ${dragCol === c.id ? 'opacity-40' : ''}`}
                >
                  {navRow(
                    key,
                    filter === c.id,
                    <>
                      <GripVertical size={12} className="-ml-2 text-zinc-600 opacity-0 group-hover:opacity-100 cursor-grab" />
                      <Icon size={15} />
                      <span className="flex-1 text-left truncate">{c.title}</span>
                      <span className="max-md:mr-7 text-xs text-zinc-500 md:group-hover:opacity-0">{c.article_count}</span>
                    </>,
                    () => setFilter(c.id),
                    c.id,
                  )}
                  <button
                    type="button"
                    onClick={() => setRowMenu({ collection: c })}
                    aria-label={`Options for ${c.title}`}
                    aria-haspopup="dialog"
                    className="apple-press md:hidden absolute right-0 inset-y-0 my-auto w-10 h-9 rounded-full inline-flex items-center justify-center text-zinc-400"
                  >
                    <MoreHorizontal size={16} />
                  </button>
                  <div className="absolute right-1.5 top-1/2 -translate-y-1/2 hidden md:group-hover:flex items-center">
                    <button type="button" title="Edit" onClick={() => setCollectionDialog(c)} className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08]"><Pencil size={12} /></button>
                    <button type="button" title="Delete" onClick={() => setDeleteCollection(c)} className="p-1 rounded-md text-zinc-400 hover:text-rose-300 hover:bg-white/[0.08]"><Trash2 size={12} /></button>
                  </div>
                </div>
              );
            })}
            {navRow('none', filter === 'none', <><span className="w-[15px]" /><span className="flex-1 text-left">No collection</span><span className="max-md:mr-7 text-xs text-zinc-500">{noneCount}</span></>, () => setFilter('none'), null)}
          </div>

          {/* Articles */}
          <div data-tour="articles" className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 p-4 border-b border-white/[0.05]">
              <p className="text-sm font-semibold text-white mr-auto max-md:flex-1 max-md:min-w-0 truncate">
                {heading}
                <span className="ml-2 text-xs font-normal text-zinc-500">{published} published · {data.articles.length - published} draft</span>
              </p>
              {typeof filter === 'number' &&
                (sectionDraft?.id === 'new' ? (
                  <input
                    autoFocus
                    value={sectionDraft.title}
                    maxLength={120}
                    placeholder="Section name, e.g. Tracking"
                    onChange={(e) => setSectionDraft({ id: 'new', title: e.target.value })}
                    onBlur={() => void saveSection()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                      if (e.key === 'Escape') setSectionDraft(null);
                    }}
                    className="max-md:order-3 w-52 bg-black/20 border border-white/[0.12] rounded-full px-3 py-1.5 text-sm text-white placeholder-zinc-500 focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setSectionDraft({ id: 'new', title: '' })}
                    title="Group this collection's articles under headings"
                    className="max-md:order-3 inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs text-zinc-300 bg-white/[0.06] hover:bg-white/[0.1]"
                  >
                    <Plus size={12} /> Add section
                  </button>
                ))}
              <div className="relative max-md:order-2 max-md:w-full">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search articles by title or description"
                  className="w-48 max-md:w-full bg-black/20 border border-white/[0.08] rounded-full pl-8 pr-3 py-1.5 text-sm text-white focus:outline-none focus:border-white/[0.2]"
                />
                {!query && <SearchHints words={SEARCH_HINTS} className="left-[33px] text-sm" />}
              </div>
              <div className="relative max-md:order-3 flex items-center rounded-full bg-black/20 p-0.5">
                <SlidingPill activeKey={statusFilter} className="bg-white/[0.14] shadow-sm" />
                {(['any', 'published', 'draft'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setStatusFilter(s)}
                    data-active={statusFilter === s}
                    className={`relative z-10 px-3 py-1 rounded-full text-xs font-medium transition-colors duration-200 ${statusFilter === s ? 'text-white' : 'text-zinc-400 hover:text-white'}`}
                  >
                    {s === 'any' ? 'All' : s === 'published' ? 'Published' : 'Drafts'}
                  </button>
                ))}
              </div>
              <PickCard
                selecting={selecting}
                all={allChosen}
                count={chosen.length}
                disabled={visible.length === 0}
                busy={bulkBusy ? 'Working…' : undefined}
                what="articles"
                allLabel={`Select all ${visible.length}`}
                onStart={() => setSelecting(true)}
                onToggleAll={toggleAll}
                onDelete={() => setBulkDelete(true)}
                onStop={stopSelecting}
              />
            </div>

            {visible.length === 0 ? (
              <EmptyState
                icon={BookOpen}
                title={data.articles.length === 0 ? 'No articles yet' : 'No articles here'}
                text={
                  data.articles.length === 0
                    ? 'Answers you write once, for customers to find on their own.'
                    : 'Try another collection, status or search.'
                }
                action={
                  data.articles.length === 0
                    ? { label: 'Write your first article', onClick: () => void newArticle() }
                    : { label: 'Show all articles', onClick: () => { setFilter('all'); setStatusFilter('any'); setQuery(''); } }
                }
              />
            ) : (
              <div className="article-list lined" data-selecting={selecting}>
                {!grouped ? (
                  rowsOf('all', visible)
                ) : (
                  <>
                    {colSections.length > 0 && sectionHeader(null, 'Not in a section', looseRows.length)}
                    {rowsOf('loose', looseRows)}
                    {colSections.map((sec) => {
                      const rows = visible.filter((a) => a.section_id === sec.id);
                      return (
                        <div key={`s${sec.id}`} className="lined border-t border-white/[0.04]">
                          {sectionHeader(sec, sec.title, rows.length)}
                          {rowsOf(`s${sec.id}`, rows)}
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {chosen.length > 0 && data &&
        createPortal(
          <div className="fixed bottom-5 left-1/2 -translate-x-1/2 max-md:inset-x-3 max-md:translate-x-0 max-md:bottom-[calc(76px+env(safe-area-inset-bottom))] z-[70] flex flex-wrap items-center justify-center gap-2 md:max-w-[calc(100vw-24px)] rounded-2xl bg-[#1b1c21]/95 backdrop-blur-xl border border-white/[0.1] shadow-2xl px-3 py-2.5 apple-enter">
            <button type="button" disabled={bulkBusy} onClick={() => void runBulk('publish')} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200 disabled:opacity-50">
              {bulkBusy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Publish
            </button>
            <button type="button" disabled={bulkBusy} onClick={() => void runBulk('unpublish')} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm text-zinc-200 bg-white/[0.07] hover:bg-white/[0.12] disabled:opacity-50">
              <EyeOff size={13} /> Unpublish
            </button>
            <DarkSelect
              value=""
              placeholder="Move to…"
              ariaLabel="Move to collection"
              disabled={bulkBusy}
              menuClassName="bottom-full mb-1.5 mt-0"
              onChange={(v) => void runBulk('move', { collection_id: v === 'none' ? null : Number(v) })}
              options={[...data.collections.map((c) => ({ value: String(c.id), label: c.title })), { value: 'none', label: 'No collection' }]}
            />
            <DarkSelect
              value=""
              placeholder="Who can see…"
              ariaLabel="Who can see them"
              disabled={bulkBusy}
              menuClassName="bottom-full mb-1.5 mt-0"
              onChange={(v) => void runBulk('audience', { audience: v })}
              options={[
                { value: 'everyone', label: 'Everyone' },
                { value: 'signed_in', label: 'Signed-in customers' },
                { value: 'team', label: 'Team only' },
              ]}
            />
          </div>,
          document.body,
        )}
      <ConfirmDialog
        open={bulkDelete}
        title={`Delete ${chosen.length} article${chosen.length === 1 ? '' : 's'}?`}
        message="They are removed from your help site and the chatbot. This can't be undone."
        onConfirm={() => {
          setBulkDelete(false);
          void runBulk('delete');
        }}
        onCancel={() => setBulkDelete(false)}
      />
      {siteOpen &&
        createPortal(
          <HelpSiteSettings onClose={() => setSiteOpen(false)} onSaved={() => void load()} />,
          document.body,
        )}
      {importOpen && data &&
        createPortal(
          <HelpImport collections={data.collections} onClose={() => setImportOpen(false)} onChanged={() => void load()} />,
          document.body,
        )}
      {collectionDialog && createPortal(
        <CollectionDialog
          initial={collectionDialog === 'new' ? null : collectionDialog}
          onClose={() => setCollectionDialog(null)}
          onSaved={() => void load()}
        />,
        document.body,
      )}
      <ConfirmDialog
        open={deleteSection != null}
        title={`Delete section "${deleteSection?.title ?? ''}"?`}
        message="Its articles aren't deleted: they stay in the collection, just not under this heading."
        onConfirm={() => deleteSection && void removeSection(deleteSection)}
        onCancel={() => setDeleteSection(null)}
      />
      <ConfirmDialog
        open={deleteCollection != null}
        title={`Delete "${deleteCollection?.title ?? ''}"?`}
        message="Its articles aren't deleted: they move to No collection."
        onConfirm={() => deleteCollection && void removeCollection(deleteCollection)}
        onCancel={() => setDeleteCollection(null)}
      />
    </div>
  );
}
