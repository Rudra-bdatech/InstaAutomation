import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Check, X } from 'lucide-react';
import OverlayScrollbar from './OverlayScrollbar';

/** Opening waits at most this long for a photo in the sheet. */
const PHOTO_WAIT_MS = 90;

interface MobileBottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** The sheet's name for screen readers, when it has no title. */
  label?: string;
  /** Shown at the top instead of a title. Like the title, it can be pulled down to close. */
  header?: ReactNode;
  /** Decoration behind the top of the sheet. */
  behind?: ReactNode;
  children: ReactNode;
}

/**
 * Apple-style bottom sheet for mobile viewports: slides up smoothly from the
 * bottom edge with a dimmed backdrop and slides back down on dismiss. Its top can be pulled
 * down to close it, like on an iPhone.
 */
export function MobileBottomSheet({ open, onClose, title, label, header, behind, children }: MobileBottomSheetProps) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  /** How far the sheet is pulled down right now; null while nobody is pulling. */
  const [pulled, setPulled] = useState<number | null>(null);
  const pull = useRef({ y: 0, at: 0 });

  const startPull = (e: PointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pull.current = { y: e.clientY, at: performance.now() };
    setPulled(0);
  };
  const movePull = (e: PointerEvent<HTMLElement>) => {
    if (pulled !== null) setPulled(Math.max(0, e.clientY - pull.current.y));
  };
  const endPull = (e: PointerEvent<HTMLElement>) => {
    if (pulled === null) return;
    const far = Math.max(0, e.clientY - pull.current.y);
    const speed = far / Math.max(1, performance.now() - pull.current.at); // px per ms
    setPulled(null);
    if (e.type === 'pointerup' && (far > 110 || (far > 24 && speed > 0.5))) onClose();
  };
  const pullable = { onPointerDown: startPull, onPointerMove: movePull, onPointerUp: endPull, onPointerCancel: endPull };

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    setShown(false);
    const timer = window.setTimeout(() => setMounted(false), 320);
    return () => window.clearTimeout(timer);
  }, [open]);

  // A phone doesn't draw what is below its screen. A sheet that waits there is drawn while it
  // slides up, and the phone skips those frames: it seems to just appear. So it is first drawn
  // in its place, unseen, and then slides in from below.
  const sheet = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = sheet.current;
    if (!open || !mounted || !el) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Opened again while it was sliding away: it turns round from where it is.
    const fresh = !calm && el.getBoundingClientRect().top >= window.innerHeight - 1;
    const clear = () => {
      el.style.opacity = '';
      el.style.translate = '';
      el.style.transitionDuration = '';
    };
    if (fresh) {
      el.style.transitionDuration = '0ms';
      el.style.translate = '0 0';
      el.style.opacity = '0.01';
    }
    let stopped = false;
    const frame = () => new Promise<void>((done) => window.requestAnimationFrame(() => done()));
    const start = async () => {
      if (fresh) {
        const photos = [...el.querySelectorAll('img')].map((img) => img.decode().catch(() => undefined));
        if (photos.length) await Promise.race([Promise.all(photos), new Promise((done) => window.setTimeout(done, PHOTO_WAIT_MS))]);
      }
      await frame();
      await frame();
      if (stopped) return;
      if (fresh) {
        el.style.translate = '0 100%';
        el.style.opacity = '';
        void el.offsetHeight;
      }
      flushSync(() => setShown(true));
      if (fresh) clear(); // from here the classes move it up
    };
    void start();
    return () => {
      stopped = true;
      if (fresh) clear();
    };
  }, [open, mounted]);

  useEffect(() => {
    if (!mounted) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mounted, onClose]);

  // iPhones draw the keyboard over the page: keep the sheet just above it.
  const [keyboard, setKeyboard] = useState(0);
  useEffect(() => {
    const view = window.visualViewport;
    if (!mounted || !view) return;
    const measure = () => {
      const covered = window.innerHeight - view.height - view.offsetTop;
      setKeyboard(view.scale === 1 && covered > 80 ? Math.round(covered) : 0);
    };
    measure();
    view.addEventListener('resize', measure);
    view.addEventListener('scroll', measure);
    return () => {
      view.removeEventListener('resize', measure);
      view.removeEventListener('scroll', measure);
    };
  }, [mounted]);

  if (!mounted || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-end justify-center md:hidden">
      <div
        aria-hidden="true"
        onClick={open ? onClose : undefined}
        className={`fixed inset-0 bg-black/60 transition-opacity ease-out ${
          shown ? 'opacity-100 duration-[420ms]' : 'opacity-0 duration-300'
        }`}
      />
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-label={title || label || 'Menu'}
        style={{
          paddingBottom: 'max(1rem, env(safe-area-inset-bottom))',
          ...(keyboard ? { marginBottom: keyboard, maxHeight: `calc(96dvh - ${keyboard}px)` } : {}),
          // Opening starts softly and takes a little longer: with a fast start most of the way was
          // gone in the first frames, which a phone drops while it draws the sheet.
          transitionTimingFunction: shown ? 'cubic-bezier(0.36, 0.36, 0.1, 1)' : 'cubic-bezier(0.32, 0.72, 0, 1)',
          ...(pulled ? { translate: `0 ${pulled}px`, transitionDuration: '0ms' } : {}),
        }}
        className={`relative z-10 w-full max-h-[82dvh] sheet-top flex flex-col rounded-t-[26px] border-t border-white/[0.12] bg-[#16171b] shadow-2xl transition-[translate] will-change-[translate] motion-reduce:transition-opacity motion-reduce:duration-100 motion-reduce:translate-y-0 ${
          shown ? 'translate-y-0 opacity-100 duration-[420ms]' : 'translate-y-full duration-300 motion-reduce:opacity-0'
        } ${
          // Sliding away: a second tap lands on the dimmed page, not on a button again.
          open ? '' : 'pointer-events-none'
        }`}
      >
        {behind}
        <div {...pullable} className="relative flex flex-col items-center pt-2.5 pb-2 shrink-0 touch-none">
          <span className="w-9 h-[5px] rounded-full bg-zinc-400/50" />
        </div>
        {header && (
          <div {...pullable} className="shrink-0 touch-none select-none">
            {header}
          </div>
        )}
        {title && (
          <div {...pullable} className="flex items-center justify-between px-4 pb-2.5 pt-1 border-b border-white/[0.07] shrink-0 touch-none select-none">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              {title}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="w-7 h-7 rounded-full bg-white/[0.08] hover:bg-white/[0.14] flex items-center justify-center text-zinc-300"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <div className="overflow-y-auto no-scrollbar relative overscroll-contain px-2 py-2">{children}<OverlayScrollbar />
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** A rounded group of rows inside a sheet, like in the iPhone settings. */
export function SheetGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div>
      {title && <div className="px-4 pb-1.5 text-[12px] text-zinc-500">{title}</div>}
      <div className="rounded-[14px] overflow-hidden bg-white/[0.06] divide-y divide-white/[0.07]">{children}</div>
    </div>
  );
}

export function SheetRow({
  icon,
  label,
  detail,
  disabled,
  active,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  detail?: string;
  disabled?: boolean;
  /** In a list to choose from: this row is the current choice. */
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-current={active || undefined}
      onClick={onClick}
      className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[16px] text-zinc-100 active:bg-white/[0.08] disabled:opacity-50 transition-colors"
    >
      <span className="shrink-0">{icon}</span>
      <span className="flex-1 min-w-0 truncate">{label}</span>
      {detail && <span className="shrink-0 text-[13px] tabular-nums text-zinc-500">{detail}</span>}
      {active && <Check className="w-[18px] h-[18px] shrink-0 text-sky-400" />}
    </button>
  );
}
