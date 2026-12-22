import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import Lenis from 'lenis';
import { Check, ImagePlus, Loader2, RotateCcw, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import OverlayScrollbar from './OverlayScrollbar';

/* Inbox chat themes: a wallpaper behind the messages and the colour of your team's bubbles.
   Each person picks their own; customers never see it. Everything is drawn in code (original
   doodle art and colour blends), so there are no image files to download. */

export type ChatThemePref = { theme: string; dim: number; image: string | null };
/** A look picked for one chat only (it uses the same uploaded picture as everything else). */
export type ChatLook = { theme: string; dim: number };
type Saved = ChatThemePref & { chats: Record<string, ChatLook> };
/** Which chat the picker was opened from (null = from the Account menu: all chats). */
export type PickerChat = { id: string; name: string } | null;

type Group = 'doodle' | 'plain' | 'gradient' | 'custom';

interface ChatTheme {
  id: string;
  label: string;
  group: Group;
  /** Team reply and bot bubble colours. */
  me: string;
  bot: string;
  /** Wallpaper in dark mode, and in light mode (gradients look the same in both). */
  dark: string;
  light: string;
  /** Starting dim level for bright wallpapers (the slider can change it). */
  dim?: number;
}

// ---------------------------------------------------------------- original doodle art
// Our own line drawings (not WhatsApp's art), packed densely in the same spirit: lots of small
// everyday icons, each tilted a little, repeating seamlessly. All drawn on a 24×24 grid.

const ICONS: Record<string, string> = {
  bubble: 'M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7l-5 4v-4H6a3 3 0 0 1-3-3z',
  mail: 'M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3.5 6l8.5 7 8.5-7',
  star: 'M12 3l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.4l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z',
  heart: 'M12 20s-8-4.9-8-10.5A4.5 4.5 0 0 1 12 6.8a4.5 4.5 0 0 1 8 2.7C20 15.1 12 20 12 20z',
  plane: 'M3 11l18-7-6 17-3.5-6.5zM11.5 14.5L21 4',
  smile: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8.5 14.5c2 2 5 2 7 0M9 9.5h.01M15 9.5h.01',
  bell: 'M5 17h14l-1.5-2.5V10a5.5 5.5 0 0 0-11 0v4.5zM10 20a2 2 0 0 0 4 0',
  phone: 'M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3zM11 18h2',
  sparkle: 'M12 3c.7 4.3 2.4 6.3 7 7-4.6.7-6.3 2.7-7 7-.7-4.3-2.4-6.3-7-7 4.6-.7 6.3-2.7 7-7z',
  check: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12.5l2.7 2.7L16 9.5',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  camera: 'M4 8h3l1.5-2.5h7L17 8h3v11H4zM15.5 13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z',
  music: 'M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  cloud: 'M7 18a4 4 0 0 1-.6-8A5.5 5.5 0 0 1 17 9a4.5 4.5 0 0 1 .5 9z',
  moon: 'M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4',
  cup: 'M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h1.5a2.5 2.5 0 0 1 0 5H16M8 3c-1 1.5 1 2.5 0 4M12 3c-1 1.5 1 2.5 0 4',
  gift: 'M4 9h16v4H4zM5.5 13h13v7h-13zM12 9v11M12 9c-2-4-6-3-5 0M12 9c2-4 6-3 5 0',
  key: 'M10 14a4 4 0 1 1-1.2-2.8L19 1M15 5l2 2M17 3l2 2',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  pin: 'M12 21s-6-6.3-6-11a6 6 0 0 1 12 0c0 4.7-6 11-6 11zM14 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 7v5l3 2',
  umbrella: 'M3 12a9 9 0 0 1 18 0zM12 12v6a2 2 0 0 1-4 0',
  leaf: 'M5 19C5 10 10 5 19 5c0 9-5 14-14 14zM5 19l8-8',
  flower: 'M12 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm0 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm0 0a2.5 2.5 0 1 0-2.5 2.5M12 9a2.5 2.5 0 1 1 2.5 2.5M12 14v7M12 18c-2 0-3-1-4-2',
  cake: 'M5 12h14v8H5zM5 15.5c2.3 1.5 4.7 1.5 7 0s4.7-1.5 7 0M12 12V9M12 5.5c.8.9.8 1.8 0 2.5-.8-.7-.8-1.6 0-2.5',
  balloon: 'M12 15c-3 0-5-2.7-5-6a5 5 0 0 1 10 0c0 3.3-2 6-5 6zM12 15l-1 2h2zM12 17c0 2-2 2-2 4',
  headphones: 'M4 15v-3a8 8 0 0 1 16 0v3M4 15h3v5H4zM17 15h3v5h-3z',
  wifi: 'M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
  clip: 'M20 11l-8.5 8.5a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.2 17.2a1.7 1.7 0 0 1-2.4-2.4L14.5 7',
  bulb: 'M9 17h6M10 20h4M12 3a6 6 0 0 0-3.5 10.9V17h7v-3.1A6 6 0 0 0 12 3z',
  search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0zM14.5 14.5L20 20',
  pencil: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4',
  book: 'M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2zM4 20a2 2 0 0 0 2 1h13v-3',
  rocket: 'M12 3c4 2 5.5 6 5 10l-2.5 3h-5L7 13c-.5-4 1-8 5-10zM13.5 9.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM9.5 16l-2 4M14.5 16l2 4M12 17v4',
  crown: 'M4 17l-1-10 5 4 4-6 4 6 5-4-1 10zM4 20h16',
  fish: 'M3 12c3-5 10-6 15 0-5 6-12 5-15 0zM18 12l3-3v6zM8 11h.01',
  dot: 'M12 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  ring: 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  squiggle: 'M3 13c2-3 4-3 6 0s4 3 6 0 4-3 6 0',
};
const ICON_NAMES = Object.keys(ICONS).filter((k) => k !== 'dot' && k !== 'ring' && k !== 'squiggle');

const TILE = 420;

// Places icons with a seeded random scatter that keeps a minimum gap, so every visit draws the
// same pattern. Icons near an edge are drawn again on the far side, so the tile repeats seamlessly.
const DOODLE_LAYOUT: string = (() => {
  let seed = 20261222;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const placed: { x: number; y: number; r: number }[] = [];
  const parts: string[] = [];
  const wrapDist = (a: number, b: number) => {
    const d = Math.abs(a - b);
    return Math.min(d, TILE - d);
  };
  let used = 0;
  for (let tries = 0; tries < 6000 && placed.length < 150; tries++) {
    const small = rand() < 0.22;
    const size = small ? 10 + rand() * 6 : 19 + rand() * 9;
    const r = size / 2;
    const x = rand() * TILE;
    const y = rand() * TILE;
    if (placed.some((p) => Math.hypot(wrapDist(p.x, x), wrapDist(p.y, y)) < p.r + r + 7)) continue;
    placed.push({ x, y, r });
    const name = small
      ? ['dot', 'ring', 'sparkle', 'squiggle', 'star', 'heart'][Math.floor(rand() * 6)]
      : ICON_NAMES[used++ % ICON_NAMES.length];
    const rot = Math.round((rand() - 0.5) * 50);
    const scale = (size / 24).toFixed(3);
    for (const dx of [0, -TILE, TILE]) {
      for (const dy of [0, -TILE, TILE]) {
        const cx = x + dx;
        const cy = y + dy;
        if (cx < -r || cx > TILE + r || cy < -r || cy > TILE + r) continue;
        parts.push(
          `<path transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${rot}) scale(${scale}) translate(-12 -12)" d="${ICONS[name]}"/>`,
        );
      }
    }
  }
  return parts.join('');
})();

function doodle(stroke: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke">${DOODLE_LAYOUT}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

// ---------------------------------------------------------------- the themes

// `me` = your team's replies (the theme colour). `bot` = the bot's replies: always clearly
// different from `me`. It stays the Inbox's familiar bot green, except in green/teal themes
// where green would blend in, so there it turns indigo / violet.
const BOT_GREEN = '#1f7a3d';
const ACCENTS = {
  green: { me: '#1d8a4f', bot: '#4b5cc4', hex: '#34d17c' },
  blue: { me: '#0a74e8', bot: BOT_GREEN, hex: '#4aa3ff' },
  purple: { me: '#6d4fd6', bot: BOT_GREEN, hex: '#a08bff' },
  magenta: { me: '#a63bbd', bot: BOT_GREEN, hex: '#de7ef2' },
  orange: { me: '#c4561f', bot: BOT_GREEN, hex: '#ff9a62' },
  teal: { me: '#0e8a7c', bot: '#7a4fc4', hex: '#3fd6c4' },
  red: { me: '#c42744', bot: BOT_GREEN, hex: '#ff6f86' },
  slate: { me: '#5b6474', bot: BOT_GREEN, hex: '#a3acbb' },
} as const;
type Accent = keyof typeof ACCENTS;

// Blends a little of `hex` into `base` (amount 0..1) and returns a solid colour.
const mix = (hex: string, base: string, amount: number) => {
  const a = parseInt(hex.slice(1), 16);
  const b = parseInt(base.slice(1), 16);
  const ch = (shift: number) =>
    Math.round(((b >> shift) & 255) * (1 - amount) + ((a >> shift) & 255) * amount);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
};

const tint = (hex: string, alpha: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
};

const doodleTheme = (accent: Accent, label: string): ChatTheme => ({
  id: `doodle-${accent}`,
  label,
  group: 'doodle',
  me: ACCENTS[accent].me,
  bot: ACCENTS[accent].bot,
  // Like WhatsApp: a softly tinted dark base with the doodles a few shades lighter.
  dark: `${doodle(tint(ACCENTS[accent].hex, 0.1))} 0 0 / ${TILE}px ${TILE}px repeat, ${mix(ACCENTS[accent].hex, '#0c0d10', 0.07)}`,
  light: `${doodle(tint(ACCENTS[accent].me, 0.13))} 0 0 / ${TILE}px ${TILE}px repeat, ${mix(ACCENTS[accent].hex, '#f2f0ec', 0.1)}`,
});

const plainTheme = (id: string, label: string, accent: Accent, top: string, base: string, light: string): ChatTheme => ({
  id,
  label,
  group: 'plain',
  me: ACCENTS[accent].me,
  bot: ACCENTS[accent].bot,
  dark: `linear-gradient(180deg, ${top} 0%, ${base} 100%)`,
  light,
});

const gradientTheme = (id: string, label: string, accent: Accent, layers: string, dim = 0.3): ChatTheme => ({
  id,
  label,
  group: 'gradient',
  me: ACCENTS[accent].me,
  bot: ACCENTS[accent].bot,
  dark: layers,
  light: layers,
  dim,
});

export const CHAT_THEMES: ChatTheme[] = [
  // Plain colours. "default" is the Inbox's own look (nothing overridden).
  {
    id: 'default',
    label: 'Default',
    group: 'plain',
    me: '#0a84ff',
    bot: '#1f7a3d',
    dark: '#0f1012',
    light: '#ffffff',
  },
  plainTheme('plain-charcoal', 'Charcoal', 'slate', '#1b1c20', '#131417', '#eeeff2'),
  plainTheme('plain-midnight', 'Midnight', 'blue', '#0f1a2e', '#0a111e', '#e8eef8'),
  plainTheme('plain-plum', 'Plum', 'purple', '#1e1328', '#130c1a', '#f0eaf7'),
  plainTheme('plain-forest', 'Forest', 'green', '#0f1f17', '#0a140f', '#e6f2ea'),
  plainTheme('plain-ember', 'Ember', 'orange', '#21140f', '#150d0a', '#f7ede6'),
  plainTheme('plain-lagoon', 'Lagoon', 'teal', '#0b1f21', '#071416', '#e4f2f1'),

  // Doodles (original line art, tinted).
  doodleTheme('green', 'Doodle green'),
  doodleTheme('blue', 'Doodle blue'),
  doodleTheme('purple', 'Doodle purple'),
  doodleTheme('magenta', 'Doodle magenta'),
  doodleTheme('orange', 'Doodle orange'),
  doodleTheme('teal', 'Doodle teal'),
  doodleTheme('red', 'Doodle red'),
  doodleTheme('slate', 'Doodle grey'),

  // Soft "photo-like" colour blends.
  gradientTheme(
    'grad-lilac',
    'Lilac haze',
    'purple',
    'radial-gradient(70% 60% at 18% 22%, #e3b8f0 0%, transparent 62%), radial-gradient(60% 70% at 82% 30%, #9cb8f5 0%, transparent 60%), radial-gradient(80% 60% at 55% 95%, #f3c0dc 0%, transparent 65%), linear-gradient(160deg, #c3a9e6, #a9a5e8)',
  ),
  gradientTheme(
    'grad-blossom',
    'Blossom',
    'magenta',
    'radial-gradient(40% 35% at 78% 22%, #fff1ea 0%, transparent 70%), radial-gradient(55% 45% at 22% 78%, #f59bb0 0%, transparent 65%), radial-gradient(45% 40% at 65% 70%, #ffd0c2 0%, transparent 70%), linear-gradient(150deg, #f4b6bf, #e98fa5)',
  ),
  gradientTheme(
    'grad-sunset',
    'Sunset',
    'orange',
    'radial-gradient(60% 50% at 30% 30%, #ffd27a 0%, transparent 65%), radial-gradient(70% 60% at 75% 70%, #ff9f43 0%, transparent 62%), linear-gradient(140deg, #ffc35c, #f28a2e)',
    0.35,
  ),
  gradientTheme(
    'grad-shore',
    'Shore',
    'teal',
    'linear-gradient(180deg, #a9cfe0 0%, #a9cfe0 34%, #4fa6a8 40%, #3d8e95 58%, #9fd0c9 64%, #e8d9c2 72%, #e2b9a8 100%)',
  ),
  gradientTheme(
    'grad-sky',
    'Sky',
    'blue',
    'radial-gradient(70% 50% at 30% 20%, #e8f3fb 0%, transparent 60%), radial-gradient(60% 60% at 80% 80%, #6aa6d6 0%, transparent 65%), linear-gradient(165deg, #b9d8ee, #7fb2dc)',
  ),
  gradientTheme(
    'grad-pool',
    'Pool',
    'blue',
    'linear-gradient(115deg, transparent 0 46%, rgba(255,255,255,.35) 46.4% 46.9%, transparent 47.3%), linear-gradient(28deg, transparent 0 70%, rgba(255,255,255,.3) 70.3% 70.8%, transparent 71.2%), radial-gradient(70% 60% at 30% 30%, #2aa0d8 0%, transparent 70%), linear-gradient(160deg, #1689c2, #0b5f93)',
    0.25,
  ),
  gradientTheme(
    'grad-meadow',
    'Meadow',
    'green',
    'radial-gradient(35% 40% at 8% 60%, #4f8a3a 0%, transparent 70%), radial-gradient(60% 45% at 70% 25%, #f3f7fb 0%, transparent 65%), linear-gradient(180deg, #a9c3dd 0%, #c8d7e6 55%, #9fb6cf 100%)',
  ),
  gradientTheme(
    'grad-tulip',
    'Tulip',
    'red',
    'radial-gradient(30% 55% at 45% 60%, #e7a4a9 0%, transparent 70%), radial-gradient(40% 40% at 20% 80%, #7d9a5b 0%, transparent 70%), linear-gradient(160deg, #f2d4d0, #dcb3ae)',
  ),
  gradientTheme(
    'grad-fern',
    'Fern',
    'red',
    'radial-gradient(45% 55% at 25% 70%, #1f3a2a 0%, transparent 70%), radial-gradient(40% 40% at 80% 20%, #c86a78 0%, transparent 70%), linear-gradient(150deg, #2f4a3a, #182a20)',
    0.15,
  ),
  gradientTheme(
    'grad-silk',
    'Silk',
    'slate',
    'radial-gradient(60% 40% at 30% 35%, #8a8a8f 0%, transparent 65%), radial-gradient(70% 45% at 75% 75%, #5d5d63 0%, transparent 65%), linear-gradient(150deg, #6f6f75, #3e3e44)',
    0.2,
  ),
  gradientTheme(
    'grad-night',
    'Night silk',
    'slate',
    'radial-gradient(50% 30% at 70% 30%, #3a3a40 0%, transparent 65%), radial-gradient(60% 35% at 30% 70%, #26262b 0%, transparent 65%), linear-gradient(150deg, #141417, #050506)',
    0,
  ),
];

const CUSTOM: ChatTheme = {
  id: 'custom',
  label: 'Your picture',
  group: 'custom',
  me: ACCENTS.blue.me,
  bot: ACCENTS.blue.bot,
  dark: '#0f1012',
  light: '#ffffff',
  dim: 0.35,
};

const byId = (id: string) => (id === 'custom' ? CUSTOM : CHAT_THEMES.find((t) => t.id === id)) ?? CHAT_THEMES[0];

// ---------------------------------------------------------------- saved choice (per person)

const LOCAL_KEY = 'instaflow_chat_theme';
const DEFAULT_PREF: ChatThemePref = { theme: 'default', dim: 0, image: null };
const EMPTY: Saved = { ...DEFAULT_PREF, chats: {} };

function cleanChats(raw: unknown): Record<string, ChatLook> {
  const out: Record<string, ChatLook> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, { theme?: unknown; dim?: unknown }>)) {
      if (v && typeof v.theme === 'string') out[k] = { theme: v.theme, dim: Number(v.dim) || 0 };
    }
  }
  return out;
}

