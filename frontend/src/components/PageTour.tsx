import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Compass, X } from 'lucide-react';
import { api } from '../api';

/* First-visit guided tour: dims the page, highlights one element at a time (found by its
   data-tour attribute) and explains it. Seen state is per browser, per page. */

export interface TourStep {
  /** data-tour value of the element to highlight; leave out for a centred card. */
  target?: string;
  title: string;
  body: string;
}

const seenKey = (id: string) => `instaflow:tour:${id}`;
const MARGIN = 12;
const PAD = 6;
const CARD_W = 340;

function seenInBrowser(id: string): boolean {
  try {
    return Boolean(localStorage.getItem(seenKey(id)));
  } catch {
    return false;
  }
}

/* "Seen" is remembered on the person's account, so each tour opens once per person on any
   device (and a teammate on a shared computer still gets theirs). The browser note is only a
   fallback for when the server can't be reached. */
export function useTour(id: string, ready: boolean) {
  const [open, setOpen] = useState(false);
  // Once seen, pages can show a smaller "Take a tour" button.
  const [seen, setSeen] = useState(() => seenInBrowser(id));
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void api('/api/auth/me/tours')
      .then((r) => (r.ok ? (r.json() as Promise<{ seen: string[] }>) : null))
      .catch(() => null)
      .then((data) => {
        if (cancelled) return;
        const done = data ? data.seen.includes(id) : seenInBrowser(id);
        setSeen(done);
        if (!done) setOpen(true);
      });
    return () => {
      cancelled = true;
    };
  }, [id, ready]);
  const close = useCallback(() => {
    setOpen(false);
    setSeen(true);
    try {
      localStorage.setItem(seenKey(id), '1');
    } catch {
      /* storage blocked */
    }
    void api(`/api/auth/me/tours/${encodeURIComponent(id)}`, { method: 'POST' }).catch(() => undefined);
  }, [id]);
  return { open, seen, start: () => setOpen(true), close };
}

export function TourButton({
  onClick,
  compact = false,
  className = '',
}: {
  onClick: () => void;
  compact?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-tour="tour-button"
      aria-label="Take a tour"
      title={compact ? undefined : 'Take a tour'}
      className={`group relative apple-press shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-full text-xs font-medium text-zinc-300 bg-white/[0.06] hover:bg-white/[0.1] hover:text-white ${
        compact ? 'p-1.5' : 'px-3 py-1'
      } ${className}`}
    >
      <Compass size={13} />
      {!compact && 'Take a tour'}
      {compact && (
        <span
          role="tooltip"
          className="pointer-events-none absolute top-full right-0 mt-2 z-50 whitespace-nowrap rounded-lg bg-[#2a2a2e] border border-white/[0.1] px-2 py-1 text-[11px] font-medium text-zinc-100 shadow-lg opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-hover:delay-100 group-focus-visible:opacity-100"
        >
          Take a tour
        </span>
      )}
    </button>
  );
}

function findTarget(step: TourStep | undefined): HTMLElement | null {
  if (!step?.target) return null;
  // The same marker can sit on a desktop and a phone version; use the one on screen.
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${step.target}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}

