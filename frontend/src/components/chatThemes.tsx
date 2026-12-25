import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import Lenis from 'lenis';
import { Check, ImagePlus, Loader2, RotateCcw, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { doodle, TILE } from '../doodles';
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

  const ease = 'var(--pop)';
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
                    style={{ transitionTimingFunction: 'var(--pop)' }}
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