function readLocal(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null');
    if (raw && typeof raw.theme === 'string')
      return { theme: raw.theme, dim: Number(raw.dim) || 0, image: null, chats: cleanChats(raw.chats) };
  } catch {
    /* ignore */
  }
  return EMPTY;
}

let state: Saved = readLocal();
let loadStarted = false;
let pickerOpen = false;
let pickerChat: PickerChat = null;
let saveTimer: number | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function remember() {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify({ theme: state.theme, dim: state.dim, chats: state.chats }));
  } catch {
    /* ignore */
  }
}

function load() {
  if (loadStarted) return;
  loadStarted = true;
  void api('/api/auth/me/chat-theme')
    .then((r) => (r.ok ? r.json() : null))
    .then((data: (ChatThemePref & { chats?: unknown }) | null) => {
      if (!data) return;
      state = {
        theme: data.theme || 'default',
        dim: Number(data.dim) || 0,
        image: data.image ?? null,
        chats: cleanChats(data.chats),
      };
      remember();
      emit();
    })
    .catch(() => {});
}

function save(next: Saved): Promise<boolean> {
  state = next;
  remember();
  emit();
  window.clearTimeout(saveTimer);
  return new Promise((resolve) => {
    saveTimer = window.setTimeout(() => {
      void api('/api/auth/me/chat-theme', { method: 'PUT', ...jsonBody(state) })
        .then((r) => resolve(r.ok))
        .catch(() => resolve(false));
    }, 350);
  });
}

