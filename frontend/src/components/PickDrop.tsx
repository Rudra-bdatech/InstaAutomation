import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

/**
 * A row of buttons that opens above a list while selecting. It takes no room itself: the parts
 * marked `pick-down` slide down by its height, inside a `pick-clip`. Nothing is laid out again on
 * the way, so it stays smooth however long the list is. The page around both is a `data-pick-page`.
 */
export function PickDrop({ open, className = '', children }: { open: boolean; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef(open);

  useLayoutEffect(() => {
    const el = ref.current;
    const page = el?.closest<HTMLElement>('[data-pick-page]');
    if (!el || !page) return;
    // Its buttons can wrap onto a second line.
    const measure = () => page.style.setProperty('--drop', `${el.offsetHeight}px`);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => {
      seen.disconnect();
      page.style.removeProperty('--drop');
    };
  }, []);

  useEffect(() => {
    const closing = was.current && !open;
    was.current = open;
    const el = ref.current;
    const list = el?.closest('[data-pick-page]')?.querySelector('.pick-clip > .pick-down');
    if (!closing || !el || !list) return;
    // The end of the list had this much room below it, which now goes.
    const end = list.scrollHeight - list.clientHeight - el.offsetHeight;
    if (end > 0 && list.scrollTop > end) list.scrollTo({ top: end, behavior: 'smooth' });
  }, [open]);

  return (
    <div className={`pick-drop ${className}`} data-open={open}>
      <div ref={ref}>{children}</div>
    </div>
  );
}
