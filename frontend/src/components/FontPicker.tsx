import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { FontFamily } from '../api';
import OverlayScrollbar from './OverlayScrollbar';

const SANS = 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';

export type FontOption = { id: FontFamily; label: string; stack: string; note?: string };

const hosted = (family: string, fallback = SANS) => `"HA ${family}",${fallback}`;
const SERIF = 'Georgia,"Times New Roman",serif';

/** Every font the chat widget offers, grouped the way the picker shows them. */
export const FONT_GROUPS: { title: string; fonts: FontOption[] }[] = [
  {
    title: 'Basic',
    fonts: [
      { id: 'system', label: 'System', stack: SANS, note: "The visitor's device font" },
      { id: 'site', label: "My website's font", stack: 'inherit', note: 'Matches the page the chat is on' },
    ],
  },
  {
    title: 'Clean',
    fonts: [
      { id: 'inter', label: 'Inter', stack: hosted('Inter') },
      { id: 'roboto', label: 'Roboto', stack: hosted('Roboto') },
      { id: 'open-sans', label: 'Open Sans', stack: hosted('Open Sans') },
      { id: 'lato', label: 'Lato', stack: hosted('Lato') },
      { id: 'dm-sans', label: 'DM Sans', stack: hosted('DM Sans') },
      { id: 'manrope', label: 'Manrope', stack: hosted('Manrope') },
    ],
  },
  {
    title: 'Friendly',
    fonts: [
      { id: 'poppins', label: 'Poppins', stack: hosted('Poppins') },
      { id: 'nunito', label: 'Nunito', stack: hosted('Nunito') },
      { id: 'plus-jakarta-sans', label: 'Plus Jakarta Sans', stack: hosted('Plus Jakarta Sans') },
      { id: 'montserrat', label: 'Montserrat', stack: hosted('Montserrat') },
    ],
  },
  {
    title: 'Elegant',
    fonts: [
      { id: 'playfair-display', label: 'Playfair Display', stack: hosted('Playfair Display', SERIF) },
      { id: 'lora', label: 'Lora', stack: hosted('Lora', SERIF) },
      { id: 'merriweather', label: 'Merriweather', stack: hosted('Merriweather', SERIF) },
      { id: 'serif', label: 'Classic serif', stack: SERIF },
    ],
  },
  {
    title: 'Code and Hindi',
    fonts: [
      { id: 'jetbrains-mono', label: 'JetBrains Mono', stack: hosted('JetBrains Mono', 'ui-monospace,Menlo,monospace') },
      { id: 'mono', label: 'Classic mono', stack: 'ui-monospace,SFMono-Regular,Menlo,monospace' },
      {
        id: 'noto-sans-devanagari',
        label: 'Noto Sans Devanagari',
        stack: hosted('Noto Sans Devanagari'),
        note: 'नमस्ते: for Hindi chats',
      },
    ],
  },
];

const ALL_FONTS = FONT_GROUPS.flatMap((g) => g.fonts);
export const FONT_IDS = new Set<string>(ALL_FONTS.map((f) => f.id));

export function fontStack(id: string): string {
  return ALL_FONTS.find((f) => f.id === id)?.stack ?? SANS;
}

/** Loads the self-hosted widget fonts into the dashboard so the picker can show each one. */
export function useWidgetFonts() {
  useEffect(() => {
    if (document.getElementById('ha-widget-fonts')) return;
    const link = document.createElement('link');
    link.id = 'ha-widget-fonts';
    link.rel = 'stylesheet';
    link.href = '/widget/fonts/fonts.css';
    document.head.appendChild(link);
  }, []);
}

/** A dropdown that writes each font's name in that font. */
export function FontPicker({
  value,
  onChange,
  label,
  allowSame,
}: {
  value: FontFamily | '';
  onChange: (value: FontFamily | '') => void;
  label: string;
  allowSame?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useWidgetFonts();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = ALL_FONTS.find((f) => f.id === value);
  const shownLabel = value === '' ? 'Same as body text' : current?.label ?? 'System';
  const shownStack = value === '' ? undefined : current?.stack;

  const pick = (id: FontFamily | '') => {
    onChange(id);
    setOpen(false);
  };

  const row = (id: FontFamily | '', text: string, stack: string | undefined, note?: string) => (
    <button
      key={id || 'same'}
      type="button"
      role="option"
      aria-selected={value === id}
      onClick={() => pick(id)}
      className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left transition-colors ${
        value === id ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
      }`}
    >
      <span className="w-8 shrink-0 text-lg text-zinc-200" style={{ fontFamily: stack }}>
        Aa
      </span>
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] text-white truncate" style={{ fontFamily: stack }}>
          {text}
        </span>
        {note && <span className="block text-[11px] text-zinc-500 truncate">{note}</span>}
      </span>
      {value === id && <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
    </button>
  );

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="w-full min-h-[44px] md:min-h-[40px] flex items-center justify-between gap-2 bg-black/20 hover:bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2 text-left"
      >
        <span className="min-w-0 truncate text-[15px] text-white" style={{ fontFamily: shownStack }}>
          {shownLabel}
        </span>
        <ChevronDown className={`w-4 h-4 text-zinc-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div
          role="listbox"
          aria-label={label}
          className="absolute left-0 right-0 top-full mt-1.5 z-40 max-h-80 overflow-y-auto no-scrollbar rounded-xl border border-white/[0.1] bg-[#1c1c1f] shadow-2xl p-1.5"
        >
          {allowSame && row('', 'Same as body text', undefined, 'Headings use the body font')}
          {FONT_GROUPS.map((group) => (
            <div key={group.title}>
              <div className="px-3 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                {group.title}
              </div>
              {group.fonts.map((f) => row(f.id, f.label, f.stack, f.note))}
            </div>
          ))}
        <OverlayScrollbar />
        </div>
      )}
    </div>
  );
}