/** Change the all-chats theme now (the Inbox updates at once) and save it shortly after. */
export function setChatTheme(next: Partial<ChatThemePref>): Promise<boolean> {
  return save({ ...state, ...next });
}

/** Give one chat its own look, or pass null so it follows the all-chats theme again. */
function setOneChat(id: string, look: ChatLook | null): Promise<boolean> {
  const chats = { ...state.chats };
  if (look) chats[id] = look;
  else delete chats[id];
  return save({ ...state, chats });
}

/** The look a chat shows: its own one if it has it, otherwise the all-chats theme. */
function lookFor(saved: Saved, chatId: string | null | undefined): ChatThemePref {
  const own = chatId ? saved.chats[chatId] : undefined;
  return own ? { theme: own.theme, dim: own.dim, image: saved.image } : saved;
}

export function useChatTheme(): ChatThemePref {
  useEffect(load, []);
  return useSyncExternalStore(subscribe, () => state);
}

/** Open the picker. From a chat it starts on "this chat only"; with no chat, it's for all chats. */
export function openChatThemePicker(chat?: PickerChat) {
  load();
  pickerChat = chat ?? null;
  pickerOpen = true;
  emit();
}
const closePicker = () => {
  pickerOpen = false;
  emit();
};

function useLightMode(): boolean {
  const [light, setLight] = useState(() => document.documentElement.dataset.theme === 'light');
  useEffect(() => {
    const el = document.documentElement;
    const mo = new MutationObserver(() => setLight(el.dataset.theme === 'light'));
    mo.observe(el, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);
  return light;
}

/** Wallpaper + bubble colours for a chat area. `null` means the Inbox's own default look. */
export function chatThemeStyle(pref: ChatThemePref, light: boolean): CSSProperties | null {
  if (pref.theme === 'default' && !pref.dim) return null;
  const t = byId(pref.theme);
  const wallpaper =
    t.group === 'custom' && pref.image ? `center / cover no-repeat url("${pref.image}")` : light ? t.light : t.dark;
  const veil = light ? '255,255,255' : '0,0,0';
  const dim = Math.min(0.85, Math.max(0, pref.dim));
  return {
    background: dim ? `linear-gradient(rgba(${veil},${dim}), rgba(${veil},${dim})), ${wallpaper}` : wallpaper,
    ['--chat-me' as string]: t.me,
    ['--chat-bot' as string]: t.bot,
  };
}

/** For a chat area: style to spread on it, or null to keep the default look. */
export function useChatThemeStyle(chatId?: string | null): CSSProperties | null {
  useEffect(load, []);
  const saved = useSyncExternalStore(subscribe, () => state);
  const light = useLightMode();
  return chatThemeStyle(lookFor(saved, chatId), light);
}

// ---------------------------------------------------------------- picker

async function shrinkPicture(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That file isn’t a picture we can read.'));
      i.src = url;
    });
    let side = 1600;
    for (let quality = 0.82; ; quality -= 0.12) {
      const scale = Math.min(1, side / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', Math.max(0.45, quality));
      if (data.length < 1_400_000 || side <= 800) return data;
      side -= 300;
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

function Tile({
  theme,
  pref,
  light,
  image,
  onPick,
}: {
  theme: ChatTheme;
  pref: ChatThemePref;
  light: boolean;
  image?: string | null;
  onPick: () => void;
}) {
  const active = pref.theme === theme.id;
  const look = chatThemeStyle({ theme: theme.id, dim: theme.dim ?? 0, image: image ?? null }, light) ?? {
    background: light ? theme.light : theme.dark,
  };
  // Doodles drawn smaller in the tile, so it shows the pattern rather than three icons.
  const style =
    theme.group === 'doodle' && typeof look.background === 'string'
      ? { ...look, background: look.background.replace(`${TILE}px ${TILE}px`, '170px 170px') }
      : look;
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={active}
      title={theme.label}
      className={`group relative aspect-[4/3] rounded-xl overflow-hidden [contain:paint] transition-[box-shadow,scale] duration-200 ease-out hover:scale-[1.03] active:scale-[0.97] motion-reduce:transition-none ${
        active ? 'ring-2 ring-white ring-offset-2 ring-offset-[#151619]' : 'ring-1 ring-white/[0.08] hover:ring-white/25'
      }`}
      style={style}
    >
      <span className="absolute left-[12%] top-[12%] h-[15%] w-[34%] rounded-md bubble-them opacity-95" />
      <span
        className="absolute right-[12%] top-[33%] h-[15%] w-[30%] rounded-md"
        style={{ backgroundColor: theme.bot }}
      />
      <span
        className="absolute right-[12%] top-[52%] h-[15%] w-[38%] rounded-md"
        style={{ backgroundColor: theme.me }}
      />
      {active && (
        <span className="absolute left-1/2 bottom-[12%] -translate-x-1/2 w-5 h-5 rounded-full bg-white text-black flex items-center justify-center shadow">
          <Check className="w-3.5 h-3.5" strokeWidth={3} />
        </span>
      )}
      <span className="sr-only">{theme.label}</span>
    </button>
  );
}

function Preview({ pref, light }: { pref: ChatThemePref; light: boolean }) {
  const style = chatThemeStyle(pref, light);
  return (
    <div
      className={`rounded-2xl overflow-hidden border border-white/[0.08] px-4 py-4 space-y-2 ${style ? 'chat-themed' : ''}`}
      style={style ?? { background: light ? '#ffffff' : '#0f1012' }}
    >
      <div className="flex">
        <div className="bubble-them rounded-[18px] rounded-bl-[6px] px-3.5 py-2 text-[13.5px] max-w-[70%]">
          Hi! Where’s my order? 📦
        </div>
      </div>
      <div className="flex flex-col items-end">
        <div className="bubble-bot rounded-[18px] rounded-br-[6px] px-3.5 py-2 text-[13.5px] max-w-[70%]">
          Thanks for waiting, a teammate is on it.
        </div>
        <span className="chat-meta mt-1 px-1 text-[10px] font-medium">
          <span className="text-emerald-400/90">Bot</span>
        </span>
      </div>
      <div className="flex flex-col items-end">
        <div className="bubble-me rounded-[18px] rounded-br-[6px] px-3.5 py-2 text-[13.5px] max-w-[70%]">
          It’s on the way and arrives tomorrow.
        </div>
        <span className="chat-meta mt-1 px-1 text-[10px] font-medium">
          <span className="text-sky-400">You</span>
        </span>
      </div>
    </div>
  );
}

function ChatThemePicker({ open, chat }: { open: boolean; chat: PickerChat }) {
  const saved = useSyncExternalStore(subscribe, () => state);
  // From a chat: changes go to that chat only, unless "Apply to all chats" is switched on.
  const [allChats, setAllChats] = useState(!chat);
  useEffect(() => {
    if (open) setAllChats(!chat);
  }, [open, chat]);
  const forOne = chat && !allChats ? chat : null;
  const ownLook = forOne ? saved.chats[forOne.id] : undefined;
  const pref: ChatThemePref = forOne ? lookFor(saved, forOne.id) : saved;
  /** Apply a look where the switch says: this chat, or every chat (dropping per-chat ones). */
  const apply = (look: ChatLook, image?: string | null) => {
    const withImage = image !== undefined ? { image } : {};
    if (forOne) {
      if (image !== undefined) state = { ...state, image };
      // Same as the all-chats look? Then the chat simply follows it.
      const same = look.theme === state.theme && look.dim === state.dim;
      return setOneChat(forOne.id, same ? null : look);
    }
    return save({ ...state, ...look, ...withImage, chats: {} });
  };
  const otherChats = Object.keys(saved.chats).filter((k) => k !== chat?.id).length;
  const light = useLightMode();
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollInnerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setMounted(true);
      const raf = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(raf);
    }
    setShown(false);
    const t = window.setTimeout(() => setMounted(false), 240);
    return () => window.clearTimeout(t);
  }, [open]);

  // The list gets its own Lenis (same feel as the app's page scroll). Driving it as a "nested"
  // scroll of the app-wide Lenis made it re-measure the page every frame and felt laggy.
  useEffect(() => {
    const wrapper = scrollRef.current;
    const content = scrollInnerRef.current;
    if (!mounted || !wrapper || !content) return;
    const fine = window.matchMedia('(pointer: fine)').matches;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!fine || calm) return;
    const lenis = new Lenis({ wrapper, content, autoRaf: true, smoothWheel: true, lerp: 0.1, wheelMultiplier: 0.95 });
    return () => lenis.destroy();
  }, [mounted]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closePicker();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (!mounted) return null;

  const pick = (t: ChatTheme) => {
    setError(null);
    void apply({ theme: t.id, dim: t.dim ?? 0 });
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const image = await shrinkPicture(file);
      const ok = await apply({ theme: 'custom', dim: CUSTOM.dim ?? 0 }, image);
      if (!ok) setError('Couldn’t save that picture. Try a smaller one.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t use that picture.');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const section = (title: string, group: Group) => (
    <div className="space-y-2">
      <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">{title}</div>
      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
        {CHAT_THEMES.filter((t) => t.group === group).map((t) => (
          <Tile key={t.id} theme={t} pref={pref} light={light} onPick={() => pick(t)} />
        ))}
      </div>
    </div>
  );

  const ease = 'cubic-bezier(0.32, 0.72, 0, 1)';
  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-0 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Chat theme"
    >
      <div
        onClick={closePicker}
        className="absolute inset-0 bg-black/50 backdrop-blur-sm transition-opacity duration-200"
        style={{ opacity: shown ? 1 : 0 }}
      />
      <div
        className="relative w-full sm:max-w-[640px] max-h-[92vh] sm:max-h-[86vh] flex flex-col rounded-t-[22px] sm:rounded-[22px] bg-[#151619] border border-white/[0.09] shadow-[0_24px_80px_rgba(0,0,0,0.6)] transition-[opacity,transform] motion-reduce:transition-none"
        style={{
          opacity: shown ? 1 : 0,
          transform: shown ? 'none' : 'translateY(12px) scale(0.97)',
          transitionDuration: shown ? '320ms' : '200ms',
          transitionTimingFunction: shown ? ease : 'ease-in',
        }}
      >
        <div className="flex items-center justify-between px-5 pt-4 pb-3">
          <div>
            <div className="text-[15px] font-semibold text-white">Chat theme</div>
            <div className="text-[12px] text-zinc-500 truncate">
              {forOne ? (
                <>
                  For <span className="text-zinc-300">{forOne.name}</span> only · customers never see it
                </>
              ) : (
                'For all your chats · customers never see it'
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void apply({ theme: 'default', dim: 0 })}
              disabled={pref.theme === 'default' && !pref.dim}
              className="apple-press inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[12px] font-medium text-zinc-200 border border-white/[0.1] hover:bg-white/[0.06] transition-colors disabled:opacity-40 disabled:pointer-events-none"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Restore default
            </button>
            <button
              type="button"
              onClick={closePicker}
              aria-label="Close"
              className="apple-press w-8 h-8 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div ref={scrollRef} data-lenis-prevent className="min-h-0 overflow-y-auto no-scrollbar relative overscroll-contain">
          <div ref={scrollInnerRef} className="px-5 pb-5 space-y-5">
          {chat && (
            <div className="rounded-2xl bg-white/[0.04] border border-white/[0.07] px-4 py-3 space-y-1.5">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-white">Apply to all chats</span>
                  <span className="block text-[11.5px] text-zinc-500">
                    {allChats
                      ? otherChats
                        ? `Every chat, including ${otherChats} with ${otherChats === 1 ? 'its' : 'their'} own theme`
                        : 'Every chat gets this look'
                      : `Only ${chat.name} changes`}
                  </span>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={allChats}
                  aria-label="Apply to all chats"
                  onClick={() => setAllChats((v) => !v)}
                  className={`relative shrink-0 w-[42px] h-[26px] rounded-full transition-colors duration-200 ${allChats ? 'bg-[#30d158]' : 'bg-white/[0.16]'}`}
                >
                  <span
                    className={`absolute top-[3px] left-[3px] w-5 h-5 rounded-full bg-white shadow transition-[translate] duration-300 ${allChats ? 'translate-x-4' : 'translate-x-0'}`}
                    style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
                  />
                </button>
              </label>
              {forOne && ownLook && (
                <button
                  type="button"
                  onClick={() => void setOneChat(forOne.id, null)}
                  className="text-[12px] text-sky-400 hover:text-sky-300"
                >
                  Use my all-chats theme here
                </button>
              )}
            </div>
          )}
          <Preview pref={pref} light={light} />

          <label className="flex items-center gap-3 text-[12.5px] text-zinc-300">
            <span className="shrink-0">Dim wallpaper</span>
            <input
              type="range"
              min={0}
              max={80}
              step={5}
              value={Math.round(pref.dim * 100)}
              onChange={(e) => void apply({ theme: pref.theme, dim: Number(e.target.value) / 100 })}
              className="flex-1 accent-white"
              aria-label="Dim wallpaper"
            />
            <span className="w-9 text-right tabular-nums text-zinc-500">{Math.round(pref.dim * 100)}%</span>
          </label>

          {section('Plain colours', 'plain')}
          {section('Doodles', 'doodle')}
          {section('Soft blends', 'gradient')}

          <div className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Your picture</div>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={busy}
                className="aspect-[4/3] rounded-xl border border-dashed border-white/20 hover:border-white/40 hover:bg-white/[0.04] text-zinc-300 flex flex-col items-center justify-center gap-1.5 text-[12px] transition-colors disabled:opacity-60"
              >
                {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <ImagePlus className="w-5 h-5" />}
                {busy ? 'Saving…' : 'Upload picture'}
              </button>
              {saved.image && (
                <Tile
                  theme={CUSTOM}
                  pref={pref}
                  light={light}
                  image={saved.image}
                  onPick={() => void apply({ theme: 'custom', dim: pref.theme === 'custom' ? pref.dim : (CUSTOM.dim ?? 0) })}
                />
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => void upload(e.target.files?.[0])}
            />
            {saved.image && (
              <button
                type="button"
                onClick={() => {
                  // The picture is shared, so every look that used it falls back to the default.
                  const chats = Object.fromEntries(
                    Object.entries(saved.chats).filter(([, look]) => look.theme !== 'custom'),
                  );
                  const all = saved.theme === 'custom' ? { theme: 'default', dim: 0 } : {};
                  void save({ ...saved, ...all, image: null, chats });
                }}
                className="text-[12px] text-zinc-400 hover:text-rose-300 transition-colors"
              >
                Remove picture
              </button>
            )}
            {error && <p className="text-[12px] text-rose-300">{error}</p>}
          </div>
          </div>
        <OverlayScrollbar topInset={0} />
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Mount once (in App): shows the picker when openChatThemePicker() is called anywhere. */
export function ChatThemePickerHost() {
  const open = useSyncExternalStore(subscribe, () => pickerOpen);
  const chat = useSyncExternalStore(subscribe, () => pickerChat);
  return <ChatThemePicker open={open} chat={chat} />;
}
