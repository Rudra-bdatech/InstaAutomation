import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Copy,
  Download,
  Loader2,
  Megaphone,
  Monitor,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { BoneRows } from './Skeleton';
import { api, downloadFile, jsonBody } from '../api';
import { MobileBottomSheet, SheetGroup, SheetRow } from './MobileBottomSheet';
import { InfoTip, Switch } from './SettingsUi';
import { PageTour, TourButton, useTour, type TourStep } from './PageTour';

const BANNERS_TOUR: TourStep[] = [
  {
    title: 'What website banners are for',
    body: 'A banner is a slim message bar at the top or bottom of your website, like “20% off until Sunday” or “Deliveries are delayed this week”. Every visitor sees it, not only people who open the chat. It is shown by the chat script you already installed, so there is nothing new to add to your website.',
  },
  {
    title: 'Why use one',
    body: 'Three common reasons: announce an offer or sale, share important news (holidays, delays, new products), or grow your email list. Each banner can have a button that opens a link, starts a chat with your team, or collects the visitor’s email.',
  },
  {
    target: 'new-banner',
    title: 'Make a banner',
    body: 'New banner opens the editor with a live preview. A new banner starts switched off, so you can design it safely before anyone sees it.',
  },
  {
    target: 'banner-list',
    title: 'Your banners',
    body: 'Each row shows the banner, its status (Live, Scheduled, Off…), views and how many people clicked. The switch turns it on or off on your real website straight away. Use the arrows to set the order: if two banners fit the same page, the higher one wins the top or bottom spot.',
  },
  {
    title: 'Before switching one on',
    body: 'Turning a banner on shows it to everyone visiting your website, so check the text and the preview first. Tip: set an End date so a sale banner hides itself when the sale finishes.',
  },
];

const EDITOR_TOUR: TourStep[] = [
  {
    target: 'b-message',
    title: '1. Message',
    body: 'What the banner says, and a name only your team sees (like “Diwali sale”). Keep it short: one line reads best, especially on phones.',
  },
  {
    target: 'b-look',
    title: '2. Look',
    body: 'Pick a ready-made style or your own colours, choose top or bottom of the page, and a full-width bar or a floating card.',
  },
  {
    target: 'b-button',
    title: '3. Button',
    body: 'What the visitor can do: open a link (like your sale page), open the chat to talk to your team, or leave their email. Emails collected here can be downloaded as a spreadsheet.',
  },
  {
    target: 'b-closing',
    title: '4. Closing',
    body: 'Let visitors close the banner with ×, and choose when it comes back after they close it.',
  },
  {
    target: 'b-audience',
    title: '5. Who sees it and where',
    body: 'Show it only on certain pages (like /pricing), hide it on others, and choose phones, computers, new or returning visitors. Leave everything empty to show it to everyone, everywhere.',
  },
  {
    target: 'b-schedule',
    title: '6. Schedule',
    body: 'Optional start and end dates. The banner appears and hides on its own, so you never forget to take a sale banner down.',
  },
  {
    target: 'b-preview',
    title: '7. Live preview',
    body: 'Exactly what visitors will see. Switch between computer and phone to check both.',
  },
  {
    target: 'b-save',
    title: '8. Save, then switch on',
    body: 'Save keeps your changes. The On/Off switch decides whether it shows on your real website: Off means saved but hidden. Only switch it On when it’s ready.',
  },
];
import { SettingsTabs, type SettingsSection } from './ProjectSettings';
import { SlidingPill } from './SlidingPill';
import OverlayScrollbar from './OverlayScrollbar';

/* Website banners: a message bar shown on the client's website by the chat script. */

type Placement = 'top' | 'bottom';
type Action = 'none' | 'link' | 'chat' | 'email';

interface Design {
  text: string;
  placement: Placement;
  style: 'bar' | 'floating';
  push_page: boolean;
  stay_on_screen: boolean;
  align: 'left' | 'center';
  text_size: 'small' | 'medium' | 'large';
  bold: boolean;
  bg_type: 'solid' | 'gradient';
  bg_color: string;
  bg_color_2: string;
  gradient_angle: number;
  text_color: string;
  action: Action;
  button_label: string;
  button_color: string;
  button_text_color: string;
  link_url: string;
  link_new_tab: boolean;
  email_placeholder: string;
  thanks_text: string;
  dismissible: boolean;
  reshow: 'never' | 'next_visit' | 'days';
  reshow_days: number;
  delay_seconds: number;
  pages_only: string[];
  pages_hide: string[];
  devices: 'all' | 'desktop' | 'mobile';
  audience: 'everyone' | 'new' | 'returning';
}

interface Banner {
  id: number;
  name: string;
  enabled: boolean;
  status: 'live' | 'scheduled' | 'ended' | 'off';
  design: Design;
  starts_at_ms: number | null;
  ends_at_ms: number | null;
  views: number;
  clicks: number;
  closes: number;
  signups: number;
}

interface Signup {
  email: string;
  page_url: string | null;
  created_at_ms: number;
}

