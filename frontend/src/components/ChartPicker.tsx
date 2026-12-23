import { useEffect, useState, type ReactNode, type RefObject } from 'react';

/**
 * Read a chart of upright bars: point at a bar, or touch it and slide sideways, and its numbers
 * show in the line under the chart. The other bars step back meanwhile (.bar-picking).
 */
export function ChartPicker({
  box,
  name,
  texts,
  children,
}: {
  /** The element around the bars, each marked `data-bar`. */
  box: RefObject<HTMLDivElement>;
  name: string;
  /** What to say about each bar, from left to right. */
  texts: string[];
  /** The axis, shown while no bar is picked. */
  children: ReactNode;
}) {
  const [at, setAt] = useState<number | null>(null);
  const picked = at !== null && at < texts.length ? at : null;

  useEffect(() => {
    const el = box.current;
    if (!el || texts.length === 0) return;
    const find = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return Math.max(0, Math.min(texts.length - 1, Math.floor(((e.clientX - r.left) / r.width) * texts.length)));
    };
    let down = false;
    const onDown = (e: PointerEvent) => {
      down = true;
      const i = find(e);
      // Touching the picked bar again lets it go.
      setAt((cur) => (cur === i && e.pointerType !== 'mouse' ? null : i));
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' || down) setAt(find(e));
    };
    const onUp = () => {
      down = false;
    };
    const onLeave = (e: PointerEvent) => {
      down = false;
      if (e.pointerType === 'mouse') setAt(null);
    };
    const outside = (e: PointerEvent) => {
      if (!el.contains(e.target as Node)) setAt(null);
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('pointerleave', onLeave);
    document.addEventListener('pointerdown', outside);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('pointerdown', outside);
    };
  }, [box, texts.length]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.classList.add('bar-pick');
    el.classList.toggle('bar-picking', picked !== null);
    el.querySelectorAll('[data-bar]').forEach((bar, i) => bar.toggleAttribute('data-picked', i === picked));
  });

  return (
    <div className="relative mt-2 h-[15px] text-[10px]">
      <div
        className={`absolute inset-0 flex justify-between text-zinc-500 transition-opacity duration-150 ${picked === null ? '' : 'opacity-0'}`}
      >
        {children}
      </div>
      <div
        aria-live="polite"
        aria-label={name}
        className={`absolute inset-0 text-center text-[11px] leading-[15px] tabular-nums whitespace-nowrap text-zinc-200 transition-opacity duration-150 ${picked === null ? 'opacity-0' : ''}`}
      >
        {picked === null ? '' : texts[picked]}
      </div>
    </div>
  );
}
