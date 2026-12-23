import { useEffect, useRef } from 'react';

/** Classes for a bar of options that stays on one line on phones and is swiped sideways. */
export const SWIPE_ROW = 'max-md:flex-nowrap max-md:overflow-x-auto max-md:overscroll-x-contain no-scrollbar';

/**
 * Brings the chosen option (`data-active="true"`) of a sideways-swiped bar into view.
 * Only the bar moves, never the page.
 */
export function useShowActive<T extends HTMLElement>(activeKey: unknown) {
  const ref = useRef<T | null>(null);
  const first = useRef(true);
  useEffect(() => {
    const bar = ref.current;
    const active = bar?.querySelector<HTMLElement>('[data-active="true"]');
    if (!bar || !active || bar.scrollWidth <= bar.clientWidth) return;
    const a = active.getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    const still = first.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    first.current = false;
    bar.scrollTo({
      left: bar.scrollLeft + a.left - b.left - (b.width - a.width) / 2,
      behavior: still ? 'auto' : 'smooth',
    });
  }, [activeKey]);
  return ref;
}
