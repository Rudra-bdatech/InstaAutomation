import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  EditorContent,
  getHTMLFromFragment,
  useEditor,
  useEditorState,
  type Editor,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { Placeholder } from '@tiptap/extensions';
import { TableKit } from '@tiptap/extension-table';
import {
  AlertTriangle,
  ArrowLeft,
  Bold,
  Bot,
  Check,
  Code,
  ExternalLink,
  Eye,
  Globe,
  UserCheck,
  Heading2,
  Heading3,
  History,
  ImagePlus,
  Info,
  Italic,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Lock,
  Minus,
  Quote,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  SquareCode,
  Strikethrough,
  Table2,
  Underline as UnderlineIcon,
  Undo2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { SWIPE_ROW } from './swipeRow';
import { SlidingPill } from './SlidingPill';
import { api, jsonBody } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { MobileBottomSheet } from './MobileBottomSheet';
import { useSlideAway } from './PopUp';
import { DarkSelect } from './DarkSelect';
import { Callout, VideoEmbed, insertBlock, toEmbedUrl } from './helpEditorExtensions';
import OverlayScrollbar from './OverlayScrollbar';
import { BonePage } from './Skeleton';
import { imageTooBig } from '../smallPhoto';

export type Audience = 'everyone' | 'signed_in' | 'team';

export function audienceOf(a: { internal: boolean; audience?: Audience }): Audience {
  return a.audience ?? (a.internal ? 'team' : 'everyone');
}

export interface HelpArticle {
  id: number;
  collection_id: number | null;
  section_id?: number | null;
  slug: string;
  title: string;
  description: string;
  position: number;
  status: 'draft' | 'published';
  has_unpublished_changes: boolean;
  author: string | null;
  views: number;
  helpful: number;
  not_helpful: number;
  in_bot: boolean;
  internal: boolean;
  audience?: Audience;
  published_at_ms: number | null;
  updated_at_ms: number;
  url: string | null;
  body_html?: string;
}

export interface HelpSection {
  id: number;
  collection_id: number;
  title: string;
  position: number;
}

export interface HelpCollection {
  id: number;
  title: string;
  slug: string;
  description: string;
  icon: string;
  position: number;
  article_count: number;
}

interface Version {
  id: number;
  title: string;
  description: string;
  body_html: string;
  author: string | null;
  created_at_ms: number;
}

type SaveState = 'saved' | 'saving' | 'error';

async function errorText(res: Response): Promise<string> {
  const data = await res.json().catch(() => null);
  return typeof data?.detail === 'string' ? data.detail : 'Something went wrong';
}

interface Feedback {
  id: number;
  reason: 'unclear' | 'outdated' | 'missing' | 'other';
  comment: string;
  source: 'site' | 'chat';
  created_at_ms: number;
}

const REASONS: Record<Feedback['reason'], string> = {
  unclear: 'Hard to understand',
  outdated: 'Out of date or wrong',
  missing: "Didn't answer the question",
  other: 'Something else',
};

function when(ms: number | null): string {
  if (!ms) return '';
  return new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const toolBtn = (active: boolean) =>
  `h-8 min-w-8 px-1.5 inline-flex items-center justify-center rounded-lg transition-colors ${
    active ? 'bg-white/[0.14] text-white' : 'text-zinc-400 hover:text-white hover:bg-white/[0.07]'
  }`;

export function Toolbar({
  editor,
  onImage,
  onVideo,
  onLink,
  uploading,
  ai,
}: {
  editor: Editor;
  onImage: () => void;
  onVideo: () => void;
  onLink: () => void;
  uploading: boolean;
  ai?: React.ReactNode;
}) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: e.isActive('link'),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      quote: e.isActive('blockquote'),
      codeBlock: e.isActive('codeBlock'),
      info: e.isActive('callout', { kind: 'info' }),
      tip: e.isActive('callout', { kind: 'tip' }),
      warning: e.isActive('callout', { kind: 'warning' }),
      table: e.isActive('table'),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const c = () => editor.chain().focus();
  const sep = <span className="w-px h-5 bg-white/[0.08] mx-1 shrink-0" />;
  return (
    <div className={`flex flex-wrap items-center gap-0.5 px-2 py-1.5 [&>*]:shrink-0 ${SWIPE_ROW}`}>
      {ai}
      {ai && sep}
      <button type="button" title="Undo" disabled={!s.canUndo} className={`${toolBtn(false)} disabled:opacity-30`} onClick={() => c().undo().run()}><Undo2 size={15} /></button>
      <button type="button" title="Redo" disabled={!s.canRedo} className={`${toolBtn(false)} disabled:opacity-30`} onClick={() => c().redo().run()}><Redo2 size={15} /></button>
      {sep}
      <button type="button" title="Heading" className={toolBtn(s.h2)} onClick={() => c().toggleHeading({ level: 2 }).run()}><Heading2 size={16} /></button>
      <button type="button" title="Subheading" className={toolBtn(s.h3)} onClick={() => c().toggleHeading({ level: 3 }).run()}><Heading3 size={16} /></button>
      {sep}
      <button type="button" title="Bold (Ctrl+B)" className={toolBtn(s.bold)} onClick={() => c().toggleBold().run()}><Bold size={15} /></button>
      <button type="button" title="Italic (Ctrl+I)" className={toolBtn(s.italic)} onClick={() => c().toggleItalic().run()}><Italic size={15} /></button>
      <button type="button" title="Underline (Ctrl+U)" className={toolBtn(s.underline)} onClick={() => c().toggleUnderline().run()}><UnderlineIcon size={15} /></button>
      <button type="button" title="Strikethrough" className={toolBtn(s.strike)} onClick={() => c().toggleStrike().run()}><Strikethrough size={15} /></button>
      <button type="button" title="Inline code" className={toolBtn(s.code)} onClick={() => c().toggleCode().run()}><Code size={15} /></button>
      <button type="button" title="Link (Ctrl+K)" className={toolBtn(s.link)} onClick={onLink}><Link2 size={15} /></button>
      {sep}
      <button type="button" title="Bulleted list" className={toolBtn(s.bullet)} onClick={() => c().toggleBulletList().run()}><List size={16} /></button>
      <button type="button" title="Numbered list" className={toolBtn(s.ordered)} onClick={() => c().toggleOrderedList().run()}><ListOrdered size={16} /></button>
      <button type="button" title="Quote" className={toolBtn(s.quote)} onClick={() => c().toggleBlockquote().run()}><Quote size={15} /></button>
      <button type="button" title="Code block" className={toolBtn(s.codeBlock)} onClick={() => c().toggleCodeBlock().run()}><SquareCode size={15} /></button>
      {sep}
      <button type="button" title="Info box" className={toolBtn(s.info)} onClick={() => c().toggleCallout('info').run()}><Info size={15} className="text-sky-300" /></button>
      <button type="button" title="Tip box" className={toolBtn(s.tip)} onClick={() => c().toggleCallout('tip').run()}><Lightbulb size={15} className="text-emerald-300" /></button>
      <button type="button" title="Warning box" className={toolBtn(s.warning)} onClick={() => c().toggleCallout('warning').run()}><AlertTriangle size={15} className="text-amber-300" /></button>
      {sep}
      <button type="button" title="Image" className={toolBtn(false)} onClick={onImage} disabled={uploading}>
        {uploading ? <Loader2 size={15} className="animate-spin" /> : <ImagePlus size={15} />}
      </button>
      <button type="button" title="Video (YouTube, Vimeo, Loom)" className={toolBtn(false)} onClick={onVideo}><Video size={16} /></button>
      <button
        type="button"
        title={s.table ? 'Remove table' : 'Table'}
        className={toolBtn(s.table)}
        onClick={() =>
          s.table
            ? c().deleteTable().run()
            : c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
        }
      >
        <Table2 size={15} />
      </button>
      <button type="button" title="Divider" className={toolBtn(false)} onClick={() => c().setHorizontalRule().run()}><Minus size={16} /></button>
      {s.table && (
        <>
          {sep}
          <button type="button" className={`${toolBtn(false)} text-xs`} onClick={() => c().addRowAfter().run()}>+ Row</button>
          <button type="button" className={`${toolBtn(false)} text-xs`} onClick={() => c().addColumnAfter().run()}>+ Column</button>
          <button type="button" className={`${toolBtn(false)} text-xs`} onClick={() => c().deleteRow().run()}>− Row</button>
          <button type="button" className={`${toolBtn(false)} text-xs`} onClick={() => c().deleteColumn().run()}>− Column</button>
        </>
      )}
    </div>
  );
}

const AI_ACTIONS: { key: string; label: string }[] = [
  { key: 'improve', label: 'Improve writing' },
  { key: 'grammar', label: 'Fix spelling & grammar' },
  { key: 'shorter', label: 'Make shorter' },
  { key: 'longer', label: 'Make longer' },
  { key: 'simpler', label: 'Simplify language' },
  { key: 'friendly', label: 'Friendlier tone' },
  { key: 'formal', label: 'More formal tone' },
];

/** "AI" in the toolbar: rewrites the selected text, or the whole article when nothing is
 *  selected. The result goes in as one edit, so Undo brings the old text back. */
function AiMenu({ editor, onError }: { editor: Editor; onError: (msg: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const hasSelection = useEditorState({ editor, selector: ({ editor: e }) => !e.state.selection.empty });

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-ai-menu]')) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const run = async (action: string) => {
    setOpen(false);
    const { from, to, empty } = editor.state.selection;
    const range = empty ? { from: 0, to: editor.state.doc.content.size } : { from, to };
    const html = empty
      ? editor.getHTML()
      : getHTMLFromFragment(editor.state.doc.slice(from, to).content, editor.schema);
    setBusy(action);
    try {
      const res = await api('/api/help/ai', { method: 'POST', ...jsonBody({ action, html }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.html) {
        onError(typeof data?.detail === 'string' ? data.detail : 'The AI could not rewrite this. Try again.');
        return;
      }
      editor.chain().focus().insertContentAt(range, data.html).run();
    } catch {
      onError('The AI could not rewrite this. Try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-ai-menu
        title="Write with AI"
        disabled={busy != null}
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect();
          if (r) setPos({ left: r.left, top: r.bottom + 6 });
          setOpen((o) => !o);
        }}
        className={`${toolBtn(open).replace('text-zinc-400', 'text-violet-300')} gap-1.5 px-2.5 text-[13px] font-medium disabled:opacity-70`}
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
        {busy ? 'Writing…' : 'AI'}
      </button>
      {open && pos && createPortal(
        <div
          data-ai-menu
          style={{ left: pos.left, top: pos.top }}
          className="fixed z-[80] w-60 rounded-2xl bg-[#1c1d22] border border-white/[0.08] shadow-2xl p-1.5 apple-enter"
        >
          <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-zinc-500">
            {hasSelection ? 'Rewrite the selected text' : 'Rewrite the whole article (select text to change just part)'}
          </p>
          {AI_ACTIONS.map((a) => (
            <button
              key={a.key}
              type="button"
              onClick={() => void run(a.key)}
              className="w-full text-left px-2.5 py-1.5 rounded-lg text-sm text-zinc-200 hover:bg-white/[0.07]"
            >
              {a.label}
            </button>
          ))}
          <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-zinc-500 border-t border-white/[0.06] mt-1">
            Check the result before publishing. Undo (Ctrl+Z) brings the old text back.
          </p>
        </div>,
        document.body,
      )}
    </>
  );
}

/** A small centred box asking for one web address (links and videos). */
export function UrlPrompt({
  title,
  placeholder,
  initial,
  onSubmit,
  onRemove,
  onClose,
  articles,
}: {
  title: string;
  placeholder: string;
  initial: string;
  onSubmit: (value: string) => string | null;
  onRemove?: () => void;
  onClose: () => void;
  /** Other help articles, offered as quick picks (typing filters them). */
  articles?: { title: string; url: string }[];
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const { phone, open, close } = useSlideAway(onClose);
  const typed = value.trim().toLowerCase();
  const looksLikeUrl = /^(https?:|mailto:|tel:|www\.)/.test(typed) || typed.includes('/');
  const picks = looksLikeUrl
    ? []
    : (articles ?? []).filter((a) => !typed || a.title.toLowerCase().includes(typed)).slice(0, 6);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const err = onSubmit(value.trim());
    if (err) setError(err);
    else close();
  };
  const fields = (
    <>
        <input
          autoFocus={!phone}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          placeholder={placeholder}
          className="w-full bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2]"
        />
        {error && <p className="text-xs text-rose-300">{error}</p>}
        {picks.length > 0 && (
          <div className="space-y-1">
            <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">
              {typed ? 'Matching articles' : 'Or link to an article'}
            </p>
            <div className="max-h-48 overflow-y-auto no-scrollbar relative rounded-xl border border-white/[0.06] divide-y divide-white/[0.04]">
              {picks.map((a) => (
                <button
                  key={a.url}
                  type="button"
                  onClick={() => {
                    const err = onSubmit(a.url);
                    if (err) setError(err);
                    else close();
                  }}
                  className="w-full text-left px-3 py-2 text-sm text-zinc-200 hover:bg-white/[0.05] min-h-[44px] md:min-h-0 truncate"
                >
                  {a.title}
                </button>
              ))}
            <OverlayScrollbar />
            </div>
          </div>
        )}
        <div className="flex items-center justify-end gap-2">
          {onRemove && (
            <button type="button" onClick={() => { onRemove(); close(); }} className="mr-auto min-h-[44px] md:min-h-0 text-sm md:text-xs text-rose-300 hover:text-rose-200">
              Remove link
            </button>
          )}
          <button type="button" onClick={close} className={`px-5 md:px-4 py-1.5 min-h-[44px] md:min-h-0 rounded-full text-sm text-zinc-300 hover:bg-white/[0.07] ${phone ? 'bg-white/[0.08]' : ''}`}>Cancel</button>
          <button type="submit" className="px-5 md:px-4 py-1.5 min-h-[44px] md:min-h-0 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200">Done</button>
        </div>
    </>
  );
  if (phone) {
    return (
      <MobileBottomSheet
        open={open}
        onClose={close}
        label={title}
        header={<h2 className="px-5 pb-2 text-[17px] font-semibold tracking-tight text-white">{title}</h2>}
      >
        <form onSubmit={submit} className="px-3 pb-1 space-y-3">{fields}</form>
      </MobileBottomSheet>
    );
  }
  return createPortal(
    <div className="fixed inset-0 z-[90] bg-black/50 backdrop-blur-[3px] flex items-center justify-center p-4" onClick={onClose}>
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
        className="w-full max-w-md rounded-[22px] bg-[#1c1d22] border border-white/[0.08] p-5 space-y-3 shadow-2xl"
      >
        <p className="text-sm font-semibold text-white">{title}</p>
        {fields}
      </form>
    </div>,
    document.body,
  );
}

export function HelpArticleEditor({
  articleId,
  collections,
  sections = [],
  articles = [],
  onClose,
  onChanged,
}: {
  articleId: number;
  collections: HelpCollection[];
  sections?: HelpSection[];
  articles?: HelpArticle[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [article, setArticle] = useState<HelpArticle | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [prompt, setPrompt] = useState<'link' | 'video' | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [preview, setPreview] = useState<Version | null>(null);
  const [confirm, setConfirm] = useState<'delete' | 'unpublish' | 'discard' | null>(null);
  // Below the lg breakpoint the details panel opens as a drawer from this button.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [slugDraft, setSlugDraft] = useState('');
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const [showAllFeedback, setShowAllFeedback] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const pending = useRef<Record<string, unknown>>({});
  const timer = useRef<number | null>(null);
  const loaded = useRef(false);

  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const body = pending.current;
    if (!Object.keys(body).length) return true;
    pending.current = {};
    setSaveState('saving');
    const res = await api(`/api/help/articles/${articleId}`, { method: 'PATCH', ...jsonBody(body) });
    if (!res.ok) {
      pending.current = { ...body, ...pending.current };
      setSaveState('error');
      setError(await errorText(res));
      return false;
    }
    const data: HelpArticle = await res.json();
    setArticle((prev) => (prev ? { ...data, body_html: prev.body_html } : data));
    setSlugDraft(data.slug);
    if (!Object.keys(pending.current).length) setSaveState('saved');
    return true;
  }, [articleId]);

  const queueSave = useCallback(
    (patch: Record<string, unknown>) => {
      pending.current = { ...pending.current, ...patch };
      setSaveState('saving');
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), 700);
    },
    [flush],
  );

  // Set below once uploadImage exists; the editor's paste/drop handlers call it.
  const uploadRef = useRef<(file: File, pos?: number) => void>(() => {});
  const imageFiles = (list: FileList | null | undefined) =>
    Array.from(list ?? []).filter((f) => f.type.startsWith('image/'));

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: { openOnClick: false, autolink: true, HTMLAttributes: { target: '_blank' } },
      }),
      Image.configure({ HTMLAttributes: { loading: 'lazy' } }),
      Placeholder.configure({ placeholder: 'Start writing… Use the toolbar for headings, lists, images and more.' }),
      TableKit.configure({ table: { resizable: false } }),
      Callout,
      VideoEmbed,
    ],
    editorProps: {
      attributes: { class: 'help-prose focus:outline-none min-h-[45vh] pb-24' },
      handlePaste: (_view, event) => {
        const files = imageFiles(event.clipboardData?.files);
        if (!files.length) return false;
        event.preventDefault();
        files.forEach((f) => uploadRef.current(f));
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = imageFiles(event.dataTransfer?.files);
        if (!files.length) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        files.forEach((f) => uploadRef.current(f, pos));
        return true;
      },
    },
    onUpdate: ({ editor: e }) => {
      if (loaded.current) queueSave({ body_html: e.getHTML() });
    },
  });

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await api(`/api/help/articles/${articleId}`);
      if (!alive) return;
      if (!res.ok) {
        setError(await errorText(res));
        return;
      }
      const data: HelpArticle = await res.json();
      setArticle(data);
      setTitle(data.title);
      setDescription(data.description);
      setSlugDraft(data.slug);
      if (editor) {
        loaded.current = false;
        editor.commands.setContent(data.body_html || '', { emitUpdate: false });
        loaded.current = true;
      }
    })();
    return () => {
      alive = false;
    };
  }, [articleId, editor]);

  // Why readers said the article didn't help.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await api(`/api/help/articles/${articleId}/feedback`);
      if (alive && res.ok) setFeedback((await res.json()).feedback);
    })();
    return () => {
      alive = false;
    };
  }, [articleId]);

  const dismissFeedback = async (id: number) => {
    setFeedback((prev) => prev.filter((f) => f.id !== id));
    const res = await api(`/api/help/feedback/${id}`, { method: 'DELETE' });
    if (!res.ok) setError(await errorText(res));
  };

  // Save before leaving the page or closing the tab.
  useEffect(() => {
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (Object.keys(pending.current).length) {
        void flush();
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [flush]);

  const close = async () => {
    await flush();
    onChanged();
    onClose();
  };

  const action = async (name: 'publish' | 'unpublish' | 'discard') => {
    setBusy(name);
    setError(null);
    if (!(await flush())) {
      setBusy(null);
      return;
    }
    const res = await api(`/api/help/articles/${articleId}/${name}`, { method: 'POST' });
    setBusy(null);
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    const data: HelpArticle = await res.json();
    setArticle(data);
    if (name === 'discard') {
      setTitle(data.title);
      setDescription(data.description);
      loaded.current = false;
      editor?.commands.setContent(data.body_html || '', { emitUpdate: false });
      loaded.current = true;
    }
    setVersions(null);
    onChanged();
  };

  const remove = async () => {
    setConfirm(null);
    if (timer.current) window.clearTimeout(timer.current);
    pending.current = {};
    const res = await api(`/api/help/articles/${articleId}`, { method: 'DELETE' });
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    onChanged();
    onClose();
  };

  const openHistory = async () => {
    setHistoryOpen(true);
    const res = await api(`/api/help/articles/${articleId}/versions`);
    if (res.ok) setVersions(await res.json());
  };

  const restore = async (v: Version) => {
    await flush();
    const res = await api(`/api/help/articles/${articleId}/versions/${v.id}/restore`, { method: 'POST' });
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    const data: HelpArticle = await res.json();
    setArticle(data);
    setTitle(data.title);
    setDescription(data.description);
    loaded.current = false;
    editor?.commands.setContent(data.body_html || '', { emitUpdate: false });
    loaded.current = true;
    setPreview(null);
    setHistoryOpen(false);
  };

  const uploadImage = async (file: File, pos?: number) => {
    if (!editor) return;
    const tooBig = imageTooBig(file);
    setError(tooBig);
    if (tooBig) return;
    setUploading(true);
    const form = new FormData();
    form.append('file', file);
    const res = await api('/api/media/upload', { method: 'POST', body: form });
    setUploading(false);
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    const data = await res.json().catch(() => null);
    if (!data?.url) return;
    const image = { type: 'image', attrs: { src: String(data.url), alt: file.name.replace(/\.[^.]+$/, '') } };
    insertBlock(editor, image, pos);
  };
  uploadRef.current = (file, pos) => void uploadImage(file, pos);

  const [describing, setDescribing] = useState(false);
  const writeDescription = async () => {
    if (!editor) return;
    setDescribing(true);
    try {
      const res = await api('/api/help/ai', {
        method: 'POST',
        ...jsonBody({ action: 'describe', html: editor.getHTML(), title }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.text) {
        setError(typeof data?.detail === 'string' ? data.detail : 'The AI could not write a description. Try again.');
        return;
      }
      setDescription(data.text);
      queueSave({ description: data.text });
    } catch {
      setError('The AI could not write a description. Try again.');
    } finally {
      setDescribing(false);
    }
  };

  const moveTo = async (value: string, sectionId: number | null = null) => {
    const cid = value === 'none' ? null : Number(value);
    const res = await api(`/api/help/articles/${articleId}`, {
      method: 'PATCH',
      ...jsonBody({ collection_id: cid, section_id: sectionId, move: true }),
    });
    if (res.ok) {
      const data: HelpArticle = await res.json();
      setArticle((prev) => (prev ? { ...data, body_html: prev.body_html } : data));
      onChanged();
    } else setError(await errorText(res));
  };

  const setAudience = async (audience: Audience) => {
    if (!article || audienceOf(article) === audience) return;
    const res = await api(`/api/help/articles/${articleId}`, { method: 'PATCH', ...jsonBody({ audience }) });
    if (res.ok) {
      const data: HelpArticle = await res.json();
      setArticle((prev) => (prev ? { ...data, body_html: prev.body_html } : data));
      onChanged();
    } else setError(await errorText(res));
  };

  const saveSlug = async () => {
    if (!article || slugDraft.trim() === article.slug) return;
    const res = await api(`/api/help/articles/${articleId}`, { method: 'PATCH', ...jsonBody({ slug: slugDraft }) });
    if (res.ok) {
      const data: HelpArticle = await res.json();
      setArticle((prev) => (prev ? { ...data, body_html: prev.body_html } : data));
      setSlugDraft(data.slug);
    } else setError(await errorText(res));
  };

  // On desktop the editor fills the app's page area exactly: the writing panel and the
  // settings column each scroll on their own, instead of the whole page scrolling.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [fitHeight, setFitHeight] = useState<number | null>(null);
  const ready = !!article && !!editor;
  useEffect(() => {
    const main = rootRef.current?.closest('main');
    if (!main) return;
    const measure = () => {
      if (window.innerWidth < 768) {
        setFitHeight(null);
        return;
      }
      const cs = getComputedStyle(main);
      setFitHeight(main.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(main);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [ready]);

  if (!article || !editor) {
    return (
      <div className="flex-1 flex items-center justify-center text-zinc-500 text-sm gap-2">
        {error || <div className="w-full self-start"><BonePage tiles={0} label="Loading article" /></div>}
      </div>
    );
  }

  const published = article.status === 'published';
  const changed = article.has_unpublished_changes;
  const rated = article.helpful + article.not_helpful;

  const pill = 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-sm text-zinc-200 bg-white/[0.06] hover:bg-white/[0.1] disabled:opacity-40';
  const iconPill = 'inline-flex items-center justify-center h-9 w-9 rounded-full text-zinc-300 bg-white/[0.06] hover:bg-white/[0.1] hover:text-white';

  return (
    <div ref={rootRef} style={fitHeight ? { height: fitHeight } : undefined} className="flex flex-col gap-4">
      {/* Top bar */}
      <div className="shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void close()} className={pill}>
            <ArrowLeft size={15} /> Articles
          </button>
          <div className="min-w-0 hidden md:flex items-center gap-1.5 text-sm text-zinc-500 px-1">
            <span>Help Center</span>
            <span className="text-zinc-600">/</span>
            <span className="truncate max-w-[220px]">{article.collection_id == null ? 'No collection' : (collections.find((c) => c.id === article.collection_id)?.title ?? 'Collection')}</span>
          </div>
          <span
            className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
              !published
                ? 'bg-white/[0.07] text-zinc-300'
                : changed
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'bg-emerald-500/15 text-emerald-300'
            }`}
          >
            {!published ? 'Draft' : changed ? 'Unpublished changes' : 'Published'}
          </span>
          {article.internal && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-violet-500/15 text-violet-300" title="Only your team can see this article">
              <Lock size={11} /> Internal
            </span>
          )}
          {audienceOf(article) === 'signed_in' && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-500/15 text-sky-300" title="Only customers signed in on your website can read it">
              <UserCheck size={11} /> Signed-in
            </span>
          )}
          <span className="text-xs text-zinc-500 hidden sm:inline-flex items-center gap-1">
            {saveState === 'saving' ? (
              <><Loader2 size={12} className="animate-spin" /> Saving…</>
            ) : saveState === 'error' ? (
              <span className="text-rose-300">Not saved</span>
            ) : (
              <><Check size={12} /> Saved</>
            )}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {published && article.url && (
              <a href={article.url} target="_blank" rel="noreferrer" title="View live article" className={iconPill}>
                <ExternalLink size={15} />
              </a>
            )}
            <button type="button" title="Version history" onClick={() => void openHistory()} className={iconPill}>
              <History size={15} />
            </button>
            <button
              type="button"
              title="Article details: who can see it, collection, web address, delete"
              aria-label="Article details"
              onClick={() => setDetailsOpen(true)}
              className={`lg:hidden ${iconPill}`}
            >
              <SlidersHorizontal size={15} />
            </button>
            <button
              type="button"
              title="Preview as customers will see it"
              onClick={async () => {
                const tab = window.open('about:blank', '_blank');
                await flush();
                if (tab) tab.location.href = `/help-preview/${articleId}`;
              }}
              className={pill}
            >
              <Eye size={15} /> <span className="hidden sm:inline">Preview</span>
            </button>
            {changed && (
              <button type="button" onClick={() => setConfirm('discard')} className={`hidden sm:inline-flex ${pill}`}>
                <RotateCcw size={14} /> Discard changes
              </button>
            )}
            <button
              type="button"
              disabled={busy !== null || (published && !changed && saveState === 'saved')}
              onClick={() => void action('publish')}
              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-4 md:px-5 py-2 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200 disabled:opacity-40"
            >
              {busy === 'publish' ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
              {!published ? 'Publish' : <span>Publish<span className="max-md:sr-only"> changes</span></span>}
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="shrink-0 flex items-center gap-2 rounded-xl bg-rose-500/10 border border-rose-500/20 px-3 py-2 text-sm text-rose-200">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)}><X size={14} /></button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex items-stretch gap-4">
        {/* Writing area: a panel like the article list, with the toolbar along its top */}
        <div className="flex-1 min-w-0 flex flex-col bg-white/[0.04] border border-white/[0.03] rounded-[22px] md:overflow-hidden">
          <div className="article-tools sticky top-0 z-10 shrink-0 rounded-t-[22px] bg-[#1b1c20]/95 backdrop-blur-xl border-b border-white/[0.06] px-2 md:px-4">
            <Toolbar
              editor={editor}
              uploading={uploading}
              onImage={() => fileRef.current?.click()}
              onVideo={() => setPrompt('video')}
              onLink={() => setPrompt('link')}
              ai={<AiMenu editor={editor} onError={setError} />}
            />
          </div>
          <div className="flex-1 min-h-0 md:overflow-y-auto no-scrollbar relative">
          <div className="max-w-[820px] mx-auto px-5 md:px-10 pt-8 pb-16">
            <textarea
              value={title}
              rows={1}
              ref={(el) => {
                if (el) {
                  el.style.height = 'auto';
                  el.style.height = `${el.scrollHeight}px`;
                }
              }}
              onChange={(e) => {
                setTitle(e.target.value);
                queueSave({ title: e.target.value });
              }}
              onInput={(e) => {
                const el = e.currentTarget;
                el.style.height = 'auto';
                el.style.height = `${el.scrollHeight}px`;
              }}
              placeholder="Article title"
              maxLength={200}
              className="w-full resize-none overflow-hidden bg-transparent text-[32px] leading-tight font-semibold tracking-tight text-white placeholder-zinc-600 focus:outline-none"
            />
            <div className="group/desc flex items-center gap-2 mt-2">
              <input
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  queueSave({ description: e.target.value });
                }}
                placeholder="Short description — shown under the title, in search results and on Google"
                maxLength={300}
                className="flex-1 min-w-0 bg-transparent text-[15px] text-zinc-400 placeholder-zinc-600 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void writeDescription()}
                disabled={describing}
                title="Write the description with AI, from the article"
                className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-violet-300 hover:bg-white/[0.07] disabled:opacity-70 ${
                  description.trim() && !describing ? 'opacity-0 group-hover/desc:opacity-100 focus:opacity-100' : ''
                }`}
              >
                {describing ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                {describing ? 'Writing…' : 'Write with AI'}
              </button>
            </div>
            <div className="mt-8">
              <EditorContent editor={editor} />
            </div>
          </div>
          <OverlayScrollbar keep="article" />
          </div>
        </div>

        {/* Details: one small panel per setting. On smaller screens it's a drawer. */}
        {detailsOpen && (
          <div className="lg:hidden fixed inset-0 z-40 bg-black/50" onClick={() => setDetailsOpen(false)} />
        )}
        <aside
          className={`${
            detailsOpen
              ? 'flex fixed z-50 inset-y-3 right-3 w-[min(320px,calc(100vw-24px))] rounded-[22px] bg-[#1c1d22] border border-white/[0.08] p-3 shadow-2xl'
              : 'hidden'
          } lg:relative lg:z-auto lg:flex lg:w-[300px] lg:rounded-none lg:bg-transparent lg:border-0 lg:p-0 lg:shadow-none flex-col gap-3 shrink-0 overflow-y-auto no-scrollbar pr-1 [&>*]:shrink-0`}
        >
            <div className="lg:hidden flex items-center justify-between px-1">
              <p className="text-sm font-medium text-white">Article details</p>
              <button type="button" aria-label="Close details" onClick={() => setDetailsOpen(false)} className={iconPill}>
                <X size={15} />
              </button>
            </div>
            <section className="rounded-[18px] bg-white/[0.04] border border-white/[0.03] p-4 space-y-2.5">
              <p className="text-xs font-medium text-zinc-400">Who can see it</p>
              <div className="relative grid grid-cols-3 gap-1 p-1 rounded-xl bg-black/20 border border-white/[0.08]">
                <SlidingPill activeKey={audienceOf(article)} className="!rounded-lg bg-white/[0.14] shadow-sm" />
                {([
                  ['everyone', 'Everyone', Globe],
                  ['signed_in', 'Signed-in', UserCheck],
                  ['team', 'Team', Lock],
                ] as const).map(([value, label, Icon]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => void setAudience(value)}
                    data-active={audienceOf(article) === value}
                    className={`relative z-10 flex items-center justify-center gap-1 py-1.5 rounded-lg text-[13px] transition-colors duration-200 ${
                      audienceOf(article) === value ? 'text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    <Icon size={13} /> {label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-zinc-500">
                {article.internal
                  ? "Internal: never on the help site, and the chatbot won't use it with customers. Suggest reply in the Inbox can still use it."
                  : audienceOf(article) === 'signed_in'
                    ? 'Only customers signed in on your website can read it: in the chat\'s Help tab, and the chatbot answers them from it. The help site shows a "sign in" page instead. Needs "My website has logins" in Chat settings.'
                    : 'Shown on your help site once published.'}
              </p>
            </section>
            <section className="rounded-[18px] bg-white/[0.04] border border-white/[0.03] p-4 space-y-2.5">
              <p className="text-xs font-medium text-zinc-400">Collection</p>
              <DarkSelect
                value={article.collection_id == null ? 'none' : String(article.collection_id)}
                onChange={(v) => void moveTo(v)}
                options={[
                  { value: 'none', label: 'No collection' },
                  ...collections.map((c) => ({ value: String(c.id), label: c.title })),
                ]}
              />
              {article.collection_id != null &&
                sections.some((s) => s.collection_id === article.collection_id) && (
                  <DarkSelect
                    value={article.section_id == null ? 'none' : String(article.section_id)}
                    onChange={(v) =>
                      void moveTo(String(article.collection_id), v === 'none' ? null : Number(v))
                    }
                    options={[
                      { value: 'none', label: 'No section' },
                      ...sections
                        .filter((s) => s.collection_id === article.collection_id)
                        .map((s) => ({ value: String(s.id), label: s.title })),
                    ]}
                  />
                )}
            </section>
            <section className="rounded-[18px] bg-white/[0.04] border border-white/[0.03] p-4 space-y-2.5">
              <p className="text-xs font-medium text-zinc-400">Web address</p>
              <div className="flex items-center rounded-xl bg-black/20 border border-white/[0.08] focus-within:border-white/[0.2]">
                <span className="pl-3 text-xs text-zinc-500 whitespace-nowrap">/{article.id}-</span>
                <input
                  value={slugDraft}
                  onChange={(e) => setSlugDraft(e.target.value)}
                  onBlur={() => void saveSlug()}
                  onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
                  className="flex-1 min-w-0 bg-transparent py-2 pr-3 text-sm text-white focus:outline-none"
                />
              </div>
              <p className="text-[11px] text-zinc-500">Old links keep working: the number at the start finds the article.</p>
            </section>
            <section className="rounded-[18px] bg-white/[0.04] border border-white/[0.03] p-4 space-y-2.5">
              <p className="text-xs font-medium text-zinc-400">Chatbot</p>
              <div className="flex items-start gap-2 text-sm text-zinc-300">
                <Bot size={16} className={`mt-0.5 shrink-0 ${article.in_bot ? 'text-emerald-300' : 'text-zinc-500'}`} />
                <span>
                  {article.in_bot && article.internal
                    ? "Your team gets suggestions from this article. The customer chatbot doesn't use it."
                    : article.in_bot && audienceOf(article) === 'signed_in'
                    ? 'The bot answers signed-in customers from this article (without a link).'
                    : article.in_bot
                    ? 'The bot answers from this article and links to it.'
                    : published
                      ? 'Adding to the bot… this takes a few seconds.'
                      : 'Publish to let the bot answer from this article.'}
                </span>
              </div>
            </section>
            {published && (
              <section className="rounded-[18px] bg-white/[0.04] border border-white/[0.03] p-4 space-y-2.5">
                <p className="text-xs font-medium text-zinc-400">Performance</p>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-xl bg-white/[0.04] p-3">
                    <p className="text-lg font-semibold text-white">{article.views.toLocaleString()}</p>
                    <p className="text-[11px] text-zinc-500">Views</p>
                  </div>
                  <div className="rounded-xl bg-white/[0.04] p-3">
                    <p className="text-lg font-semibold text-white">{rated ? `${Math.round((article.helpful / rated) * 100)}%` : '—'}</p>
                    <p className="text-[11px] text-zinc-500">Found it helpful{rated ? ` (${rated})` : ''}</p>
                  </div>
                </div>
              </section>
            )}
            {feedback.length > 0 && (
              <section className="rounded-[18px] bg-white/[0.04] border border-white/[0.03] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-zinc-400">Why readers said No</p>
                  <span className="text-[11px] text-zinc-500 tabular-nums">{feedback.length}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(REASONS) as Feedback['reason'][])
                    .map((r) => [r, feedback.filter((f) => f.reason === r).length] as const)
                    .filter(([, n]) => n > 0)
                    .sort((x, y) => y[1] - x[1])
                    .map(([r, n]) => (
                      <span key={r} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-rose-500/10 text-rose-200">
                        {REASONS[r]} <span className="text-rose-300/70 tabular-nums">{n}</span>
                      </span>
                    ))}
                </div>
                <ul className="space-y-2">
                  {(showAllFeedback ? feedback : feedback.slice(0, 5)).map((f) => (
                    <li key={f.id} className="group/fb rounded-xl bg-white/[0.04] px-3 py-2">
                      <div className="flex items-start gap-2">
                        <div className="flex-1 min-w-0">
                          <p className="text-[12px] font-medium text-zinc-200">{REASONS[f.reason] ?? f.reason}</p>
                          {f.comment && <p className="mt-0.5 text-[12px] text-zinc-300 break-words">“{f.comment}”</p>}
                          <p className="mt-1 text-[10px] text-zinc-500">
                            {when(f.created_at_ms)} · {f.source === 'chat' ? 'Chat widget' : 'Help site'}
                          </p>
                        </div>
                        <button
                          type="button"
                          title="Dismiss (fixed or not useful)"
                          aria-label="Dismiss"
                          onClick={() => void dismissFeedback(f.id)}
                          className="shrink-0 p-1 rounded-full text-zinc-500 hover:text-white hover:bg-white/[0.08] opacity-60 group-hover/fb:opacity-100"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                {feedback.length > 5 && (
                  <button type="button" onClick={() => setShowAllFeedback((v) => !v)} className="text-[12px] text-zinc-400 hover:text-white">
                    {showAllFeedback ? 'Show less' : `Show all ${feedback.length}`}
                  </button>
                )}
              </section>
            )}
            <section className="rounded-[18px] bg-white/[0.04] border border-white/[0.03] p-4 space-y-3">
              <div className="space-y-1 text-xs text-zinc-500">
                {article.author && <p>Written by {article.author}</p>}
                {article.published_at_ms && <p>Last published {when(article.published_at_ms)}</p>}
                <p>Last edited {when(article.updated_at_ms)}</p>
              </div>
              <div className="pt-3 border-t border-white/[0.06] flex flex-wrap gap-2">
                {published && (
                  <button type="button" onClick={() => { setDetailsOpen(false); setConfirm('unpublish'); }} className="block text-sm text-zinc-300 hover:text-white py-1">
                    Unpublish
                  </button>
                )}
                <button type="button" onClick={() => { setDetailsOpen(false); setConfirm('delete'); }} className="block text-sm text-rose-300 hover:text-rose-200 py-1">
                  Delete article
                </button>
              </div>
            </section>
        <OverlayScrollbar />
        </aside>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (fileRef.current) fileRef.current.value = '';
          if (f) void uploadImage(f);
        }}
      />

      {prompt === 'link' && (
        <UrlPrompt
          title="Link"
          placeholder="Paste a link, or type to find an article"
          initial={String(editor.getAttributes('link').href || '')}
          articles={articles
            .filter((a) => a.id !== articleId && a.status === 'published' && a.url)
            .map((a) => ({ title: a.title, url: a.url as string }))}
          onClose={() => setPrompt(null)}
          onRemove={editor.isActive('link') ? () => editor.chain().focus().extendMarkRange('link').unsetLink().run() : undefined}
          onSubmit={(v) => {
            if (!v) return 'Enter a web address.';
            const href = /^(https?:|mailto:|tel:)/i.test(v) ? v : `https://${v}`;
            const picked = articles.find((a) => a.url === v);
            const chain = editor.chain().focus().extendMarkRange('link');
            if (editor.state.selection.empty && !editor.isActive('link')) {
              chain.insertContent({ type: 'text', text: picked?.title || v, marks: [{ type: 'link', attrs: { href } }] }).run();
            } else chain.setLink({ href }).run();
            return null;
          }}
        />
      )}
      {prompt === 'video' && (
        <UrlPrompt
          title="Add a video"
          placeholder="Paste a YouTube, Vimeo or Loom link"
          initial=""
          onClose={() => setPrompt(null)}
          onSubmit={(v) => {
            const src = toEmbedUrl(v);
            if (!src) return 'Only YouTube, Vimeo and Loom links are supported.';
            insertBlock(editor, { type: 'videoEmbed', attrs: { src } });
            return null;
          }}
        />
      )}

      {historyOpen && createPortal(
        <div className="fixed inset-0 z-[80] flex justify-end p-1.5 bg-black/40 backdrop-blur-[2px] apple-backdrop" onClick={() => { setHistoryOpen(false); setPreview(null); }}>
          <div onClick={(e) => e.stopPropagation()} className="h-full w-full max-w-[720px] bg-[#141416] border border-[#262629] rounded-xl overflow-hidden flex flex-col shadow-2xl apple-drawer-right">
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
              <p className="text-sm font-semibold text-white">Version history</p>
              <button type="button" onClick={() => { setHistoryOpen(false); setPreview(null); }} className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]"><X size={16} /></button>
            </div>
            <div className="flex-1 min-h-0 flex">
              <div className="w-[230px] shrink-0 border-r border-white/[0.06] overflow-y-auto no-scrollbar relative p-2 space-y-1">
                <OverlayScrollbar topInset={0} />
                {versions === null ? (
                  <p className="p-3 text-xs text-zinc-500">Loading…</p>
                ) : versions.length === 0 ? (
                  <p className="p-3 text-xs text-zinc-500">A version is saved each time you publish.</p>
                ) : (
                  versions.map((v, i) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setPreview(v)}
                      className={`w-full text-left rounded-xl px-3 py-2 ${preview?.id === v.id ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]'}`}
                    >
                      <p className="text-sm text-white">{when(v.created_at_ms)}</p>
                      <p className="text-[11px] text-zinc-500">{i === 0 ? 'Live version' : 'Published'}{v.author ? ` by ${v.author}` : ''}</p>
                    </button>
                  ))
                )}
              </div>
              <div className="flex-1 min-w-0 overflow-y-auto no-scrollbar relative p-6">
                {preview ? (
                  <>
                    <div className="flex items-center justify-between mb-4">
                      <p className="text-xs text-zinc-500">Preview</p>
                      <button type="button" onClick={() => void restore(preview)} className="px-4 py-1.5 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200">
                        Restore this version
                      </button>
                    </div>
                    <h1 className="text-2xl font-semibold text-white">{preview.title}</h1>
                    {preview.description && <p className="mt-1 text-zinc-400">{preview.description}</p>}
                    <div className="help-prose mt-6" dangerouslySetInnerHTML={{ __html: preview.body_html }} />
                  </>
                ) : (
                  <p className="text-sm text-zinc-500">Pick a version to preview it. Restoring puts it in the editor; it goes live when you publish.</p>
                )}
              <OverlayScrollbar topInset={0} />
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      <ConfirmDialog
        open={confirm === 'delete'}
        title="Delete this article?"
        message="It disappears from the help site and the chatbot stops using it. This can't be undone."
        onConfirm={() => void remove()}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'unpublish'}
        title="Unpublish this article?"
        message="It's removed from the help site and the chatbot. You can publish it again any time."
        confirmLabel="Unpublish"
        onConfirm={() => { setConfirm(null); void action('unpublish'); }}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'discard'}
        title="Discard your changes?"
        message="The editor goes back to the live version of this article."
        confirmLabel="Discard"
        onConfirm={() => { setConfirm(null); void action('discard'); }}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