const DEFAULT_DESIGN: Design = {
  text: '',
  placement: 'top',
  style: 'bar',
  push_page: true,
  stay_on_screen: false,
  align: 'center',
  text_size: 'medium',
  bold: false,
  bg_type: 'solid',
  bg_color: '#111827',
  bg_color_2: '#4f46e5',
  gradient_angle: 90,
  text_color: '#ffffff',
  action: 'none',
  button_label: 'Learn more',
  button_color: '#ffffff',
  button_text_color: '#111827',
  link_url: '',
  link_new_tab: false,
  email_placeholder: 'Your email',
  thanks_text: 'Thanks! We’ll be in touch.',
  dismissible: true,
  reshow: 'never',
  reshow_days: 7,
  delay_seconds: 0,
  pages_only: [],
  pages_hide: [],
  devices: 'all',
  audience: 'everyone',
};

const THEMES: { name: string; d: Partial<Design> }[] = [
  { name: 'Midnight', d: { bg_type: 'solid', bg_color: '#111827', text_color: '#ffffff', button_color: '#ffffff', button_text_color: '#111827' } },
  { name: 'Ocean', d: { bg_type: 'gradient', bg_color: '#2563eb', bg_color_2: '#7c3aed', gradient_angle: 90, text_color: '#ffffff', button_color: '#ffffff', button_text_color: '#1e3a8a' } },
  { name: 'Sunset', d: { bg_type: 'gradient', bg_color: '#f97316', bg_color_2: '#db2777', gradient_angle: 90, text_color: '#ffffff', button_color: '#ffffff', button_text_color: '#9a3412' } },
  { name: 'Mint', d: { bg_type: 'solid', bg_color: '#d1fae5', text_color: '#064e3b', button_color: '#059669', button_text_color: '#ffffff' } },
  { name: 'Paper', d: { bg_type: 'solid', bg_color: '#ffffff', text_color: '#111827', button_color: '#111827', button_text_color: '#ffffff' } },
  { name: 'Alert', d: { bg_type: 'solid', bg_color: '#fde68a', text_color: '#78350f', button_color: '#78350f', button_text_color: '#fffbeb' } },
];

const STATUS: Record<Banner['status'], { label: string; cls: string }> = {
  live: { label: 'Live', cls: 'bg-emerald-500/15 text-emerald-300' },
  scheduled: { label: 'Scheduled', cls: 'bg-sky-500/15 text-sky-300' },
  ended: { label: 'Ended', cls: 'bg-zinc-500/15 text-zinc-400' },
  off: { label: 'Off', cls: 'bg-zinc-500/15 text-zinc-400' },
};

const card = 'bg-white/[0.04] border border-white/[0.06] rounded-2xl p-4 sm:p-5';
const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';
const chip = (on: boolean) =>
  `inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border transition-colors ${
    on
      ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
      : 'bg-transparent border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
  }`;

function bgOf(d: Design): string {
  return d.bg_type === 'gradient' ? `linear-gradient(${d.gradient_angle}deg, ${d.bg_color}, ${d.bg_color_2})` : d.bg_color;
}

