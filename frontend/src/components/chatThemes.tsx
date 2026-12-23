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
  /** The same two in light mode, and dark text for a pale team bubble, when the theme has them. */
  meLight?: string;
  botLight?: string;
  inkLight?: string;
  /** Customer bubble in dark mode, when the theme has its own. */
  them?: string;
  /** Wallpaper in dark mode, and in light mode (gradients look the same in both). */
  dark: string;
  light: string;
  /** Starting dim level for bright wallpapers (the slider can change it). */
  dim?: number;
}

// ---------------------------------------------------------------- original doodle art
// Our own line drawings (not WhatsApp's art), packed densely in the same spirit: lots of small
// everyday icons, each tilted a little, repeating seamlessly. All drawn on a 24×24 grid.

// The website chatbot has the same drawing as a file: app/widget/doodles.svg. Change both together.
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
  pizza: 'M3 6c6-4 12-4 18 0L12 21zM4.6 8.6c5-3 9.8-3 14.8 0M11 12a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0zM15.4 11a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0zM13 16a1 1 0 1 1-2 0 1 1 0 0 1 2 0z',
  cactus: 'M10 18V6a2 2 0 0 1 4 0v12M10 14H8a2 2 0 0 1-2-2v-2M14 12h2a2 2 0 0 0 2-2V8M7 18h10l-1 3.5H8zM12 7v1M12 11v1',
  tent: 'M12 4L3 20h18zM12 10l-4 10M12 10l4 10M12 4l1.5-2M2 20h20',
  beachball: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 3c-5 5-5 13 0 18M12 3c6 4 7 9 6.5 15M12 3c-4 1-7 4-8.6 7.5',
  paw: 'M12 12c3 0 5.5 3 5.5 5.5 0 3-3 2.5-5.5 2.5s-5.5.5-5.5-2.5C6.5 15 9 12 12 12zM7 10a1.7 2.2 0 1 1-3.4 0A1.7 2.2 0 0 1 7 10zM11 6.5a1.7 2.3 0 1 1-3.4 0 1.7 2.3 0 0 1 3.4 0zM16.4 6.5a1.7 2.3 0 1 1-3.4 0 1.7 2.3 0 0 1 3.4 0zM20.4 10a1.7 2.2 0 1 1-3.4 0 1.7 2.2 0 0 1 3.4 0z',
  sailboat: 'M3 16h18l-3 4H6zM12 3v13M12 4l7 10h-7M12 6l-6 8h6',
  icecream: 'M7 10a5 5 0 0 1 10 0c1 0 1 1.5 0 1.5H7C6 11.5 6 10 7 10zM7.7 11.5L12 21l4.3-9.5M9 14.5l3-3M10.5 17.5l5-5',
  mushroom: 'M3 12a9 8 0 0 1 18 0zM9.5 12v6a2.5 2.5 0 0 0 5 0v-6M9 8.5a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0zM14 7a1.4 1.4 0 1 1-2.8 0A1.4 1.4 0 0 1 14 7z',
  cat: 'M5 10V4l4 3h6l4-3v6c1 6-3 9-7 9s-8-3-7-9zM9 11.5h.01M15 11.5h.01M10.5 14.5c.5 1 1.5 1 1.5 0 0 1 1 1 1.5 0M2 12.5l4 .8M2.5 16l3.7-.8M22 12.5l-4 .8M21.5 16l-3.7-.8',
  dice: 'M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01',
  snail: 'M2 19h15c2.5 0 4-1.5 4-4v-4M21 11l1-3.5M20 11l-1.5-3.2M17 19a7 7 0 1 0-11.5 0M14.5 14.5a3.3 3.3 0 1 0-3.3 3.3M11.5 14.5h-.5',
  house: 'M4 11l8-7 8 7v9H4zM10 20v-6h4v6M16.5 7.8V4.5h2v5M6.5 13h1.5v2H6.5zM16 13h1.5v2H16z',
  avocado: 'M12 2.5c3 0 4 3.5 5 7 2 6.5-1 12-5 12s-7-5.5-5-12c1-3.5 2-7 5-7zM12 5c2 0 2.7 2.5 3.4 5.5 1.3 5-.8 8.7-3.4 8.7s-4.7-3.7-3.4-8.7C9.3 7.5 10 5 12 5zM14.5 14.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  donut: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM7 7.5l1 1M12.5 5l-.5 1.5M17 8l-1.3.8M18 13l-1.5-.5M14.5 18l-.5-1.5M8.5 17l.8-1.3M5.5 13.5l1.5-.3',
  robot: 'M6 9h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 18 19H6a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 6 9zM12 9V5.5M13 4.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0zM10 12.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0zM16 12.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0zM9.5 16h5M2.5 12v4M21.5 12v4',
  bicycle: 'M9 16a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM22 16a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM5.5 16l4-7h6l3 7M9.5 9l3 7h-7M12.5 16l3-7M8 7h3M15.5 9l-1-3H17',
  carrot: 'M14 8c3 2 2 5-1 8s-6 5-9 5c0-3 2-6 5-9s4-5 5-4zM14 9c-.5-3 .5-5 2.5-6M14.5 9c2-2.5 4-3 6-2M8.5 13l2 2M6.5 16.5l1.5 1.5M12 11l1.5 1.5',
  dot: 'M12 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  ring: 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  squiggle: 'M3 13c2-3 4-3 6 0s4 3 6 0 4-3 6 0',
};
const ICON_NAMES = Object.keys(ICONS).filter((k) => k !== 'dot' && k !== 'ring' && k !== 'squiggle');

