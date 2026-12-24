import { useEffect, useLayoutEffect, useRef, useState } from 'react';

type Box = { x: number; y: number; w: number; h: number };

const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

/**
 * iOS segmented-control thumb for pill tab bars whose options have different widths.
 *
 * Put it as the first child of a `relative` bar, and mark the chosen option with
 * `data-active="true"` (options need `relative z-10` so their text sits above it). The thumb
 * glides to the chosen option, matching its width, instead of the highlight jumping.
 */
export function SlidingPill({ activeKey, className = '' }: { activeKey: unknown; className?: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  // No slide on first paint: the thumb starts under the chosen option.
  const [animate, setAnimate] = useState(false);

  useLayoutEffect(() => {
    const bar = ref.current?.parentElement;
    if (!bar) return;
    const measure = () => {
      const active = bar.querySelector<HTMLElement>(':scope > [data-active="true"]');
      if (!active) {
        setBox(null);
        return;
      }
      // Exact (sub-pixel) position inside the bar's padding box. offsetLeft/offsetWidth round to
      // whole pixels, which leaves the thumb visibly off-centre on 125% / 150% display scaling.
      const a = active.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      // clientLeft/clientTop round too, so read the exact border widths.
      const cs = getComputedStyle(bar);
      // A pressed button is drawn a little smaller for a moment: use its real size instead.
      const own = getComputedStyle(active);
      const w = parseFloat(own.width) || a.width;
      const h = parseFloat(own.height) || a.height;
      const next = {
        x: a.left + (a.width - w) / 2 - b.left - parseFloat(cs.borderLeftWidth) + bar.scrollLeft,
        y: a.top + (a.height - h) / 2 - b.top - parseFloat(cs.borderTopWidth) + bar.scrollTop,
        w,
        h,
      };
      setBox((b) => (b && b.x === next.x && b.y === next.y && b.w === next.w && b.h === next.h ? b : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bar);
    for (const child of Array.from(bar.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [activeKey]);

  useEffect(() => {
    if (!box || animate) return;
    const raf = requestAnimationFrame(() => setAnimate(true));
    return () => cancelAnimationFrame(raf);
  }, [box, animate]);

  const reduce = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return (
    <span
      ref={ref}
      aria-hidden="true"
      className={`pointer-events-none absolute left-0 top-0 rounded-full ${box ? '' : 'opacity-0'} ${className}`}
      style={{
        width: box?.w ?? 0,
        height: box?.h ?? 0,
        transform: `translate3d(${box?.x ?? 0}px, ${box?.y ?? 0}px, 0)`,
        transition:
          animate && !reduce
            ? `transform 380ms ${EASE}, width 380ms ${EASE}, height 380ms ${EASE}, opacity 200ms ease`
            : 'none',
      }}
    />
  );
}