function fmtDate(ms: number | null): string {
  if (!ms) return '';
  return new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** A datetime-local value in the browser's own time zone. */
function toLocalInput(ms: number | null): string {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ---------------------------------------------------------------------------------------------
   The banner as visitors see it (drawn the same way as the website script draws it). */

function BannerPreview({ d, phone, place }: { d: Design; phone: boolean; place: Placement }) {
  const size = d.text_size === 'small' ? 13 : d.text_size === 'large' ? 16 : 14;
  const floating = d.style === 'floating';
  const [sent, setSent] = useState(false);
  useEffect(() => setSent(false), [d.action, d.thanks_text]);
  const button = (label: string) => (
    <span
      className="inline-flex items-center justify-center whitespace-nowrap rounded-full px-3.5 py-1.5 font-semibold"
      style={{ background: d.button_color, color: d.button_text_color, fontSize: size - 1, lineHeight: 1.3 }}
    >
      {label || 'Learn more'}
    </span>
  );
  const bar = (
    <div
      className={`relative flex flex-wrap items-center gap-x-3.5 gap-y-2 ${floating ? 'rounded-[14px] shadow-[0_10px_30px_rgba(0,0,0,.18)]' : ''}`}
      style={{
        background: bgOf(d),
        color: d.text_color,
        fontSize: phone ? Math.max(12, size - 1) : size,
        lineHeight: 1.45,
        fontWeight: d.bold ? 600 : 400,
        justifyContent: d.align === 'left' ? 'flex-start' : 'center',
        textAlign: d.align === 'left' ? 'left' : 'center',
        padding: floating ? '12px 18px' : '10px 16px',
        paddingRight: d.dismissible ? 44 : undefined,
        width: '100%',
        maxWidth: floating ? 760 : undefined,
        fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      }}
    >
      {sent && d.action === 'email' ? (
        <span>{d.thanks_text}</span>
      ) : (
        <>
          <span className="min-w-0 break-words">{d.text || 'Your message appears here'}</span>
          {(d.action === 'link' || d.action === 'chat') && button(d.button_label)}
          {d.action === 'email' && (
            <span className="flex flex-wrap items-center gap-1.5" onClick={() => setSent(true)} title="Click to preview the thank-you message">
              <span
                className="rounded-full px-3 py-1.5 text-[#6b7280] bg-white/95"
                style={{ fontSize: size - 1, minWidth: phone ? 120 : 180, textAlign: 'left' }}
              >
                {d.email_placeholder || 'Your email'}
              </span>
              {button(d.button_label)}
            </span>
          )}
        </>
      )}
      {d.dismissible && (
        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center opacity-75">
          <X className="w-3.5 h-3.5" />
        </span>
      )}
    </div>
  );
  return <div className={`w-full flex justify-center ${floating ? 'p-3' : ''}`}>{bar}</div>;
}

function PreviewFrame({ d }: { d: Design }) {
  const [phone, setPhone] = useState(false);
  const pushes = d.placement === 'top' && d.style === 'bar';
  const fakePage = (
    <div className="p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="h-3 w-20 rounded bg-zinc-300" />
        <div className="flex gap-2">
          <div className="h-2.5 w-10 rounded bg-zinc-200" />
          <div className="h-2.5 w-10 rounded bg-zinc-200" />
        </div>
      </div>
      <div className="h-24 rounded-xl bg-gradient-to-br from-zinc-100 to-zinc-200" />
      <div className="space-y-2">
        <div className="h-2.5 w-3/4 rounded bg-zinc-200" />
        <div className="h-2.5 w-2/3 rounded bg-zinc-200" />
        <div className="h-2.5 w-1/2 rounded bg-zinc-200" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="h-16 rounded-lg bg-zinc-100" />
        <div className="h-16 rounded-lg bg-zinc-100" />
      </div>
    </div>
  );
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Preview</span>
        <div className="relative inline-flex rounded-full bg-white/[0.04] border border-white/[0.08] p-0.5">
          <SlidingPill activeKey={phone} className="bg-white/[0.12]" />
          <button type="button" onClick={() => setPhone(false)} aria-label="Computer preview" data-active={!phone} className={`relative z-10 p-1.5 rounded-full transition-colors duration-200 ${!phone ? 'text-white' : 'text-zinc-400'}`}>
            <Monitor className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={() => setPhone(true)} aria-label="Phone preview" data-active={phone} className={`relative z-10 p-1.5 rounded-full transition-colors duration-200 ${phone ? 'text-white' : 'text-zinc-400'}`}>
            <Smartphone className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
      <div className={`mx-auto rounded-2xl border border-white/[0.1] bg-[#2a2b31] overflow-hidden ${phone ? 'max-w-[300px]' : ''}`}>
        <div className="flex items-center gap-1.5 px-3 py-2 bg-[#202126]">
          <span className="w-2.5 h-2.5 rounded-full bg-rose-400/70" />
          <span className="w-2.5 h-2.5 rounded-full bg-amber-400/70" />
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-400/70" />
          <span className="ml-2 flex-1 h-5 rounded-md bg-black/30 text-[10px] text-zinc-500 flex items-center px-2 truncate">yourwebsite.com</span>
        </div>
        <div className={`relative bg-white overflow-hidden ${phone ? 'h-[440px]' : 'h-[320px]'}`}>
          {d.placement === 'top' && (
            <div className={pushes ? 'relative' : 'absolute inset-x-0 top-0 z-10'}>
              <BannerPreview d={d} phone={phone} place="top" />
            </div>
          )}
          {fakePage}
          {d.placement === 'bottom' && (
            <div className="absolute inset-x-0 bottom-0 z-10">
              <BannerPreview d={d} phone={phone} place="bottom" />
            </div>
          )}
        </div>
      </div>
      <p className="text-[11px] text-zinc-500 leading-relaxed">
        {d.placement === 'top' && d.style === 'bar'
          ? d.stay_on_screen
            ? 'The page moves down and the bar stays at the top while visitors scroll.'
            : 'The page moves down, and the bar scrolls away with it.'
          : d.placement === 'bottom'
            ? 'Your chat button moves up so the banner doesn’t cover it.'
            : 'The card floats over the page.'}
      </p>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
   Editor */

interface Draft {
  id: number | null;
  name: string;
  enabled: boolean;
  design: Design;
  starts: string; // datetime-local
  ends: string;
}

function Section({
  title,
  info,
  tour,
  children,
}: {
  title: string;
  info?: string;
  tour?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`${card} space-y-4`} data-tour={tour}>
      <div className="flex items-center gap-1.5 text-sm font-semibold text-white">
        {title}
        {info && <InfoTip text={info} />}
      </div>
      {children}
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">{label}</div>
      {children}
      {hint && <p className="text-[11px] text-zinc-500 leading-relaxed">{hint}</p>}
    </div>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <label className="flex items-center gap-2 rounded-xl bg-black/20 border border-white/[0.08] px-2 py-1.5">
      <span className="relative w-7 h-7 rounded-lg border border-white/20 shrink-0 overflow-hidden" style={{ background: value }}>
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className="absolute inset-0 opacity-0 cursor-pointer" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[10px] text-zinc-500">{label}</span>
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) onChange(e.target.value);
          }}
          onBlur={() => setText(value)}
          className="w-full bg-transparent text-xs text-zinc-200 font-mono focus:outline-none"
          maxLength={7}
        />
      </span>
    </label>
  );
}

/** A switch with its label shown next to it. */
function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <div className="flex items-center gap-3">
      <Switch checked={checked} onChange={onChange} label={label} />
      <span className="text-sm text-zinc-300 cursor-pointer select-none" onClick={() => onChange(!checked)}>
        {label}
      </span>
    </div>
  );
}