export function PageTour({ steps, open, onClose }: { steps: TourStep[]; open: boolean; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [cardH, setCardH] = useState(180);
  const [cardEl, setCardEl] = useState<HTMLDivElement | null>(null);

  // Steps whose element isn't on screen (e.g. a button that only shows later) are skipped.
  const shown = steps.filter((s) => !s.target || findTarget(s) !== null);
  const step = shown[Math.min(index, shown.length - 1)];
  const last = index >= shown.length - 1;

  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  const measure = useCallback(() => {
    const el = findTarget(step);
    setRect(el ? el.getBoundingClientRect() : null);
  }, [step]);

  useLayoutEffect(() => {
    if (!open) return;
    const el = findTarget(step);
    if (el) {
      // Tall sections scroll to their top, so their title stays in view.
      const tall = el.getBoundingClientRect().height > window.innerHeight * 0.6;
      el.scrollIntoView({ block: tall ? 'start' : 'center', behavior: 'smooth' });
    }
    measure();
    const t = window.setTimeout(measure, 350);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, step, measure]);

  useLayoutEffect(() => {
    if (cardEl) setCardH(cardEl.getBoundingClientRect().height);
  }, [cardEl, step]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') (last ? onClose() : setIndex((i) => i + 1));
      else if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, last, onClose]);

  if (!open || !step) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(CARD_W, vw - MARGIN * 2);
  let top: number;
  let left: number;
  if (rect) {
    const below = rect.bottom + PAD + 10;
    const above = rect.top - PAD - 10 - cardH;
    const sideTop = Math.min(Math.max(MARGIN, rect.top), vh - cardH - MARGIN);
    const centredLeft = Math.min(Math.max(MARGIN, rect.left + rect.width / 2 - width / 2), vw - width - MARGIN);
    if (below + cardH <= vh - MARGIN) {
      top = below;
      left = centredLeft;
    } else if (above >= MARGIN) {
      top = above;
      left = centredLeft;
    } else if (rect.right + PAD + 12 + width <= vw - MARGIN) {
      // Tall, narrow section (like a side column): put the card beside it.
      top = sideTop;
      left = rect.right + PAD + 12;
    } else if (rect.left - PAD - 12 - width >= MARGIN) {
      top = sideTop;
      left = rect.left - PAD - 12 - width;
    } else {
      // No room anywhere: sit inside the section, just under its title.
      top = Math.min(Math.max(MARGIN, rect.top + 56), vh - cardH - MARGIN);
      left = centredLeft;
    }
  } else {
    top = Math.max(MARGIN, vh / 2 - cardH / 2);
    left = vw / 2 - width / 2;
  }

  return createPortal(
    <div className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-label={step.title}>
      {rect ? (
        <div
          className="fixed rounded-xl ring-2 ring-sky-400/80 transition-all duration-200 pointer-events-none"
          style={{
            top: rect.top - PAD,
            left: rect.left - PAD,
            width: rect.width + PAD * 2,
            height: rect.height + PAD * 2,
            boxShadow: '0 0 0 9999px rgba(0,0,0,0.62)',
          }}
        />
      ) : (
        <div className="fixed inset-0 bg-black/60" />
      )}
      <div
        ref={setCardEl}
        className="tour-card fixed rounded-2xl bg-[#1b1c21] border border-white/[0.1] shadow-2xl p-4 apple-enter"
        style={{ top, left, width }}
      >
        <div className="flex items-start gap-2">
          <p className="flex-1 text-[15px] font-semibold text-white">{step.title}</p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close tour"
            className="-mr-1 -mt-1 p-1 rounded-full text-zinc-500 hover:text-white hover:bg-white/[0.08]"
          >
            <X size={15} />
          </button>
        </div>
        <p className="mt-1.5 text-[13px] leading-relaxed text-zinc-300">{step.body}</p>
        <div className="mt-4 flex items-center gap-2">
          <span className="text-[11px] text-zinc-500 mr-auto">
            {index + 1} of {shown.length}
          </span>
          {index === 0 ? (
            <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-full text-xs text-zinc-400 hover:text-white">
              Skip tour
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setIndex((i) => i - 1)}
              className="px-3 py-1.5 rounded-full text-xs text-zinc-200 bg-white/[0.07] hover:bg-white/[0.12]"
            >
              Back
            </button>
          )}
          <button
            type="button"
            autoFocus
            onClick={() => (last ? onClose() : setIndex((i) => i + 1))}
            className="send-blue px-4 py-1.5 rounded-full text-xs font-medium hover:brightness-110"
          >
            {last ? 'Done' : index === 0 ? 'Show me' : 'Next'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