const TILE = 540;
export { TILE as DOODLE_TILE, doodle as doodleWallpaper };

// Places icons with a seeded random scatter that keeps a small gap, so every visit draws the
// same pattern: first the big drawings, then medium ones, then little shapes in what is left.
// Icons near an edge are drawn again on the far side, so the tile repeats seamlessly.
const DOODLE_LAYOUT: string = (() => {
  let seed = 20261223;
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
  const LITTLE = ['ring', 'ring', 'sparkle', 'dot', 'squiggle', 'star', 'heart', 'ring', 'cloud', 'sparkle'];
  let used = 0;
  const scatter = (names: string[], tries: number, min: number, max: number, gap: number) => {
    for (let t = 0; t < tries; t++) {
      const size = min + rand() * (max - min);
      const r = size * 0.47;
      const x = rand() * TILE;
      const y = rand() * TILE;
      if (placed.some((p) => Math.hypot(wrapDist(p.x, x), wrapDist(p.y, y)) < p.r + r + gap)) continue;
      placed.push({ x, y, r });
      // A step that shares no factor with the list's length visits every icon before repeating.
      const name = names[(used++ * 7) % names.length];
      const rot = Math.round((rand() - 0.5) * 50);
      const scale = size / 24;
      // The same thin line whatever the size.
      const line = (1.15 / scale).toFixed(2);
      for (const dx of [0, -TILE, TILE]) {
        for (const dy of [0, -TILE, TILE]) {
          const cx = x + dx;
          const cy = y + dy;
          const edge = size * 0.75;
          if (cx < -edge || cx > TILE + edge || cy < -edge || cy > TILE + edge) continue;
          parts.push(
            `<use href="#${name}" stroke-width="${line}" transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${rot}) scale(${scale.toFixed(3)}) translate(-12 -12)"/>`,
          );
        }
      }
    }
  };
  scatter(ICON_NAMES, 900, 46, 62, 2);
  scatter(ICON_NAMES, 1500, 26, 36, 2);
  scatter(LITTLE, 4000, 9, 16, 2);
  const defs = Object.entries(ICONS).map(([id, d]) => `<path id="${id}" d="${d}"/>`).join('');
  return `<defs>${defs}</defs>${parts.join('')}`;
})();