function Chips<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(([v, label]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={chip(value === v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function BannerEditor({
  initial,
  onClose,
  onSaved,
}: {
  initial: Banner | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => ({
    id: initial?.id ?? null,
    name: initial?.name ?? '',
    enabled: initial?.enabled ?? false,
    design: { ...DEFAULT_DESIGN, ...(initial?.design ?? {}) },
    starts: toLocalInput(initial?.starts_at_ms ?? null),
    ends: toLocalInput(initial?.ends_at_ms ?? null),
  }));
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editorTour = useTour('banner-editor', true);
  const [pagesOnly, setPagesOnly] = useState((initial?.design.pages_only ?? []).join('\n'));
  const [pagesHide, setPagesHide] = useState((initial?.design.pages_hide ?? []).join('\n'));
  const d = draft.design;
  const set = (patch: Partial<Design>) => setDraft((cur) => ({ ...cur, design: { ...cur.design, ...patch } }));

  const lines = (text: string) =>
    text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

  const save = async () => {
    setSaving(true);
    setError(null);
    const body = {
      name: draft.name.trim() || d.text.slice(0, 40) || 'Banner',
      enabled: draft.enabled,
      design: { ...d, pages_only: lines(pagesOnly), pages_hide: lines(pagesHide) },
      starts_at_ms: draft.starts ? new Date(draft.starts).getTime() : null,
      ends_at_ms: draft.ends ? new Date(draft.ends).getTime() : null,
    };
    const res =
      draft.id === null
        ? await api('/api/banners', { method: 'POST', ...jsonBody(body) })
        : await api(`/api/banners/${draft.id}`, { method: 'PATCH', ...jsonBody(body) });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Couldn’t save the banner. Try again.');
      return;
    }
    setSavedMsg(true);
    setTimeout(() => setSavedMsg(false), 2500);
    onSaved();
  };

  return (
    <div className="space-y-4">
      <PageTour steps={EDITOR_TOUR} open={editorTour.open} onClose={editorTour.close} />
      <div className="max-md:sticky max-md:-top-4 max-md:z-20 max-md:-mx-1 max-md:px-1 max-md:py-2 bg-[#141416] md:bg-transparent flex flex-wrap items-center justify-between gap-3">
        <span className="flex items-center gap-2">
          <button type="button" onClick={onClose} className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-white">
            <ArrowLeft className="w-4 h-4" /> All banners
          </button>
          <TourButton compact={editorTour.seen} onClick={editorTour.start} />
        </span>
        <div className="flex items-center gap-3" data-tour="b-save">
          {savedMsg && <span className="text-xs text-emerald-400">Saved</span>}
          <Switch checked={draft.enabled} onChange={(v) => setDraft({ ...draft, enabled: v })} label={draft.enabled ? 'On' : 'Off'} />
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !d.text.trim()}
            className="apple-press bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
        {/* Phones: the full preview is at the bottom, so the banner itself stays in view up here. */}
        <div
          className="md:hidden basis-full rounded-xl border border-white/[0.08] px-4 py-2.5 text-[13px] flex items-center gap-3"
          style={{ background: bgOf(d), color: d.text_color, fontWeight: d.bold ? 600 : 400 }}
        >
          <span className={`flex-1 min-w-0 line-clamp-2 ${d.align === 'left' ? 'text-left' : 'text-center'}`}>
            {d.text.trim() || 'Your message shows here'}
          </span>
          {d.action !== 'none' && (
            <span
              className="shrink-0 px-3 py-1 rounded-full text-[11px] font-semibold"
              style={{ background: d.button_color, color: d.button_text_color }}
            >
              {d.button_label}
            </span>
          )}
        </div>
      </div>
      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg flex justify-between gap-3">
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,460px)] gap-4 items-start">
        <div className="space-y-4 min-w-0">
          <Section title="Message" tour="b-message">
            <Field label="Name (only your team sees it)">
              <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={60} placeholder="e.g. Diwali sale" className={inputCls} />
            </Field>
            <Field label={`Text (${d.text.length}/300)`} hint="Emojis work too 🎉">
              <textarea value={d.text} onChange={(e) => set({ text: e.target.value })} maxLength={300} rows={2} placeholder="e.g. 🎉 Diwali sale: 20% off everything until Sunday" className={`${inputCls} resize-y`} />
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Text size">
                <Chips value={d.text_size} options={[['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']]} onChange={(v) => set({ text_size: v })} />
              </Field>
              <Field label="Alignment">
                <Chips value={d.align} options={[['center', 'Centre'], ['left', 'Left']]} onChange={(v) => set({ align: v })} />
              </Field>
            </div>
            <Toggle checked={d.bold} onChange={(v) => set({ bold: v })} label="Bold text" />
          </Section>

          <Section title="Look" tour="b-look">
            <Field label="Ready-made styles">
              <div className="flex flex-wrap gap-2">
                {THEMES.map((t) => {
                  const preview = { ...d, ...t.d } as Design;
                  return (
                    <button key={t.name} type="button" onClick={() => set(t.d)} className="inline-flex items-center gap-2 text-xs px-2.5 py-1.5 rounded-full border border-white/[0.08] text-zinc-300 hover:bg-white/[0.05]">
                      <span className="w-4 h-4 rounded-full border border-white/20" style={{ background: bgOf(preview) }} />
                      {t.name}
                    </button>
                  );
                })}
              </div>
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Where">
                <Chips value={d.placement} options={[['top', 'Top of page'], ['bottom', 'Bottom of page']]} onChange={(v) => set({ placement: v })} />
              </Field>
              <Field label="Shape">
                <Chips value={d.style} options={[['bar', 'Full-width bar'], ['floating', 'Floating card']]} onChange={(v) => set({ style: v })} />
              </Field>
            </div>
            {d.placement === 'top' && d.style === 'bar' && (
              <div className="space-y-1">
                <Toggle checked={d.stay_on_screen} onChange={(v) => set({ stay_on_screen: v })} label="Keep it on screen while scrolling" />
                <p className="text-[11px] text-zinc-500 pl-1">
                  Off: the bar sits above your website and scrolls away with it. On: it stays at the top while visitors scroll (good for urgent notices). Either way your website moves down, and a menu that sticks to the top moves down with it, so nothing is covered.
                </p>
              </div>
            )}
            <Field label="Background">
              <Chips value={d.bg_type} options={[['solid', 'One colour'], ['gradient', 'Gradient']]} onChange={(v) => set({ bg_type: v })} />
            </Field>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <ColorField label={d.bg_type === 'gradient' ? 'From' : 'Background'} value={d.bg_color} onChange={(v) => set({ bg_color: v })} />
              {d.bg_type === 'gradient' && <ColorField label="To" value={d.bg_color_2} onChange={(v) => set({ bg_color_2: v })} />}
              <ColorField label="Text" value={d.text_color} onChange={(v) => set({ text_color: v })} />
            </div>
            {d.bg_type === 'gradient' && (
              <Field label={`Gradient direction (${d.gradient_angle}°)`}>
                <input type="range" min={0} max={360} step={5} value={d.gradient_angle} onChange={(e) => set({ gradient_angle: Number(e.target.value) })} className="w-full accent-sky-500" />
              </Field>
            )}
          </Section>

          <Section title="Button" tour="b-button" info="What the visitor can do from the banner. Open the chat starts a conversation in your chat window; Collect email saves the address to this banner's email list (download it as a spreadsheet).">
            <Chips value={d.action} options={[['none', 'No button'], ['link', 'Open a link'], ['chat', 'Open the chat'], ['email', 'Collect email']]} onChange={(v) => {
              // Swap the button text to suit the new button, unless the team wrote their own.
              const defaults: Record<Action, string> = { none: 'Learn more', link: 'Shop now', chat: 'Chat with us', email: 'Subscribe' };
              const untouched = !d.button_label.trim() || Object.values(defaults).includes(d.button_label);
              set(untouched ? { action: v, button_label: defaults[v] } : { action: v });
            }} />
            {d.action !== 'none' && (
              <div className="space-y-4">
                <Field label="Button text">
                  <input value={d.button_label} onChange={(e) => set({ button_label: e.target.value })} maxLength={30} placeholder={d.action === 'email' ? 'Subscribe' : 'Shop now'} className={inputCls} />
                </Field>
                {d.action === 'link' && (
                  <>
                    <Field label="Link">
                      <input value={d.link_url} onChange={(e) => set({ link_url: e.target.value })} maxLength={500} placeholder="https://yourwebsite.com/sale" className={inputCls} />
                    </Field>
                    <Toggle checked={d.link_new_tab} onChange={(v) => set({ link_new_tab: v })} label="Open in a new tab" />
                  </>
                )}
                {d.action === 'email' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Field label="Box hint">
                      <input value={d.email_placeholder} onChange={(e) => set({ email_placeholder: e.target.value })} maxLength={40} className={inputCls} />
                    </Field>
                    <Field label="Thank-you message">
                      <input value={d.thanks_text} onChange={(e) => set({ thanks_text: e.target.value })} maxLength={120} className={inputCls} />
                    </Field>
                  </div>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <ColorField label="Button" value={d.button_color} onChange={(v) => set({ button_color: v })} />
                  <ColorField label="Button text" value={d.button_text_color} onChange={(v) => set({ button_text_color: v })} />
                </div>
              </div>
            )}
          </Section>

          <Section title="Closing" tour="b-closing">
            <Toggle checked={d.dismissible} onChange={(v) => set({ dismissible: v })} label="Visitors can close it (×)" />
            {d.dismissible && (
              <Field label="After a visitor closes it" hint="If you change the banner later, everyone sees the new version, even if they closed the old one.">
                <Chips value={d.reshow} options={[['never', 'Don’t show it again'], ['next_visit', 'Show again next visit'], ['days', 'Show again after some days']]} onChange={(v) => set({ reshow: v })} />
                {d.reshow === 'days' && (
                  <div className="flex items-center gap-2 mt-2 text-sm text-zinc-300">
                    After
                    <input type="number" min={1} max={365} value={d.reshow_days} onChange={(e) => set({ reshow_days: Math.max(1, Math.min(365, Number(e.target.value) || 1)) })} className="w-20 bg-black/20 border border-white/[0.08] rounded-lg px-2 py-1 text-sm text-white" />
                    days
                  </div>
                )}
              </Field>
            )}
          </Section>

          <Section title="Who sees it and where" tour="b-audience" info="Page rules work like the chat button's: /pricing means that page and everything under it, / means the home page only, and * matches anything (like /blog/*).">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Only on these pages" hint="One per line. Empty: every page.">
                <textarea value={pagesOnly} onChange={(e) => setPagesOnly(e.target.value)} rows={3} placeholder={'/shop\n/pricing'} className={`${inputCls} resize-y font-mono text-xs`} />
              </Field>
              <Field label="Never on these pages" hint="One per line.">
                <textarea value={pagesHide} onChange={(e) => setPagesHide(e.target.value)} rows={3} placeholder={'/checkout'} className={`${inputCls} resize-y font-mono text-xs`} />
              </Field>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Devices">
                <Chips value={d.devices} options={[['all', 'All'], ['desktop', 'Computers'], ['mobile', 'Phones']]} onChange={(v) => set({ devices: v })} />
              </Field>
              <Field label="Visitors" hint="New: on their first visit to your website.">
                <Chips value={d.audience} options={[['everyone', 'Everyone'], ['new', 'New'], ['returning', 'Returning']]} onChange={(v) => set({ audience: v })} />
              </Field>
            </div>
            <Field label={`Show after ${d.delay_seconds} second${d.delay_seconds === 1 ? '' : 's'}`}>
              <input type="range" min={0} max={60} value={d.delay_seconds} onChange={(e) => set({ delay_seconds: Number(e.target.value) })} className="w-full accent-sky-500" />
            </Field>
          </Section>

          <Section title="Schedule" tour="b-schedule" info="Leave both empty to show the banner whenever it's switched on. Dates use your computer's time zone.">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Start">
                <input type="datetime-local" value={draft.starts} onChange={(e) => setDraft({ ...draft, starts: e.target.value })} className={`${inputCls} [color-scheme:dark]`} />
              </Field>
              <Field label="End">
                <input type="datetime-local" value={draft.ends} onChange={(e) => setDraft({ ...draft, ends: e.target.value })} className={`${inputCls} [color-scheme:dark]`} />
              </Field>
            </div>
          </Section>
        </div>

        <div className="xl:sticky xl:top-4 space-y-4 min-w-0">
          <div className={card} data-tour="b-preview">
            <PreviewFrame d={d} />
          </div>
          {initial && <BannerStats banner={initial} onChanged={onSaved} />}
        </div>
      </div>
    </div>
  );
}

function BannerStats({ banner, onChanged }: { banner: Banner; onChanged: () => void }) {
  const [emails, setEmails] = useState<Signup[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const rate = banner.views ? Math.min(100, Math.round((banner.clicks / banner.views) * 1000) / 10) : 0;

  useEffect(() => {
    if (banner.design.action !== 'email') return;
    void (async () => {
      const res = await api(`/api/banners/${banner.id}/signups`);
      setEmails(res.ok ? await res.json() : []);
    })();
  }, [banner.id, banner.design.action]);

  const reset = async () => {
    await api(`/api/banners/${banner.id}/reset-stats`, { method: 'POST' });
    setConfirmReset(false);
    onChanged();
  };

  return (
    <div className={`${card} space-y-4`}>
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-white">
          Results <InfoTip text="Views count each visitor once a day. Clicks are button clicks (and emails left). Closed counts the × button." />
        </span>
        {confirmReset ? (
          <span className="flex items-center gap-2 text-xs">
            <button type="button" onClick={() => void reset()} className="px-2.5 py-1 rounded-full bg-rose-500 text-white">Reset</button>
            <button type="button" onClick={() => setConfirmReset(false)} className="text-zinc-400 hover:text-white">Cancel</button>
          </span>
        ) : (
          <button type="button" onClick={() => setConfirmReset(true)} className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-white">
            <RotateCcw className="w-3 h-3" /> Reset
          </button>
        )}
      </div>
      <div className="grid grid-cols-4 gap-2 text-center">
        {[
          ['Views', banner.views],
          ['Clicks', banner.clicks],
          ['Click rate', `${rate}%`],
          ['Closed', banner.closes],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl bg-black/20 border border-white/[0.06] py-2.5">
            <div className="text-base font-semibold text-white tabular-nums">{value}</div>
            <div className="text-[10px] text-zinc-500">{label}</div>
          </div>
        ))}
      </div>
      {banner.design.action === 'email' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-zinc-300">Emails collected ({banner.signups})</span>
            {banner.signups > 0 && (
              <button
                type="button"
                onClick={async () => setMsg(await downloadFile(`/api/banners/${banner.id}/signups.csv`))}
                className="inline-flex items-center gap-1 text-xs text-sky-300 hover:text-sky-200"
              >
                <Download className="w-3 h-3" /> Download
              </button>
            )}
          </div>
          {msg && <p className="text-[11px] text-rose-300">{msg}</p>}
          {emails && emails.length > 0 ? (
            <ul className="max-h-40 overflow-y-auto no-scrollbar relative divide-y divide-white/[0.05] text-xs">
              {emails.map((e) => (
                <li key={e.email} className="py-1.5 flex justify-between gap-2">
                  <span className="text-zinc-200 truncate">{e.email}</span>
                  <span className="text-zinc-500 shrink-0">{fmtDate(e.created_at_ms)}</span>
                </li>
              ))}
            <OverlayScrollbar as="li" />
            </ul>
          ) : (
            <p className="text-[11px] text-zinc-500">No emails yet.</p>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
   Page */

export function BannersPage({
  projectId,
  onSectionChange,
}: {
  projectId: number;
  onSectionChange: (s: SettingsSection) => void;
}) {
  const [banners, setBanners] = useState<Banner[] | null>(null);
  const [editing, setEditing] = useState<Banner | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bannerSavedNotice, setBannerSavedNotice] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  /** Phones: the banner whose menu is open. */
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const menuIndex = (banners ?? []).findIndex((b) => b.id === menuFor);
  const menuBanner = menuIndex >= 0 ? banners?.[menuIndex] : undefined;
  const fromMenu = (run: () => void) => {
    setMenuFor(null);
    run();
  };

  const load = useCallback(async () => {
    const res = await api('/api/banners');
    if (res.ok) {
      const list: Banner[] = await res.json();
      setBanners(list);
      setEditing((cur) => (cur && cur !== 'new' ? list.find((b) => b.id === cur.id) ?? null : cur));
    } else setBanners([]);
  }, []);

  useEffect(() => {
    setEditing(null);
    void load();
  }, [load, projectId]);

  const toggle = async (b: Banner) => {
    setError(null);
    const res = await api(`/api/banners/${b.id}`, { method: 'PATCH', ...jsonBody({ enabled: !b.enabled }) });
    if (!res.ok) setError('Couldn’t change the banner. Try again.');
    await load();
  };

  const move = async (i: number, by: -1 | 1) => {
    if (!banners) return;
    const j = i + by;
    if (j < 0 || j >= banners.length) return;
    setError(null);
    const next = [...banners];
    [next[i], next[j]] = [next[j], next[i]];
    setBanners(next);
    const res = await api('/api/banners/order', { method: 'PUT', ...jsonBody({ ids: next.map((b) => b.id) }) });
    if (!res.ok) {
      setError('Couldn’t reorder banners. Try again.');
      await load();
    }
  };

  const duplicate = async (b: Banner) => {
    const res = await api('/api/banners', {
      method: 'POST',
      ...jsonBody({ name: `${b.name} (copy)`.slice(0, 60), enabled: false, design: b.design, starts_at_ms: b.starts_at_ms, ends_at_ms: b.ends_at_ms }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Couldn’t copy the banner.');
    }
    await load();
  };

  const remove = async (id: number) => {
    await api(`/api/banners/${id}`, { method: 'DELETE' });
    setConfirmDelete(null);
    await load();
  };

  const tour = useTour('banners', banners !== null && !editing);
  const liveCount = useMemo(() => (banners ?? []).filter((b) => b.status === 'live').length, [banners]);

  if (editing) {
    return (
      <div className="w-full">
        <BannerEditor
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            const wasNew = editing === 'new';
            void load().then(() => {
              if (wasNew) {
                setEditing(null);
                setBannerSavedNotice(true);
                setTimeout(() => setBannerSavedNotice(false), 3000);
              }
            });
          }}
        />
      </div>
    );
  }

  return (
    <div className="w-full space-y-6 max-md:space-y-5">
      <PageTour steps={BANNERS_TOUR} open={tour.open} onClose={tour.close} />
      <SettingsTabs section="banners" onChange={onSectionChange} showBanners />
      <div className="flex flex-wrap items-center justify-between gap-y-3 gap-x-1.5 md:gap-3">
        <div>
          <h2 className="page-title flex items-center gap-1.5 whitespace-nowrap text-white">
            Website banners
            <TourButton compact={tour.seen} onClick={tour.start} />
            <InfoTip text="A message bar on your website, like “Sale ends Sunday” or “Delivery delays this week”. It's shown by your chat script, so there's nothing new to install. At most one banner shows at the top and one at the bottom: the first in this list that fits the page and the visitor." />
          </h2>
        </div>
        <button
          type="button"
          data-tour="new-banner"
          aria-label="New banner"
          onClick={() => setEditing('new')}
          disabled={(banners?.length ?? 0) >= 20}
          className="apple-press inline-flex items-center gap-1.5 rounded-full bg-white text-zinc-950 font-semibold px-3 md:px-4 py-2 text-xs hover:bg-zinc-200 disabled:opacity-50"
        >
          {/* Short on phones, to stay on the title's line. */}
          <Plus className="w-3.5 h-3.5" /> <span>New<span className="max-md:hidden"> banner</span></span>
        </button>
      </div>

      {bannerSavedNotice && (
        <div className="text-xs text-emerald-300 bg-emerald-950/40 border border-emerald-900/50 p-2.5 rounded-lg flex justify-between gap-3">
          <span>Banner saved</span>
          <button onClick={() => setBannerSavedNotice(false)} aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg flex justify-between gap-3">
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {banners === null ? (
        <BoneRows count={3} lead="square" label="Loading banners" />
      ) : banners.length === 0 ? (
        <div className={`${card} text-center py-10 space-y-4`} data-tour="banner-list">
          <Megaphone className="w-8 h-8 mx-auto text-zinc-600" />
          <p className="text-sm text-zinc-300">No banners yet</p>
          <p className="text-xs text-zinc-500 max-w-sm mx-auto">
            A banner is a message bar every visitor sees on your website. It shows wherever your chat is installed, so
            there's nothing new to set up.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 max-w-2xl mx-auto text-left">
            {[
              ['Announce an offer', '“20% off until Sunday” with a button to your sale page.'],
              ['Share important news', '“Closed for Diwali, back on Monday” or delivery delays.'],
              ['Grow your email list', 'Ask visitors for their email and download the list later.'],
            ].map(([t, d]) => (
              <div key={t} className="rounded-xl bg-white/[0.04] border border-white/[0.06] px-3.5 py-3">
                <div className="text-[13px] font-medium text-zinc-100">{t}</div>
                <div className="text-[11.5px] text-zinc-500 mt-1 leading-snug">{d}</div>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setEditing('new')} className="inline-flex items-center gap-1.5 text-sm text-zinc-200 px-4 py-2 rounded-full border border-white/[0.1] hover:bg-white/[0.06]">
            <Plus className="w-4 h-4" /> New banner
          </button>
        </div>
      ) : (
        <>
          {liveCount > 0 && (
            <p className="text-xs text-zinc-500">
              {liveCount} live now. The first live banner that fits a page wins its spot (top or bottom); use the arrows to change the order.
            </p>
          )}
          <ul className="space-y-3" data-tour="banner-list">
            {banners.map((b, i) => {
              const rate = b.views ? Math.min(100, Math.round((b.clicks / b.views) * 1000) / 10) : 0;
              return (
                <li key={b.id} className={`${card} !p-0 overflow-hidden`}>
                  <button type="button" onClick={() => setEditing(b)} className="block w-full text-left" aria-label={`Edit ${b.name}`}>
                    <div
                      className="px-4 py-2.5 text-[13px] truncate"
                      style={{ background: bgOf(b.design), color: b.design.text_color, fontWeight: b.design.bold ? 600 : 400, textAlign: b.design.align === 'left' ? 'left' : 'center' }}
                    >
                      {b.design.text}
                    </div>
                  </button>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-zinc-100 truncate">{b.name}</span>
                        <span className={`shrink-0 text-[10px] font-medium px-2 py-0.5 rounded-full ${STATUS[b.status].cls}`}>{STATUS[b.status].label}</span>
                      </div>
                      <div className="text-[11px] text-zinc-500 mt-0.5 md:truncate">
                        {b.design.placement === 'top' ? 'Top' : 'Bottom'} · {b.design.style === 'bar' ? 'Bar' : 'Floating'}
                        {b.status === 'scheduled' && b.starts_at_ms ? ` · starts ${fmtDate(b.starts_at_ms)}` : ''}
                        {b.status === 'live' && b.ends_at_ms ? ` · ends ${fmtDate(b.ends_at_ms)}` : ''}
                        {` · ${b.views} views · ${rate}% clicked`}
                        {b.design.action === 'email' ? ` · ${b.signups} emails` : ''}
                      </div>
                    </div>
                    {confirmDelete === b.id ? (
                      <span className="flex items-center gap-2">
                        <button type="button" onClick={() => void remove(b.id)} className="text-xs px-3 py-1.5 rounded-full bg-rose-500 hover:bg-rose-600 text-white">
                          Delete banner
                        </button>
                        <button type="button" onClick={() => setConfirmDelete(null)} className="text-xs text-zinc-400 hover:text-white">
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <span className="flex items-center gap-0.5">
                        <Switch checked={b.enabled} onChange={() => void toggle(b)} label={`Show ${b.name} on the website`} />
                        <button
                          type="button"
                          aria-label={`More for ${b.name}`}
                          aria-haspopup="dialog"
                          onClick={() => setMenuFor(b.id)}
                          className="md:hidden apple-press ml-2 w-9 h-9 rounded-full inline-flex items-center justify-center text-zinc-300 bg-white/[0.06]"
                        >
                          <MoreHorizontal className="w-4 h-4" />
                        </button>
                        <button type="button" aria-label="Move up" onClick={() => void move(i, -1)} className="max-md:hidden p-1.5 rounded-full text-zinc-500 hover:text-white hover:bg-white/[0.07]">
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" aria-label="Move down" onClick={() => void move(i, 1)} className="max-md:hidden p-1.5 rounded-full text-zinc-500 hover:text-white hover:bg-white/[0.07]">
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" aria-label={`Edit ${b.name}`} onClick={() => setEditing(b)} className="max-md:hidden p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]">
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" aria-label={`Copy ${b.name}`} onClick={() => void duplicate(b)} className="max-md:hidden p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]">
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" aria-label={`Delete ${b.name}`} onClick={() => setConfirmDelete(b.id)} className="max-md:hidden p-1.5 rounded-full text-zinc-400 hover:text-rose-300 hover:bg-white/[0.07]">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <MobileBottomSheet open={menuFor !== null} onClose={() => setMenuFor(null)} title={menuBanner?.name}>
            {menuBanner && (
              <div className="px-2 pt-1 pb-2 space-y-3">
                <SheetGroup>
                  <SheetRow icon={<Pencil className="w-[18px] h-[18px] text-zinc-400" />} label="Edit" onClick={() => fromMenu(() => setEditing(menuBanner))} />
                  <SheetRow icon={<Copy className="w-[18px] h-[18px] text-zinc-400" />} label="Make a copy" onClick={() => fromMenu(() => void duplicate(menuBanner))} />
                  <SheetRow icon={<ArrowUp className="w-[18px] h-[18px] text-zinc-400" />} label="Move up" disabled={menuIndex === 0} onClick={() => fromMenu(() => void move(menuIndex, -1))} />
                  <SheetRow icon={<ArrowDown className="w-[18px] h-[18px] text-zinc-400" />} label="Move down" disabled={menuIndex === banners.length - 1} onClick={() => fromMenu(() => void move(menuIndex, 1))} />
                </SheetGroup>
                <SheetGroup>
                  <SheetRow icon={<Trash2 className="w-[18px] h-[18px] text-rose-400" />} label="Delete" onClick={() => fromMenu(() => setConfirmDelete(menuBanner.id))} />
                </SheetGroup>
              </div>
            )}
          </MobileBottomSheet>
        </>
      )}
    </div>
  );
}
