import { useEffect, useRef, useState } from 'react';

type ElRef = { readonly current: HTMLElement | null };

/**
 * A thin macOS-style scrollbar against the card's right edge. It floats over the content instead
 * of taking its own strip, so the content never gets narrower when the list grows long enough to
 * scroll (for example when a group is unfolded). Shows while scrolling or hovering, then fades.
 *
 * Put it inside the scroll area (which needs `relative` and `no-scrollbar` to hide the real bar).
 * Without `scrollRef` it uses the element it sits in.
 */
export default function OverlayScrollbar({
  scrollRef,
  as: Tag = 'div',
  topInset = 10,
  bottomInset = 10,
}: {
  scrollRef?: ElRef;
  /** `li` inside a list, `span` inside a <pre>, so the HTML stays valid. */
  as?: 'div' | 'li' | 'span';
  /** Gap above the bar: 0 when the scroll area starts under a header line, so the bar meets it. */
  topInset?: number;
  /** Gap below the bar, keeping it clear of the card's rounded bottom corner. */
  bottomInset?: number;
}) {
  const thumbRef = useRef<HTMLElement | null>(null);
  const [scrolling, setScrolling] = useState(false);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    const thumb = thumbRef.current;
    const el = scrollRef?.current ?? thumb?.parentElement;
    if (!el || !thumb) return;
    const place = () => {
      const { scrollTop, scrollHeight, clientHeight } = el;
      const scrollable = scrollHeight - clientHeight;
      if (scrollable <= 1) {
        thumb.style.display = 'none';
        return;
      }
      const track = clientHeight - topInset - bottomInset;
      const size = Math.max(28, (track * clientHeight) / scrollHeight);
      const offset = (scrollTop / scrollable) * (track - size);
      thumb.style.display = 'block';
      thumb.style.height = `${size}px`;
      // It lives inside the scroll area, so it moves with the content: add scrollTop back.
      thumb.style.transform = `translateY(${scrollTop + topInset + offset}px)`;
    };
    let hideTimer: number | undefined;
    const onScroll = () => {
      place();
      setScrolling(true);
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => setScrolling(false), 900);
    };
    const enter = () => {
      place();
      setHovered(true);
    };
    const leave = () => setHovered(false);
    place();
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('mouseenter', enter);
    el.addEventListener('mouseleave', leave);
    // Content opening or closing (folded groups) changes the scroll height.
    const ro = new ResizeObserver(place);
    // Never the bar itself: placing it would report a change, placing it again, on every frame.
    const watch = () => Array.from(el.children).forEach((c) => c !== thumb && ro.observe(c));
    ro.observe(el);
    watch();
    const mo = new MutationObserver(() => {
      watch();
      place();
    });
    mo.observe(el, { childList: true });
    return () => {
      window.clearTimeout(hideTimer);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('mouseenter', enter);
      el.removeEventListener('mouseleave', leave);
      ro.disconnect();
      mo.disconnect();
    };
  }, [scrollRef, topInset, bottomInset]);

  return (
    <Tag
      ref={(el: HTMLElement | null) => {
        thumbRef.current = el;
      }}
      aria-hidden
      className={`overlay-bar pointer-events-none absolute top-0 right-0 z-20 w-[2px] rounded-full bg-zinc-400/40 transition-opacity duration-300 ${
        scrolling || hovered ? 'opacity-100' : 'opacity-0'
      }`}
      style={{ display: 'none', listStyle: 'none' }}
    />
  );
}
