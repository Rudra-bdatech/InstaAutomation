import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import OverlayScrollbar from './OverlayScrollbar';
import { SearchHints } from './SearchHints';

const SEARCH_HINTS = ['Heart', 'Party', 'Thanks', 'Fire'];

/** The same emojis (and search words) as the customer chat widget. */
const EMOJI_CATS: { title: string; items: [string, string][] }[] = [
  {
    title: 'Smileys & Emotion',
    items: [
      ['😀', 'grin smile happy'], ['😃', 'smile happy'], ['😄', 'laugh happy'], ['😁', 'grin teeth'],
      ['😆', 'laugh haha'], ['😅', 'sweat nervous'], ['🤣', 'rofl laugh'], ['😂', 'joy tears laugh'],
      ['🙂', 'smile'], ['🙃', 'upside down'], ['😉', 'wink'], ['😊', 'blush happy'],
      ['😇', 'angel innocent'], ['🥰', 'love hearts'], ['😍', 'heart eyes love'], ['🤩', 'star struck'],
      ['😘', 'kiss love'], ['😋', 'yum'], ['😛', 'tongue'], ['😜', 'wink tongue'],
      ['🤪', 'crazy'], ['🤨', 'skeptical'], ['🧐', 'monocle inspect'], ['🤓', 'nerd glasses'],
      ['😎', 'cool sunglasses'], ['🥳', 'party celebrate'], ['😏', 'smirk'], ['😒', 'unamused'],
      ['😞', 'sad disappointed'], ['😔', 'pensive sad'], ['😟', 'worried'], ['😕', 'confused'],
      ['🙁', 'frown sad'], ['😣', 'persevere'], ['😖', 'confounded'], ['😫', 'tired'],
      ['😩', 'weary'], ['🥺', 'pleading puppy'], ['😢', 'cry sad'], ['😭', 'sob cry'],
      ['😤', 'angry huff'], ['😠', 'angry mad'], ['😡', 'rage angry'], ['🤯', 'mind blown'],
      ['😳', 'flushed surprised'], ['🥵', 'hot'], ['🥶', 'cold'], ['😱', 'scream shocked'],
      ['😨', 'fear'], ['😰', 'anxious'], ['😥', 'relieved sad'], ['😓', 'sweat'],
      ['🤗', 'hug'], ['🤔', 'think hmm'], ['🤭', 'giggle'], ['🤫', 'shh quiet'],
      ['😐', 'neutral'], ['😑', 'expressionless'], ['😶', 'silent'], ['🙄', 'eyeroll'],
      ['😬', 'grimace awkward'], ['😴', 'sleep tired'], ['😷', 'mask sick'], ['🤒', 'sick'],
    ],
  },
  {
    title: 'Hands & People',
    items: [
      ['👍', 'thumbs up yes good ok'], ['👎', 'thumbs down no bad'], ['👏', 'clap bravo'], ['🙌', 'raised hands hooray'],
      ['🤝', 'handshake deal agree'], ['🙏', 'pray thanks please'], ['👋', 'wave hi hello bye'], ['✌️', 'peace victory'],
      ['🤞', 'crossed fingers luck'], ['👌', 'ok perfect'], ['🤏', 'pinch small'], ['👉', 'point right'],
      ['👈', 'point left'], ['👆', 'point up'], ['👇', 'point down'], ['💪', 'strong muscle'],
      ['✍️', 'write'], ['👀', 'eyes look'], ['🧠', 'brain smart'], ['💬', 'speech chat'],
    ],
  },
  {
    title: 'Objects & Symbols',
    items: [
      ['❤️', 'heart love red'], ['🧡', 'orange heart'], ['💛', 'yellow heart'], ['💚', 'green heart'],
      ['💙', 'blue heart'], ['💜', 'purple heart'], ['💔', 'broken heart'], ['🔥', 'fire hot lit'],
      ['✨', 'sparkles magic'], ['⭐', 'star'], ['🌟', 'glowing star'], ['💯', '100 perfect'],
      ['🎉', 'party confetti'], ['🎊', 'celebrate'], ['🎁', 'gift present'], ['🏆', 'trophy win'],
      ['✅', 'check done yes'], ['❌', 'cross no cancel'], ['⚠️', 'warning alert'], ['❓', 'question help'],
      ['💡', 'idea bulb'], ['📌', 'pin'], ['📎', 'clip attach'], ['📄', 'document file'],
      ['📦', 'package box order delivery'], ['🚚', 'truck shipping delivery'], ['💳', 'card payment'], ['💰', 'money bag refund'],
      ['🔒', 'lock security'], ['🔑', 'key'], ['🚀', 'rocket launch'], ['⚡', 'fast lightning'],
    ],
  },
];

/**
 * The first emoji a page draws makes the computer load its emoji font, which froze the panel for a
 * moment as it opened. Drawn once out of sight, in a quiet moment, that is already done.
 */
export function warmEmoji() {
  const warm = () => {
    const pen = document.createElement('canvas').getContext('2d');
    if (!pen) return;
    pen.font = `19px ${getComputedStyle(document.body).fontFamily}`;
    pen.fillText('😀👍❤️', 0, 20);
  };
  if ('requestIdleCallback' in window) window.requestIdleCallback(warm, { timeout: 4000 });
  else setTimeout(warm, 1500);
}

/** A small searchable emoji panel that opens above the reply box. */
export default function EmojiPicker({
  onPick,
  onClose,
  closing = false,
}: {
  onPick: (emoji: string) => void;
  onClose: () => void;
  closing?: boolean;
}) {
  const [q, setQ] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    searchRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (boxRef.current?.contains(t) || t.closest('[data-emoji-toggle]')) return;
      closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  const cats = useMemo(() => {
    const words = q.trim().toLowerCase();
    if (!words) return EMOJI_CATS;
    const hits = EMOJI_CATS.flatMap((c) => c.items).filter(([, k]) => k.includes(words));
    return [{ title: hits.length ? 'Results' : 'No emoji found', items: hits }];
  }, [q]);
  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-label="Emoji"
      className={`${closing ? 'ios-up-exit' : 'ios-up-enter'} absolute bottom-full left-0 mb-2 z-30 w-[300px] max-md:w-full max-w-[calc(100vw-32px)] rounded-[16px] border border-[#2c2c30] bg-[#1a1a1d] shadow-2xl overflow-hidden`}
    >
      <label className="flex items-center gap-2 px-3 py-2 border-b border-white/[0.06] text-zinc-500">
        <Search className="w-3.5 h-3.5" />
        <span className="relative flex-1 min-w-0 flex">
        <input
          ref={searchRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search emoji"
          className="flex-1 min-w-0 bg-transparent outline-none text-[13px] text-zinc-100"
        />
        {!q && <SearchHints words={SEARCH_HINTS} opensReady className="left-0 text-[13px]" />}
        </span>
      </label>
      <div className="max-h-[240px] overflow-y-auto no-scrollbar relative px-2 pb-2 pt-1 space-y-2">
        <OverlayScrollbar />
        {cats.map((c) => (
          <div key={c.title}>
            <div className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">{c.title}</div>
            <div className="grid grid-cols-8 gap-0.5">
              {c.items.map(([emoji, words], i) => (
                <button
                  key={`${emoji}-${i}`}
                  type="button"
                  title={words.split(' ')[0]}
                  onClick={() => onPick(emoji)}
                  className="h-8 rounded-md text-[19px] leading-none hover:bg-white/[0.08] hover:scale-110 transition"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
