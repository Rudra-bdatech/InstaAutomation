import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Search, type LucideIcon } from 'lucide-react';
import { api } from '../api';
import { ChannelDot, type ChannelId } from './ChannelDot';
import { plainPreview } from './FormattedText';
import { avatarTint } from './LiveInbox';
import OverlayScrollbar from './OverlayScrollbar';
import { SearchHints } from './SearchHints';

const SEARCH_HINTS = ['Pages', 'Customers', 'Messages'];

const OPEN_EVENT = 'ha:quick-search';
export const openQuickSearch = () => window.dispatchEvent(new Event(OPEN_EVENT));
export const QUICK_KEYS = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K';

export interface QuickPage {
  id: string;
  label: string;
  /** The page it belongs to, like Settings. */
  group?: string;
  icon: LucideIcon;
  go: () => void;
}

interface Hit {
  subscriber_id: string;
  match: 'message' | 'note' | 'contact';
  snippet: string;
  username: string | null;
  first_name: string | null;
  channel?: ChannelId;
}

const nameOf = (h: Hit) => (h.username ? `@${h.username}` : h.first_name || h.subscriber_id);
const initials = (h: Hit) => {
  const words = (h.first_name || h.username || '?').trim().split(/\s+/);
  return (words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
};
/** The start of any word counts, so "set" finds "General & Setup" but "et" doesn't. */
const startsAWord = (text: string, q: string) =>
  text.toLowerCase().split(/[\s&]+/).some((w, i, all) => all.slice(i).join(' ').startsWith(q));

/** Ctrl + K on any page: type a page or a customer and press Enter to go there. */
export function QuickSearch({
  projectId,
  pages,
  onOpenChat,
}: {
  projectId: number | null;
  pages: QuickPage[];
  onOpenChat: (subscriberId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const cameFrom = useRef<HTMLElement | null>(null);
  const state = useRef({ open: false });
  state.current.open = open && !closing;

  const close = (back = true) => {
    if (!state.current.open) return;
    state.current.open = false;
    setClosing(true);
    if (back) cameFrom.current?.focus({ preventScroll: true });
    window.setTimeout(() => {
      setOpen(false);
      setClosing(false);
    }, 140);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const show = () => {
      // Not on top of another window that waits for an answer.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      cameFrom.current = document.activeElement as HTMLElement | null;
      setClosing(false);
      setOpen(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      if (state.current.open) closeRef.current();
      else show();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_EVENT, show);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_EVENT, show);
    };
  }, []);

  if (!open) return null;
  return createPortal(
    <Panel
      key={projectId ?? 0}
      pages={pages}
      closing={closing}
      onClose={() => close()}
      onPage={(p) => {
        close(false);
        p.go();
      }}
      onChat={(id) => {
        close(false);
        onOpenChat(id);
      }}
    />,
    document.body,
  );
}

function Panel({
  pages,
  closing,
  onClose,
  onPage,
  onChat,
}: {
  pages: QuickPage[];
  closing: boolean;
  onClose: () => void;
  onPage: (p: QuickPage) => void;
  onChat: (subscriberId: string) => void;
}) {
  const [text, setText] = useState('');
  const [hits, setHits] = useState<{ q: string; list: Hit[] }>({ q: '', list: [] });
  const [at, setAt] = useState(0);
  const [height, setHeight] = useState<number | undefined>();
  const listRef = useRef<HTMLDivElement | null>(null);
  const insideRef = useRef<HTMLDivElement | null>(null);
  const q = text.trim().toLowerCase();
  const waiting = q.length >= 2 && hits.q !== q;

  useEffect(() => {
    if (q.length < 2) {
      setHits({ q: '', list: [] });
      return;
    }
    let stale = false;
    const timer = window.setTimeout(() => {
      void api(`/api/inbox/search?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => [])
        .then((list: Hit[]) => {
          if (stale) return;
          // Someone's name first, then what was said.
          const named = (h: Hit) => Number(startsAWord(`${h.first_name ?? ''} ${h.username ?? ''}`, q));
          setHits({ q, list: [...list].sort((a, b) => named(b) - named(a)).slice(0, 8) });
        });
    }, 180);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [q]);

  const foundPages = useMemo(
    () => (q ? pages.filter((p) => startsAWord(p.label, q) || (p.group && startsAWord(p.group, q))) : pages),
    // The pages only change with the role or project, and this window is open for a moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q],
  );
  const chats = q.length >= 2 ? hits.list : [];
  const total = foundPages.length + chats.length;
  const active = Math.min(at, Math.max(0, total - 1));

  // The card grows and shrinks smoothly as results come and go.
  useLayoutEffect(() => {
    const el = insideRef.current;
    if (!el) return;
    const fit = () => setHeight(el.offsetHeight);
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, q]);

  const pick = (i: number) => {
    if (i < foundPages.length) onPage(foundPages[i]);
    else if (chats[i - foundPages.length]) onChat(chats[i - foundPages.length].subscriber_id);
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      // Still looking for this word: don't open what belonged to the last one.
      if (total && !(waiting && active >= foundPages.length)) pick(active);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (total) setAt((active + (e.key === 'ArrowDown' ? 1 : total - 1)) % total);
    } else if (e.key !== 'Tab') return;
    e.preventDefault();
    e.stopPropagation();
  };
  const row = (i: number) => ({
    id: `quick-${i}`,
    role: 'option',
    'aria-selected': i === active,
    onPointerMove: () => i !== active && setAt(i),
    onClick: () => pick(i),
    className: 'quick-row',
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quick search"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={onKeyDown}
      className={`quick-back ${closing ? 'quick-back-out' : ''}`}
    >
      <div className="quick-card">
        <div className="flex items-center gap-3 px-4 h-[52px]">
          <Search className="w-[18px] h-[18px] shrink-0 text-zinc-500" />
          <span className="relative flex-1 min-w-0 h-full flex">
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="quick-list"
            aria-activedescendant={total ? `quick-${active}` : undefined}
            aria-label="Search pages and customers"
            spellCheck={false}
            autoComplete="off"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setAt(0);
            }}
            className="flex-1 min-w-0 h-full bg-transparent text-base text-white focus:outline-none"
          />
          {!text && <SearchHints words={SEARCH_HINTS} opensReady className="left-0 text-base" />}
          </span>
          {waiting && <Loader2 className="quick-wait w-4 h-4 shrink-0 animate-spin text-zinc-500" />}
        </div>
        <div
          ref={listRef}
          data-lenis-prevent
          className="quick-list no-scrollbar relative"
          style={{ height: height === undefined ? undefined : Math.min(height, 380) }}
        >
          <div ref={insideRef} id="quick-list" role="listbox" aria-label="Results" className="px-2 pt-1 pb-2">
            {foundPages.length > 0 && <div className="quick-title">Pages</div>}
            {foundPages.map((p, i) => (
              <div key={p.id} {...row(i)}>
                <span className="w-7 h-7 shrink-0 flex items-center justify-center text-zinc-400">
                  <p.icon className="w-[17px] h-[17px]" />
                </span>
                <span className="truncate text-[14px] text-zinc-100">{p.label}</span>
                {p.group && <span className="ml-auto shrink-0 text-[12px] text-zinc-500">{p.group}</span>}
              </div>
            ))}
            {chats.length > 0 && <div className="quick-title">Customers and chats</div>}
            {chats.map((h, n) => (
              <div key={h.subscriber_id} {...row(foundPages.length + n)}>
                <span className={`relative w-7 h-7 shrink-0 rounded-full border flex items-center justify-center text-[10.5px] font-semibold ${avatarTint(h.subscriber_id)}`}>
                  {initials(h)}
                  <ChannelDot channel={h.channel ?? 'web'} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[14px] leading-[18px] text-zinc-100">{nameOf(h)}</span>
                  <span className="block truncate text-[12px] leading-[16px] text-zinc-500">
                    {plainPreview(h.snippet).replace(/\*\*/g, '')}
                  </span>
                </span>
              </div>
            ))}
            {total === 0 && (
              <div className="py-9 text-center text-[13px] text-zinc-500">
                {waiting ? 'Searching…' : `Nothing matches “${text.trim()}”`}
              </div>
            )}
          </div>
          <OverlayScrollbar />
        </div>
        <div className="quick-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>Enter</kbd> to open
          </span>
          <span>
            <kbd>Esc</kbd> to close
          </span>
        </div>
      </div>
    </div>
  );
}
