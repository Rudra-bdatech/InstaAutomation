import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { Placeholder } from '@tiptap/extensions';
import { TableKit } from '@tiptap/extension-table';
import {
  ArrowLeft,
  Bell,
  Eye,
  EyeOff,
  Gift,
  ImagePlus,
  Loader2,
  Megaphone,
  MoreHorizontal,
  Newspaper,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Sparkles,
  Star,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { api, jsonBody } from '../api';
import { imageTooBig, smallPhoto } from '../smallPhoto';
import { ConfirmDialog } from './ConfirmDialog';
import { EmptyState } from './EmptyState';
import { ListBlocks } from './ListBlocks';
import { Toolbar, UrlPrompt } from './HelpArticleEditor';
import { Callout, VideoEmbed, insertBlock, toEmbedUrl } from './helpEditorExtensions';
import OverlayScrollbar from './OverlayScrollbar';
import { MobileBottomSheet, SheetGroup, SheetRow } from './MobileBottomSheet';
import { PageTour, TourButton, useTour, type TourStep } from './PageTour';
import { SettingsTabs, type SettingsSection } from './ProjectSettings';
import { InfoTip, Switch } from './SettingsUi';
import { BoneRows } from './Skeleton';

/* Updates: news posts (new features, offers, announcements) shown in the chatbot's own tab. */

type Layout = 'large' | 'compact' | 'text';
type IconId = 'megaphone' | 'sparkles' | 'bell' | 'gift' | 'star';

interface Look {
  enabled: boolean;
  name: string;
  icon: IconId;
  layout: Layout;
  reactions: boolean;
  emojis: string[];
  show_dates: boolean;
  show_dot: boolean;
  on_home: boolean;
}

interface Post {
  id: number;
  title: string;
  summary: string;
  shown_summary: string;
  /** Only when one update was asked for: the list leaves it out. */
  body_html?: string;
  image_url: string;
  tag: string;
  tag_color: string;
  button_label: string;
  button_url: string;
  pinned: boolean;
  status: 'live' | 'scheduled' | 'draft';
  published: boolean;
  published_at_ms: number | null;
  views: number;
  clicks: number;
  reactions: Record<string, number>;
}

/** The list page. `empty`: there is no row to point at yet, so that step stands on its own. */
const pageTour = (empty: boolean): TourStep[] => [
  {
    title: 'What Updates are for',
    body: 'Share your news inside the chatbot: a new product, an offer, a new feature, holiday hours. Visitors open the Updates tab, read, react with an emoji and can ask you about it. A banner shouts one short line on the website; an update tells the whole story.',
  },
  {
    target: 'u-on',
    title: 'Switch it on',
    body: 'The main switch. While it is off, visitors see nothing, so you can prepare in peace. The tab appears once this is on and at least one update is live.',
  },
  {
    target: 'u-new',
    title: 'Write an update',
    body: 'Opens the writing screen: picture, title, text, label, button and date, with a live preview. It has its own short tour.',
  },
  {
    target: 'u-list',
    title: 'All your updates',
    body: 'Click one to edit it. Draft: only your team sees it. Scheduled: it goes out by itself at the date you picked. Live: visitors can read it. Drafts and scheduled ones are listed first, then live ones in the order visitors see them.',
  },
  {
    target: empty ? undefined : 'u-numbers',
    title: 'How each one is doing',
    body: 'Under every live update you see how many times it was opened, how many emoji reactions it got, and how often its button was clicked. Looking at it in the preview here is not counted.',
  },
  {
    target: empty ? undefined : 'u-actions',
    title: 'Pin, hide or delete',
    body: 'The pin keeps an update at the top of the list. The eye publishes a draft right away, or hides a live one again. The bin deletes it for good, after asking you. On a phone these are under the ••• button.',
  },
  {
    target: 'u-name',
    title: 'Name the tab',
    body: 'Call it what fits you: “News”, “Offers”, “What is new”. Up to 14 letters. Changes in this card save by themselves and visitors see them the next time they load your website.',
  },
  { target: 'u-icon', title: 'Choose its icon', body: 'The small picture above the tab name in the chatbot.' },
  {
    target: 'u-style',
    title: 'Pick a style',
    body: 'Big pictures look best for products and offers. Small pictures fit more updates on the screen. Text only is the calmest, for short notes.',
  },
  {
    target: 'u-emojis',
    title: 'Emoji reactions',
    body: 'Choose up to 6 emojis visitors can tap under an update. One visitor counts once per emoji and can take it back. Switch this off to hide them all.',
  },
  { target: 'u-dates', title: 'Dates', body: 'Shows the day next to each update. Switch it off if you post rarely and do not want the news to look old.' },
  {
    target: 'u-dot',
    title: 'The red dot',
    body: 'A small dot on the tab when there is something new. It goes away once the visitor opens the tab, and after 30 days anyway. Nothing ever pops up.',
  },
  {
    target: 'u-home',
    title: 'Newest one on Home',
    body: 'Also shows your latest update as a small card on the first screen of the chatbot, so more people notice it.',
  },
  {
    target: 'u-preview',
    title: 'See it before visitors do',
    body: 'This is how your newest update looks in the chatbot. It changes as you change the options.',
  },
];

/** The writing screen. */
const EDITOR_TOUR: TourStep[] = [
  { title: 'Writing an update', body: 'Only the title is needed. Everything else is optional, so a two-line note is just as fine as a long story.' },
  {
    target: 'ue-picture',
    title: 'Main picture',
    body: 'Shown in the list and at the top of the update. Wide pictures look best (1280 × 720), and it has to be under 5 MB.',
  },
  { target: 'ue-title', title: 'Title', body: 'The first thing visitors read. Short and clear works best: “Free delivery until Sunday”.' },
  {
    target: 'ue-text',
    title: 'Your text',
    body: 'Write the story here. The bar on top has headings, bold, lists, links and coloured note boxes, and adds pictures, tables and YouTube, Vimeo or Loom videos.',
  },
  {
    target: 'ue-short',
    title: 'Short text in the list',
    body: 'The two lines under the title in the list. Leave it empty and the first lines of your text are used.',
  },
  { target: 'ue-label', title: 'Label', body: 'A small coloured tag such as New, Offer or Event. You can also type your own and pick its colour.' },
  {
    target: 'ue-button',
    title: 'Button',
    body: 'Sends visitors to a page, for example your shop or a booking form. Type the words on the button and the link. Without a link there is no button.',
  },
  {
    target: 'ue-date',
    title: 'Date and scheduling',
    body: 'Leave it empty to use today. Pick a later day and time, and the update goes out by itself then. An earlier date only changes the day visitors see.',
  },
  { target: 'ue-preview', title: 'Live preview', body: 'Shows the update as it will look in the chatbot list while you type.' },
  {
    target: 'ue-save',
    title: 'Save or publish',
    body: 'Save draft keeps it private to your team. Publish shows it to visitors right away, or at the date you picked. You can come back and change it, or put it back to draft, at any time.',
  },
];

const ICONS: { id: IconId; label: string; Icon: LucideIcon }[] = [
  { id: 'megaphone', label: 'Megaphone', Icon: Megaphone },
  { id: 'sparkles', label: 'Sparkles', Icon: Sparkles },
  { id: 'bell', label: 'Bell', Icon: Bell },
  { id: 'gift', label: 'Gift', Icon: Gift },
  { id: 'star', label: 'Star', Icon: Star },
];
const LAYOUTS: { id: Layout; label: string }[] = [
  { id: 'large', label: 'Big pictures' },
  { id: 'compact', label: 'Small pictures' },
  { id: 'text', label: 'Text only' },
];
const TAGS: { name: string; color: string }[] = [
  { name: 'New', color: '#2563eb' },
  { name: 'Offer', color: '#e11d48' },
  { name: 'Improved', color: '#7c3aed' },
  { name: 'Fixed', color: '#059669' },
  { name: 'Event', color: '#d97706' },
];
const STATUS: Record<Post['status'], { label: string; cls: string }> = {
  live: { label: 'Live', cls: 'bg-emerald-500/15 text-emerald-300' },
  scheduled: { label: 'Scheduled', cls: 'bg-sky-500/15 text-sky-300' },
  draft: { label: 'Draft', cls: 'bg-zinc-500/15 text-zinc-400' },
};

const postId = (p: Post) => p.id;

const card = 'bg-white/[0.04] border border-white/[0.06] rounded-2xl p-4 sm:p-5';
const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';
const chip = (on: boolean) =>
  `inline-flex items-center gap-1.5 text-xs px-3 py-1.5 max-md:min-h-[36px] rounded-full border transition-colors ${
    on
      ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
      : 'bg-transparent border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
  }`;
const primaryBtn =
  'apple-press bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full disabled:opacity-50 whitespace-nowrap';

const fmtDay = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fmtTime = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A datetime-local value in the browser's own time zone. */
function toLocalInput(ms: number | null): string {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function errorText(res: Response): Promise<string> {
  const data = await res.json().catch(() => null);
  return typeof data?.detail === 'string' ? data.detail : 'Something went wrong. Try again.';
}

/** The words of the text, with a mark in front of the first heading, list or table. */
function plainText(e: Editor): string {
  let marked = false;
  const parts: string[] = [];
  e.state.doc.forEach((node) => {
    if (!marked && ['heading', 'bulletList', 'orderedList', 'table'].includes(node.type.name)) {
      marked = true;
      parts.push('\u0000');
    }
    parts.push(node.textBetween(0, node.content.size, ' ', ' '));
  });
  return parts.join(' ');
}

function ErrorLine({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <div role="alert" className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg flex justify-between gap-3">
      <span>{text}</span>
      <button type="button" onClick={onClose} aria-label="Dismiss">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

function Field({ label, hint, tour, children }: { label: string; hint?: string; tour?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5" data-tour={tour}>
      <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">{label}</div>
      {children}
      {hint && <p className="text-[11px] text-zinc-500 leading-relaxed">{hint}</p>}
    </div>
  );
}

function SwitchLine({
  title,
  hint,
  checked,
  onChange,
  tour,
}: {
  title: string;
  hint?: string;
  tour?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4" data-tour={tour}>
      <div className="min-w-0">
        <div className="text-[13px] text-zinc-200">{title}</div>
        {hint && <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">{hint}</p>}
      </div>
      <Switch checked={checked} onChange={onChange} label={title} />
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
   The post as visitors see it in the chatbot's list */

type Shown = Pick<Post, 'title' | 'image_url' | 'tag' | 'tag_color'> & {
  summary: string;
  at_ms: number;
  reactions?: Record<string, number>;
};

function Preview({ post, look }: { post: Shown; look: Look }) {
  const pic = post.image_url && look.layout !== 'text' ? post.image_url : '';
  const small = look.layout === 'compact';
  const tagColor = post.tag_color || '#2563eb';
  const Icon = (ICONS.find((i) => i.id === look.icon) ?? ICONS[0]).Icon;
  return (
    <div className="mx-auto w-full max-w-[340px] rounded-[26px] overflow-hidden bg-white text-[#111827] border border-black/10 shadow-[0_12px_40px_rgba(0,0,0,.25)]">
      <div className="px-5 pt-4 pb-2 text-[22px] font-bold tracking-tight truncate">{look.name || 'Updates'}</div>
      <div className="px-4 pb-4">
        <div className={look.layout === 'text' ? 'border-b border-black/10' : 'rounded-[18px] overflow-hidden bg-[#f2f2f7]'}>
          <div className={pic && small ? 'flex flex-row-reverse items-start pt-3.5 pr-3.5' : ''}>
            {pic && (
              <img
                src={pic}
                alt=""
                className={small ? 'w-[72px] h-[72px] rounded-xl object-cover shrink-0' : 'block w-full aspect-video object-cover'}
              />
            )}
            <div
              className={`min-w-0 flex-1 ${look.layout === 'text' ? 'pt-1 px-0.5' : pic && small ? 'px-4' : 'px-4 pt-3.5'}`}
            >
              {(post.tag || look.show_dates) && (
                <div className="flex items-center gap-2 mb-1.5 text-[12px] text-[#6b7280]">
                  {post.tag && (
                    <span
                      className="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                      style={{ color: tagColor, background: `color-mix(in srgb, ${tagColor} 16%, transparent)` }}
                    >
                      {post.tag}
                    </span>
                  )}
                  {look.show_dates && <span>{fmtDay(post.at_ms)}</span>}
                </div>
              )}
              <div className="text-[15.5px] font-semibold leading-snug break-words">{post.title || 'Your title'}</div>
              <div className="mt-1 text-[13px] leading-normal text-[#6b7280] line-clamp-2 break-words">
                {post.summary || 'The first lines of your text show here.'}
              </div>
            </div>
          </div>
          {look.reactions && look.emojis.length > 0 ? (
            <div className={`flex flex-wrap gap-1.5 pt-2.5 pb-3.5 ${look.layout === 'text' ? '' : 'px-3.5'}`}>
              {look.emojis.map((e) => (
                <span key={e} className="inline-flex items-center gap-1 h-[28px] px-2 rounded-full bg-black/5 text-[14px]">
                  {e}
                  {post.reactions?.[e] ? <b className="text-[11.5px] font-semibold text-[#4b5563]">{post.reactions[e]}</b> : null}
                </span>
              ))}
            </div>
          ) : (
            <div className="h-3.5" />
          )}
        </div>
      </div>
      <div className="flex border-t border-black/10 py-2 text-[11px] font-medium text-[#6b7280]">
        <span className="flex-1 text-center self-end">Home</span>
        <span className="flex-1 text-center self-end">Messages</span>
        <span className="flex-1 flex flex-col items-center gap-0.5 text-[#007aff]">
          <Icon className="w-[18px] h-[18px]" />
          <span className="max-w-[90px] truncate">{look.name || 'Updates'}</span>
        </span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
   Look and behaviour of the tab */

function LookCard({ look, emojis, onChange }: { look: Look; emojis: string[]; onChange: (patch: Partial<Look>) => void }) {
  const [name, setName] = useState(look.name);
  useEffect(() => setName(look.name), [look.name]);
  const flip = (e: string) => {
    const on = look.emojis.includes(e);
    if (!on && look.emojis.length >= 6) return;
    onChange({ emojis: emojis.filter((x) => (x === e ? !on : look.emojis.includes(x))) });
  };
  return (
    <div className={`${card} space-y-5`}>
      <div className="text-sm font-semibold text-white">Look and options</div>
      <Field label="Tab name" tour="u-name">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() !== look.name && onChange({ name: name.trim() })}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          maxLength={14}
          placeholder="Updates"
          aria-label="Tab name"
          className={inputCls}
        />
      </Field>
      <Field label="Icon" tour="u-icon">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Tab icon">
          {ICONS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={look.icon === id}
              aria-label={label}
              title={label}
              onClick={() => onChange({ icon: id })}
              className={`w-10 h-10 rounded-xl border inline-flex items-center justify-center transition-colors ${
                look.icon === id
                  ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
                  : 'border-white/[0.08] text-zinc-400 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <Icon className="w-[18px] h-[18px]" />
            </button>
          ))}
        </div>
      </Field>
      <Field label="Style" tour="u-style">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Style">
          {LAYOUTS.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={look.layout === l.id} onClick={() => onChange({ layout: l.id })} className={chip(look.layout === l.id)}>
              {l.label}
            </button>
          ))}
        </div>
      </Field>
      <div className="space-y-4 pt-4 border-t border-white/[0.06]">
        <div className="space-y-4" data-tour="u-emojis">
        <SwitchLine title="Emoji reactions" checked={look.reactions} onChange={(v) => onChange({ reactions: v })} />
        {look.reactions && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Emojis offered (up to 6)">
            {emojis.map((e) => {
              const on = look.emojis.includes(e);
              return (
                <button
                  key={e}
                  type="button"
                  aria-pressed={on}
                  disabled={!on && look.emojis.length >= 6}
                  onClick={() => flip(e)}
                  className={`w-9 h-9 rounded-full border text-[17px] transition-[background-color,border-color,opacity] disabled:opacity-25 ${
                    on ? 'bg-sky-500/15 border-sky-400/40' : 'border-white/[0.08] opacity-60 hover:opacity-100'
                  }`}
                >
                  {e}
                </button>
              );
            })}
          </div>
        )}
        </div>
        <SwitchLine tour="u-dates" title="Show dates" checked={look.show_dates} onChange={(v) => onChange({ show_dates: v })} />
        <SwitchLine
          tour="u-dot"
          title="Dot for something new"
          hint="A small red dot on the tab until the visitor opens it. Nothing pops up."
          checked={look.show_dot}
          onChange={(v) => onChange({ show_dot: v })}
        />
        <SwitchLine
          tour="u-home"
          title="Newest one on Home"
          hint="A small card on the chatbot's first screen."
          checked={look.on_home}
          onChange={(v) => onChange({ on_home: v })}
        />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
   Editor */

function UpdateEditor({ initial, look, onClose, onSaved }: { initial: Post | null; look: Look; onClose: () => void; onSaved: () => void }) {
  const [id, setId] = useState<number | null>(initial?.id ?? null);
  const [published, setPublished] = useState(initial?.published ?? false);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [summary, setSummary] = useState(initial?.summary ?? '');
  const [image, setImage] = useState(initial?.image_url ?? '');
  const [tag, setTag] = useState(initial?.tag ?? '');
  const [tagColor, setTagColor] = useState(initial?.tag_color || '#2563eb');
  const [buttonLabel, setButtonLabel] = useState(initial?.button_label ?? '');
  const [buttonUrl, setButtonUrl] = useState(initial?.button_url ?? '');
  const [date, setDate] = useState(toLocalInput(initial?.published_at_ms ?? null));
  const [text, setText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<'draft' | 'publish' | null>(null);
  const [uploading, setUploading] = useState<'cover' | 'text' | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<'link' | 'video' | null>(null);
  const [leaving, setLeaving] = useState(false);
  const tour = useTour('update-editor', true);
  const coverRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: { openOnClick: false, autolink: true, HTMLAttributes: { target: '_blank' } },
      }),
      Image.configure({ HTMLAttributes: { loading: 'lazy' } }),
      Placeholder.configure({ placeholder: 'Tell the story: what is new, and why visitors will like it…' }),
      TableKit.configure({ table: { resizable: false } }),
      Callout,
      VideoEmbed,
    ],
    content: initial?.body_html ?? '',
    editorProps: { attributes: { class: 'help-prose focus:outline-none min-h-[220px] pb-6', 'aria-label': 'Text' } },
    onCreate: ({ editor: e }) => setText(plainText(e)),
    onUpdate: ({ editor: e }) => {
      setText(plainText(e));
      setDirty(true);
    },
  });

  useEffect(() => {
    if (!dirty) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [dirty]);

  const upload = async (file: File, where: 'cover' | 'text') => {
    const tooBig = imageTooBig(file);
    setError(tooBig);
    if (tooBig) return;
    setUploading(where);
    const form = new FormData();
    form.append('file', file);
    const res = await api('/api/media/upload', { method: 'POST', body: form });
    setUploading(null);
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    const url = (await res.json().catch(() => null))?.url;
    if (!url) return;
    if (where === 'cover') edit(setImage)(String(url));
    else if (editor) insertBlock(editor, { type: 'image', attrs: { src: String(url), alt: '' } });
  };

  const at = date ? new Date(date).getTime() : null;
  const later = at !== null && at > Date.now();

  const save = async (publish: boolean) => {
    if (!title.trim()) {
      setError('Give the update a title first.');
      return;
    }
    setBusy(publish ? 'publish' : 'draft');
    setError(null);
    const body = {
      title,
      summary,
      body_html: editor?.getHTML() ?? '',
      image_url: image.trim(),
      tag,
      tag_color: tag.trim() ? tagColor : '',
      button_label: buttonLabel,
      button_url: buttonUrl,
      published: publish,
      published_at_ms: at,
    };
    const res = await api(id === null ? '/api/updates' : `/api/updates/${id}`, {
      method: id === null ? 'POST' : 'PATCH',
      ...jsonBody(body),
    });
    setBusy(null);
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    const saved: Post = await res.json();
    setId(saved.id);
    setPublished(saved.published);
    setDate(toLocalInput(saved.published_at_ms));
    setButtonUrl(saved.button_url);
    setDirty(false);
    setNotice(saved.status === 'live' ? 'Published' : saved.status === 'scheduled' ? 'Scheduled' : 'Draft saved');
    setTimeout(() => setNotice(''), 2500);
    onSaved();
  };

  const typed = text.replace(/\s+/g, ' ').trim();
  // Like the server: the opening words, up to the first heading or list.
  const opening = (text.split('\u0000')[0].replace(/\s+/g, ' ').trim() || typed.replace(/\u0000/g, ' ').trim()).slice(0, 160);
  const shown: Shown = {
    title: title.trim(),
    summary: summary.trim() || opening,
    image_url: image.trim().startsWith('https://') ? image.trim() : '',
    tag: tag.trim(),
    tag_color: tagColor,
    at_ms: at ?? Date.now(),
    reactions: initial?.reactions,
  };

  return (
    <div className="space-y-4">
      <PageTour steps={EDITOR_TOUR} open={tour.open} onClose={tour.close} />
      <div className="max-md:sticky max-md:-top-4 max-md:z-20 max-md:-mx-1 max-md:px-1 max-md:py-2 bg-[#141416] md:bg-transparent flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <button
          type="button"
          onClick={() => (dirty ? setLeaving(true) : onClose())}
          className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-white min-h-[36px]"
        >
          <ArrowLeft className="w-4 h-4" /> All updates
        </button>
        <div className="flex items-center gap-2" data-tour="ue-save">
          <TourButton compact onClick={tour.start} />
          {notice && <span className="text-xs text-emerald-400" role="status">{notice}</span>}
          <button
            type="button"
            onClick={() => void save(false)}
            disabled={busy !== null}
            className="apple-press text-sm px-4 py-2 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 disabled:opacity-50 whitespace-nowrap"
          >
            {busy === 'draft' ? 'Saving…' : published ? 'Back to draft' : 'Save draft'}
          </button>
          <button type="button" onClick={() => void save(true)} disabled={busy !== null || (published && !dirty)} className={primaryBtn}>
            {busy === 'publish' ? 'Saving…' : later ? (published ? 'Save' : 'Schedule') : published ? 'Save' : 'Publish'}
          </button>
        </div>
      </div>
      {error && <ErrorLine text={error} onClose={() => setError(null)} />}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_420px] gap-4 items-start">
        <div className="space-y-4 min-w-0">
          <div className={`${card} space-y-4`}>
            <div data-tour="ue-picture">
              {image.trim() ? (
                <div className="relative group">
                  <img src={image.trim()} alt="" className="block w-full max-h-[300px] object-cover rounded-xl bg-black/20" />
                  <div className="absolute top-2.5 right-2.5 flex gap-1.5">
                    <button type="button" onClick={() => coverRef.current?.click()} style={{ background: 'rgba(0,0,0,.62)', color: '#fff' }} className="px-3 py-1.5 rounded-full text-xs font-medium">
                      {uploading === 'cover' ? 'Uploading…' : 'Change'}
                    </button>
                    <button type="button" onClick={() => edit(setImage)('')} style={{ background: 'rgba(0,0,0,.62)', color: '#fff' }} className="px-3 py-1.5 rounded-full text-xs font-medium">
                      Remove
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => coverRef.current?.click()}
                  disabled={uploading !== null}
                  className="w-full h-32 rounded-xl border border-dashed border-white/[0.14] hover:border-white/[0.28] hover:bg-white/[0.03] text-zinc-400 hover:text-zinc-200 transition-colors flex flex-col items-center justify-center gap-1.5"
                >
                  {uploading === 'cover' ? <Loader2 className="w-5 h-5 animate-spin" /> : <ImagePlus className="w-5 h-5" />}
                  <span className="text-[13px]">{uploading === 'cover' ? 'Uploading…' : 'Add a picture'}</span>
                  <span className="text-[11px] text-zinc-500">Optional. Wide pictures look best (1280 × 720), under 5 MB.</span>
                </button>
              )}
              <input
                ref={coverRef}
                type="file"
                accept="image/*"
                className="hidden"
                aria-label="Upload the picture"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void upload(f, 'cover');
                }}
              />
            </div>
            <Field label="Title" tour="ue-title">
              <input
                value={title}
                onChange={(e) => edit(setTitle)(e.target.value)}
                maxLength={120}
                placeholder="Our winter collection is here"
                aria-label="Title"
                className={`${inputCls} md:!text-base font-medium`}
              />
            </Field>
            <Field label="Text" tour="ue-text">
              <div className="rounded-xl bg-black/20 border border-white/[0.08] overflow-hidden focus-within:border-white/[0.2] transition-colors">
                {editor && (
                  <div className="border-b border-white/[0.06]">
                    <Toolbar
                      editor={editor}
                      uploading={uploading === 'text'}
                      onImage={() => fileRef.current?.click()}
                      onVideo={() => setPrompt('video')}
                      onLink={() => setPrompt('link')}
                    />
                  </div>
                )}
                <div className="px-4 py-3">
                  <EditorContent editor={editor} />
                </div>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="hidden"
                aria-label="Upload a picture into the text"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void upload(f, 'text');
                }}
              />
            </Field>
            <Field label="Short text in the list" tour="ue-short" hint="Leave empty to use the first lines of your text.">
              <input value={summary} onChange={(e) => edit(setSummary)(e.target.value)} maxLength={200} placeholder={opening.slice(0, 90) || 'Two short lines under the title'} aria-label="Short text in the list" className={inputCls} />
            </Field>
          </div>

          <div className={`${card} space-y-4`}>
            <Field label="Label" tour="ue-label">
              <div className="flex flex-wrap gap-2">
                <button type="button" aria-pressed={!tag} onClick={() => edit(setTag)('')} className={chip(!tag)}>
                  None
                </button>
                {TAGS.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    aria-pressed={tag === t.name}
                    onClick={() => {
                      edit(setTag)(t.name);
                      setTagColor(t.color);
                    }}
                    className={chip(tag === t.name)}
                  >
                    <span className="w-2 h-2 rounded-full" style={{ background: t.color }} />
                    {t.name}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 pt-1">
                <input value={tag} onChange={(e) => edit(setTag)(e.target.value)} maxLength={24} placeholder="Or type your own" aria-label="Your own label" className={`${inputCls} max-w-[240px]`} />
                <input type="color" value={tagColor} onChange={(e) => edit(setTagColor)(e.target.value)} aria-label="Label colour" className="h-10 md:h-9 w-12 bg-black/20 border border-white/[0.08] rounded-xl p-1 cursor-pointer" />
              </div>
            </Field>
            <Field label="Button" tour="ue-button" hint="Shown at the end of the update. Leave the link empty for no button.">
              <div className="grid grid-cols-1 sm:grid-cols-[180px_minmax(0,1fr)] gap-2">
                <input value={buttonLabel} onChange={(e) => edit(setButtonLabel)(e.target.value)} maxLength={30} placeholder="Learn more" aria-label="Button text" className={inputCls} />
                <input value={buttonUrl} onChange={(e) => edit(setButtonUrl)(e.target.value)} maxLength={500} placeholder="yourwebsite.com/winter" inputMode="url" aria-label="Button link" className={inputCls} />
              </div>
            </Field>
            <Field label="Date" tour="ue-date" hint={later ? 'It goes out by itself at this time.' : 'The date visitors see. Leave empty for today, or pick a later time to schedule it.'}>
              <div className="flex items-center gap-2">
                <input type="datetime-local" value={date} onChange={(e) => edit(setDate)(e.target.value)} aria-label="Date" className={`${inputCls} max-w-[260px] [color-scheme:dark]`} />
                {date && (
                  <button type="button" onClick={() => edit(setDate)('')} className="px-3 py-2 rounded-full text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06]">
                    Clear
                  </button>
                )}
              </div>
            </Field>
          </div>
        </div>
        <div className="lg:sticky lg:top-4 space-y-2.5 min-w-0" data-tour="ue-preview">
          <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 px-1">Preview</div>
          <Preview post={shown} look={look} />
        </div>
      </div>

      {prompt === 'link' && editor && (
        <UrlPrompt
          title="Link"
          placeholder="Paste a web address"
          initial={String(editor.getAttributes('link').href || '')}
          onClose={() => setPrompt(null)}
          onRemove={editor.isActive('link') ? () => editor.chain().focus().extendMarkRange('link').unsetLink().run() : undefined}
          onSubmit={(v) => {
            if (!v) return 'Enter a web address.';
            const href = /^(https?:|mailto:|tel:)/i.test(v) ? v : `https://${v}`;
            const chain = editor.chain().focus().extendMarkRange('link');
            if (editor.state.selection.empty && !editor.isActive('link')) {
              chain.insertContent({ type: 'text', text: v, marks: [{ type: 'link', attrs: { href } }] }).run();
            } else chain.setLink({ href }).run();
            return null;
          }}
        />
      )}
      {prompt === 'video' && editor && (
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
      <ConfirmDialog
        open={leaving}
        title="Leave without saving?"
        message="Your last changes to this update will be lost."
        confirmLabel="Leave"
        onConfirm={onClose}
        onCancel={() => setLeaving(false)}
      />
    </div>
  );
}

type RowAction = 'edit' | 'menu' | 'pin' | 'publish' | 'delete';

/** One line of the list. It redraws only when its own update changes. */
const PostRow = memo(function PostRow({ p, act }: { p: Post; act: (what: RowAction, p: Post) => void }) {
  const total = Object.values(p.reactions).reduce((a, b) => a + b, 0);
  return (
    <div role="listitem" className="border-t border-white/[0.06] group flex items-center gap-3 pr-3 hover:bg-white/[0.03] transition-colors">
      <button type="button" onClick={() => act('edit', p)} aria-label={`Edit ${p.title}`} className="flex-1 min-w-0 flex items-center gap-3.5 text-left pl-4 py-3">
        {p.image_url ? (
          <img src={smallPhoto(p.image_url)} alt="" loading="lazy" className="w-[72px] h-[46px] rounded-lg object-cover bg-black/20 shrink-0" />
        ) : (
          <span className="w-[72px] h-[46px] rounded-lg bg-white/[0.05] text-zinc-500 inline-flex items-center justify-center shrink-0">
            <Newspaper className="w-4 h-4" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="text-sm font-medium text-zinc-100 truncate">{p.title}</span>
            {p.pinned && <Pin className="w-3 h-3 shrink-0 text-amber-300" aria-label="Pinned" />}
            <span className={`max-md:hidden shrink-0 text-[10px] font-medium px-2 py-0.5 rounded-full ${STATUS[p.status].cls}`}>{STATUS[p.status].label}</span>
          </span>
          <span data-tour={p.status === 'live' ? 'u-numbers' : undefined} className="block text-[11.5px] text-zinc-500 mt-0.5 max-md:mt-1 truncate">
            <span className={`md:hidden mr-1.5 inline-block text-[10px] font-medium px-2 py-0.5 rounded-full ${STATUS[p.status].cls}`}>{STATUS[p.status].label}</span>
            {[
              p.status === 'scheduled' && p.published_at_ms ? `Goes out ${fmtTime(p.published_at_ms)}` : p.status === 'live' && p.published_at_ms ? fmtDay(p.published_at_ms) : 'Not published yet',
              p.status === 'live' && `${p.views} ${p.views === 1 ? 'read' : 'reads'}`,
              total > 0 && `${total} ${total === 1 ? 'reaction' : 'reactions'}`,
              p.button_url && p.status === 'live' && `${p.clicks} ${p.clicks === 1 ? 'click' : 'clicks'}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
      </button>
      <button type="button" aria-label={`More for ${p.title}`} aria-haspopup="dialog" data-tour="u-actions" onClick={() => act('menu', p)} className="md:hidden apple-press w-9 h-9 rounded-full inline-flex items-center justify-center text-zinc-300 bg-white/[0.06] shrink-0">
        <MoreHorizontal className="w-4 h-4" />
      </button>
      <span data-tour="u-actions" className="max-md:hidden flex items-center gap-0.5 shrink-0">
        {(
          [
            [p.pinned ? 'Unpin' : 'Keep at the top', p.pinned ? PinOff : Pin, () => act('pin', p)],
            [p.published ? 'Hide (back to draft)' : 'Publish now', p.published ? EyeOff : Eye, () => act('publish', p)],
            ['Delete', Trash2, () => act('delete', p)],
          ] as [string, LucideIcon, () => void][]
        ).map(([label, Icon, run]) => (
          <button key={label} type="button" title={label} aria-label={`${label}: ${p.title}`} onClick={run} className={`p-2 rounded-full text-zinc-500 hover:bg-white/[0.07] ${label === 'Delete' ? 'hover:text-rose-300' : 'hover:text-white'}`}>
            <Icon className="w-3.5 h-3.5" />
          </button>
        ))}
      </span>
    </div>
  );
});

/* ---------------------------------------------------------------------------------------------
   Page */

export function UpdatesPage({
  projectId,
  onSectionChange,
  showBanners,
}: {
  projectId: number;
  onSectionChange: (s: SettingsSection) => void;
  showBanners: boolean;
}) {
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [look, setLook] = useState<Look | null>(null);
  const [emojis, setEmojis] = useState<string[]>([]);
  const [editing, setEditing] = useState<Post | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Post | null>(null);
  const [menuFor, setMenuFor] = useState<Post | null>(null);
  const saving = useRef(0);

  const load = useCallback(async () => {
    const res = await api('/api/updates');
    if (!res.ok) {
      setError(await errorText(res));
      setPosts((cur) => cur ?? []);
      return;
    }
    const data: { settings: Look; emojis: string[]; updates: Post[] } = await res.json();
    setLook(data.settings);
    setEmojis(data.emojis);
    setPosts(data.updates);
  }, []);

  useEffect(() => {
    setEditing(null);
    setPosts(null);
    void load();
  }, [load, projectId]);

  // Shown at once, put back if it could not be saved.
  const changeLook = async (patch: Partial<Look>) => {
    if (!look) return;
    setError(null);
    setLook((cur) => (cur ? { ...cur, ...patch } : cur));
    const turn = ++saving.current;
    const res = await api('/api/updates/settings', { method: 'PUT', ...jsonBody(patch) });
    if (!res.ok) {
      setError(await errorText(res));
      await load();
      return;
    }
    // An answer to an older change must not undo a newer one on screen.
    const saved: Look = await res.json();
    if (turn === saving.current) setLook(saved);
  };

  const change = async (p: Post, patch: Partial<Pick<Post, 'pinned' | 'published'>>) => {
    setError(null);
    // "Publish now" means now, also when the draft carried a later date.
    const now = patch.published && (p.published_at_ms ?? 0) > Date.now() ? { published_at_ms: null } : {};
    const res = await api(`/api/updates/${p.id}`, { method: 'PATCH', ...jsonBody({ ...patch, ...now }) });
    if (!res.ok) setError(await errorText(res));
    await load();
  };

  const remove = async (p: Post) => {
    setDeleting(null);
    const res = await api(`/api/updates/${p.id}`, { method: 'DELETE' });
    if (!res.ok) setError(await errorText(res));
    await load();
  };

  const listRef = useRef<HTMLDivElement>(null);
  const place = useRef({ page: 0, list: 0 });
  const openPost = async (p: Post) => {
    setError(null);
    place.current = { page: document.querySelector('main[data-zoom-scroll]')?.scrollTop ?? 0, list: listRef.current?.scrollTop ?? 0 };
    const res = await api(`/api/updates/${p.id}`);
    if (res.ok) setEditing(await res.json());
    else setError(await errorText(res));
  };

  const latest = useRef<(what: RowAction, p: Post) => void>(() => undefined);
  const act = useCallback((what: RowAction, p: Post) => latest.current(what, p), []);
  latest.current = (what, p) => {
    if (what === 'edit') void openPost(p);
    else if (what === 'menu') setMenuFor(p);
    else if (what === 'pin') void change(p, { pinned: !p.pinned });
    else if (what === 'publish') void change(p, { published: !p.published });
    else setDeleting(p);
  };

  // Back from an update: the list is where you left it.
  useLayoutEffect(() => {
    if (editing) {
      const main = document.querySelector('main[data-zoom-scroll]');
      if (main) main.scrollTop = 0;
      return;
    }
    const { page, list } = place.current;
    place.current = { page: 0, list: 0 };
    if (listRef.current && list) listRef.current.scrollTop = list;
    const main = document.querySelector('main[data-zoom-scroll]');
    if (main && page) main.scrollTop = page;
  }, [editing]);

  const tour = useTour('updates', posts !== null && !editing);

  if (editing && look) {
    return (
      <div className="w-full">
        <UpdateEditor
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          look={look}
          onClose={() => setEditing(null)}
          onSaved={() => void load()}
        />
      </div>
    );
  }

  const newest = posts?.find((p) => p.status === 'live') ?? posts?.[0];
  const anyLive = posts?.some((p) => p.status === 'live');
  const fromMenu = (run: () => void) => {
    setMenuFor(null);
    run();
  };

  return (
    <div className="w-full space-y-6 max-md:space-y-5">
      <PageTour steps={pageTour(!posts?.length)} open={tour.open} onClose={tour.close} />
      <SettingsTabs section="updates" onChange={onSectionChange} showBanners={showBanners} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="page-title flex items-center gap-1.5 whitespace-nowrap text-white">
          Updates
          <TourButton compact={tour.seen} onClick={tour.start} />
          <InfoTip text="Your news inside the chatbot: new products, offers, holiday hours. Visitors read it in its own tab and can react or ask about it." />
        </h2>
        <button
          type="button"
          data-tour="u-new"
          aria-label="New update"
          onClick={() => setEditing('new')}
          disabled={!look}
          className="apple-press inline-flex items-center gap-1.5 rounded-full bg-white text-zinc-950 font-semibold px-3 md:px-4 py-2 text-xs hover:bg-zinc-200 disabled:opacity-50"
        >
          <Plus className="w-3.5 h-3.5" /> <span>New<span className="max-md:hidden"> update</span></span>
        </button>
      </div>
      {error && <ErrorLine text={error} onClose={() => setError(null)} />}

      {posts === null || !look ? (
        <BoneRows count={3} lead="square" label="Loading updates" />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_420px] gap-4 items-start">
          {/* The list scrolls inside its card and ends where the options end. */}
          <div className="min-w-0 lg:relative lg:self-stretch">
          <div className="space-y-4 lg:space-y-0 lg:gap-4 lg:absolute lg:inset-0 lg:flex lg:flex-col">
            <div className={`${card} shrink-0`} data-tour="u-on">
              <SwitchLine
                title="Show in the chatbot"
                hint={
                  !look.enabled
                    ? 'Off: visitors do not see any of this yet.'
                    : anyLive
                      ? `On: visitors see the ${look.name} tab.`
                      : 'On, but nothing is published yet. The tab appears with your first live update.'
                }
                checked={look.enabled}
                onChange={(v) => void changeLook({ enabled: v })}
              />
            </div>
            {posts.length === 0 ? (
              <div className={`${card} text-center pb-7`} data-tour="u-list">
                <EmptyState small icon={Newspaper} title="No updates yet" text="Share something new: a product, an offer, or a change your customers should know about." />
                <button type="button" onClick={() => setEditing('new')} className="inline-flex items-center gap-1.5 text-sm text-zinc-200 px-4 py-2 rounded-full border border-white/[0.1] hover:bg-white/[0.06]">
                  <Plus className="w-4 h-4" /> Write the first one
                </button>
              </div>
            ) : (
              <div data-tour="u-list" className="flex flex-col min-h-0 bg-white/[0.04] border border-white/[0.06] rounded-2xl overflow-hidden">
              <div ref={listRef} data-zoom-scroll className="relative min-h-0 max-lg:max-h-[60vh] overflow-y-auto no-scrollbar">
              <OverlayScrollbar topInset={0} />
              <div role="list" className="lined [--row:70.8px]">
                <ListBlocks
                  name="updates"
                  items={posts}
                  idOf={postId}
                  list={String(projectId)}
                  row={(p) => <PostRow key={p.id} p={p} act={act} />}
                />
              </div>
              </div>
              </div>
            )}
          </div>
          </div>
          <div className="space-y-4 min-w-0">
            <LookCard look={look} emojis={emojis} onChange={(patch) => void changeLook(patch)} />
            <div data-tour="u-preview">
            <Preview
              look={look}
              post={
                newest
                  ? { ...newest, summary: newest.shown_summary, at_ms: newest.published_at_ms ?? Date.now() }
                  : { title: 'Our winter collection is here', summary: 'New colours, warmer fabrics, and free delivery until Sunday.', image_url: '', tag: 'New', tag_color: '#2563eb', at_ms: Date.now() }
              }
            />
            </div>
          </div>
        </div>
      )}

      <MobileBottomSheet open={menuFor !== null} onClose={() => setMenuFor(null)} title={menuFor?.title}>
        {menuFor && (
          <div className="px-2 pt-1 pb-2 space-y-3">
            <SheetGroup>
              <SheetRow icon={<Pencil className="w-[18px] h-[18px] text-zinc-400" />} label="Edit" onClick={() => fromMenu(() => void openPost(menuFor))} />
              <SheetRow icon={menuFor.pinned ? <PinOff className="w-[18px] h-[18px] text-zinc-400" /> : <Pin className="w-[18px] h-[18px] text-zinc-400" />} label={menuFor.pinned ? 'Unpin' : 'Keep at the top'} onClick={() => fromMenu(() => void change(menuFor, { pinned: !menuFor.pinned }))} />
              <SheetRow icon={menuFor.published ? <EyeOff className="w-[18px] h-[18px] text-zinc-400" /> : <Eye className="w-[18px] h-[18px] text-zinc-400" />} label={menuFor.published ? 'Hide (back to draft)' : 'Publish now'} onClick={() => fromMenu(() => void change(menuFor, { published: !menuFor.published }))} />
            </SheetGroup>
            <SheetGroup>
              <SheetRow icon={<Trash2 className="w-[18px] h-[18px] text-rose-400" />} label="Delete" onClick={() => fromMenu(() => setDeleting(menuFor))} />
            </SheetGroup>
          </div>
        )}
      </MobileBottomSheet>
      <ConfirmDialog
        open={deleting !== null}
        title="Delete this update?"
        message={deleting ? `“${deleting.title}” and its reactions will be gone for good.` : undefined}
        onConfirm={() => deleting && void remove(deleting)}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