function doodle(stroke: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" fill="none" stroke="${stroke}" stroke-linecap="round" stroke-linejoin="round">${DOODLE_LAYOUT}</svg>`;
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

// The chat themes people know from WhatsApp: thin tinted doodles on a nearly black wallpaper in
// dark mode and on a pale one in light mode, each mode with its own bubble colour for the team.
// The bot takes the green, or the indigo in themes that are green themselves.
const BOTS = {
  green: { bot: '#144d37', botLight: '#1daa61' },
  indigo: { bot: '#433597', botLight: '#5e47de' },
};
type DoodleLook = { me: string; line: string };
const doodleTheme = (
  id: string,
  label: string,
  dark: DoodleLook,
  light: DoodleLook & { wall: string; ink?: string },
  bot: keyof typeof BOTS = 'green',
): ChatTheme => ({
  id: `doodle-${id}`,
  label,
  group: 'doodle',
  me: dark.me,
  meLight: light.me,
  inkLight: light.ink,
  ...BOTS[bot],
  them: '#242626',
  dark: `${doodle(dark.line)} 0 0 / ${TILE}px ${TILE}px repeat, #0a0a0a`,
  light: `${doodle(light.line)} 0 0 / ${TILE}px ${TILE}px repeat, ${light.wall}`,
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

  // Doodles (original line art, tinted). Older saved choices keep working by their id.
  doodleTheme('green', 'Green', { me: '#144d37', line: '#191919' }, { me: '#d9fdd3', wall: '#f5f1eb', line: '#eee6dd', ink: '#111b21' }, 'indigo'),
  doodleTheme('emerald', 'Emerald', { me: '#166f46', line: '#191919' }, { me: '#1daa61', wall: '#f5f1eb', line: '#eee6dd' }, 'indigo'),
  doodleTheme('purple', 'Indigo', { me: '#433597', line: '#151527' }, { me: '#5e47de', wall: '#ffebf1', line: '#efe1f9' }),
  doodleTheme('magenta', 'Purple', { me: '#713082', line: '#1b111e' }, { me: '#c15add', wall: '#ffebe6', line: '#f7e0f0' }),
  doodleTheme('orange', 'Rust', { me: '#853b23', line: '#1d1412' }, { me: '#e56d53', wall: '#fcf4e5', line: '#fbebe1' }),
  doodleTheme('teal', 'Teal', { me: '#045d56', line: '#081a1b' }, { me: '#028377', wall: '#f5f1eb', line: '#e1ebe8' }, 'indigo'),
  doodleTheme('blue', 'Blue', { me: '#044890', line: '#081521' }, { me: '#2d68eb', wall: '#e6effa', line: '#d2e2fc' }),
  doodleTheme('ocean', 'Ocean', { me: '#0b4b79', line: '#071720' }, { me: '#0b4b79', wall: '#edf3f7', line: '#dee9f2' }),
  doodleTheme('olive', 'Olive', { me: '#3c503a', line: '#151a15' }, { me: '#3c503a', wall: '#f4f5f0', line: '#e8ede6' }, 'indigo'),
  doodleTheme('red', 'Crimson', { me: '#7d112e', line: '#1d0f15' }, { me: '#731a2f', wall: '#f1ede7', line: '#ebe5db' }),
  doodleTheme('slate', 'Grey', { me: '#4c4c4c', line: '#191919' }, { me: '#333333', wall: '#eaebeb', line: '#e1e2e2' }),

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

export function useLightMode(): boolean {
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
    ['--chat-me' as string]: (light && t.meLight) || t.me,
    ['--chat-bot' as string]: (light && t.botLight) || t.bot,
    ...(light && t.inkLight ? { ['--chat-ink' as string]: t.inkLight } : {}),
    ...(t.them ? { ['--chat-them' as string]: light ? '#ffffff' : t.them } : {}),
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
      ? { ...look, background: look.background.replace(`${TILE}px ${TILE}px`, '250px 250px') }
      : look;
  const { background, ...colours } = style;
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={active}
      title={theme.label}
      className={`group relative aspect-[4/3] rounded-xl overflow-hidden [contain:paint] transition-[box-shadow,scale] duration-200 ease-out hover:scale-[1.03] active:scale-[0.97] motion-reduce:transition-none ${
        active ? 'ring-2 ring-[#0a84ff] ring-offset-2 ring-offset-transparent' : 'ring-1 ring-white/[0.08] hover:ring-white/25'
      }`}
      style={colours}
    >
      {/* The dark doodles are drawn brighter here: their real, faint lines vanish at this size. */}
      <span
        className="absolute inset-0"
        style={{ background, filter: theme.group === 'doodle' && !light ? 'brightness(2)' : undefined }}
      />
      <span className="absolute left-[12%] top-[12%] h-[15%] w-[34%] rounded-md bubble-them opacity-95" />
      <span
        className="absolute right-[12%] top-[33%] h-[15%] w-[30%] rounded-md"
        style={{ backgroundColor: `var(--chat-bot, ${theme.bot})` }}
      />
      <span
        className="absolute right-[12%] top-[52%] h-[15%] w-[38%] rounded-md"
        style={{ backgroundColor: `var(--chat-me, ${theme.me})` }}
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

/** The theme used for all chats, as its name and a tiny picture of it. */
export function ChatThemeNow() {
  const pref = useChatTheme();
  const light = useLightMode();
  const theme = byId(pref.theme);
  const look = chatThemeStyle(pref, light);
  const wall = String(look?.background ?? (light ? theme.light : theme.dark));
  return (
    <>
      <span className="text-xs text-zinc-500 truncate">{theme.label}</span>
      <span aria-hidden className="relative w-10 h-6 shrink-0 rounded-md overflow-hidden ring-1 ring-white/[0.12]">
        <span
          className="absolute inset-0"
          style={{
            background: wall.replace(`${TILE}px ${TILE}px`, '90px 90px'),
            filter: theme.group === 'doodle' && !light ? 'brightness(2)' : undefined,
          }}
        />
        <span
          className="absolute right-1 top-[5px] h-[5px] w-4 rounded-full"
          style={{ backgroundColor: (light && theme.botLight) || theme.bot }}
        />
        <span
          className="absolute right-1 bottom-[5px] h-[5px] w-5 rounded-full"
          style={{ backgroundColor: (light && theme.meLight) || theme.me }}
        />
      </span>
    </>
  );
}

/** A sample chat in the picked theme. On phones only the last messages fit above the themes. */
function Preview({ pref, light }: { pref: ChatThemePref; light: boolean }) {
  const style = chatThemeStyle(pref, light);
  const said = (who: 'them' | 'bot' | 'me', text: string, time: string, extra = false) => (
    <div className={`${extra ? 'hidden md:flex' : 'flex'} flex-col ${who === 'them' ? 'items-start' : 'items-end'}`}>
      <div
        className={`bubble-${who} rounded-[18px] ${who === 'them' ? 'rounded-bl-[6px]' : 'rounded-br-[6px]'} px-3.5 py-2 text-[13.5px] max-w-[78%]`}
      >
        {text}
      </div>
      <span className="chat-meta mt-1 px-1 text-[10px] font-medium text-zinc-500">
        {who === 'bot' && <span className="text-emerald-400/90">Bot </span>}
        {who === 'me' && <span className="text-sky-400">You </span>}
        {time}
      </span>
    </div>
  );
  return (
    <div
      className={`flex-1 min-h-0 overflow-hidden flex flex-col justify-end gap-2 md:gap-3 px-4 py-4 md:px-8 md:py-6 ${style ? 'chat-themed' : ''}`}
      style={style ?? { background: light ? '#ffffff' : '#0f1012' }}
    >
      {said('them', 'Hi! Do you deliver to Pune?', '11:30 AM', true)}
      {said('bot', 'Yes, we deliver across India in 3 to 5 days.', '11:30 AM', true)}
      {said('them', 'Great. Where’s my order? 📦', '11:32 AM')}
      {said('bot', 'Thanks for waiting, a teammate is on it.', '11:32 AM')}
      {said('me', 'It’s on the way and arrives tomorrow.', '11:33 AM')}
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
      <div className="grid grid-cols-3 md:grid-cols-2 gap-2.5 md:gap-3">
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
        className="relative w-full sm:max-w-[640px] md:max-w-[1000px] h-[92dvh] sm:h-[86vh] md:max-h-[760px] flex flex-col rounded-t-[22px] sm:rounded-[22px] overflow-hidden bg-[#1c1c1f] border border-white/[0.09] shadow-[0_24px_80px_rgba(0,0,0,0.6)] transition-[opacity,transform] motion-reduce:transition-none"
        style={{
          opacity: shown ? 1 : 0,
          transform: shown ? 'none' : 'translateY(12px) scale(0.97)',
          transitionDuration: shown ? '320ms' : '200ms',
          transitionTimingFunction: shown ? ease : 'ease-in',
        }}
      >
        <div className="shrink-0 flex items-center justify-between gap-3 px-5 pt-4 pb-3 border-b border-white/[0.06]">
          <div className="min-w-0">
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
              className="apple-press inline-flex items-center gap-1.5 h-8 px-3 rounded-full whitespace-nowrap text-[12px] font-medium text-zinc-200 border border-white/[0.1] hover:bg-white/[0.06] transition-colors disabled:opacity-40 disabled:pointer-events-none"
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

        {/* Themes on the left, the live chat beside them; on phones the chat stays on top. */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row-reverse">
        <div className="shrink-0 h-[272px] md:h-auto md:flex-1 md:min-w-0 flex flex-col" data-testid="theme-preview">
          <Preview pref={pref} light={light} />
          <label className="shrink-0 flex items-center gap-3 px-5 py-3 text-[12.5px] text-zinc-300 border-y md:border-b-0 border-white/[0.06]">
            <span className="shrink-0">Dim wallpaper</span>
            <input
              type="range"
              min={0}
              max={80}
              step={5}
              value={Math.round(pref.dim * 100)}
              onChange={(e) => void apply({ theme: pref.theme, dim: Number(e.target.value) / 100 })}
              className="flex-1 accent-[#0a84ff]"
              aria-label="Dim wallpaper"
            />
            <span className="w-9 text-right tabular-nums text-zinc-500">{Math.round(pref.dim * 100)}%</span>
          </label>
        </div>
        <div ref={scrollRef} data-lenis-prevent className="flex-1 md:flex-none md:w-[348px] min-h-0 overflow-y-auto no-scrollbar relative overscroll-contain md:border-r border-white/[0.06]">
          <div ref={scrollInnerRef} className="p-5 space-y-5">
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
          {section('Doodles', 'doodle')}
          {section('Plain colours', 'plain')}
          {section('Soft blends', 'gradient')}

          <div className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Your picture</div>
            <div className="grid grid-cols-3 md:grid-cols-2 gap-2.5 md:gap-3">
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
