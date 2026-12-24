import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { keepScroll } from '../reloadMemory';

/** The line is only 2px, so this much counts as being on it; once grown, the whole bar does. */
const ON_LINE_PX = 6;
const ON_BAR_PX = 10;
/** How long it stays after scrolling: with a finger there is no hovering to bring it back. */
const LINGER_MS = 900;
const LINGER_TOUCH_MS = 1600;
const byTouch = () => window.matchMedia('(pointer: coarse)').matches;

/** Lets the browser itself tie an animation to scrolling (Chrome, Edge, Safari 26). */
type ScrollTimelineCtor = new (options: { source: Element; axis: 'block' }) => AnimationTimeline;
const ScrollTimelineOf = (window as unknown as { ScrollTimeline?: ScrollTimelineCtor }).ScrollTimeline;

type ElRef = { readonly current: HTMLElement | null };

/**
 * A thin macOS-style scrollbar against the card's right edge. It floats over the content instead
 * of taking its own strip, so the content never gets narrower when the list grows long enough to
 * scroll (for example when a group is unfolded). Shows while scrolling or hovering, then fades.
 * With a mouse it grows when the pointer is on the line itself, to grab and drag. With a finger it
 * can be grabbed for as long as it shows, a little beside the line too, and grows while held.
 *
 * Put it inside the scroll area (which needs `relative` and `no-scrollbar` to hide the real bar).
 * Without `scrollRef` it uses the element it sits in.
 */
export default function OverlayScrollbar({
  scrollRef,
  as: Tag = 'div',
  topInset = 10,
  bottomInset = 10,
  keep,
  keepFromEnd = false,
}: {
  scrollRef?: ElRef;
  /** `li` inside a list, `span` inside a <pre>, so the HTML stays valid. */
  as?: 'div' | 'li' | 'span';
  /** Gap above the bar: 0 when the scroll area starts under a header line, so the bar meets it. */
  topInset?: number;
  /** Gap below the bar, keeping it clear of the card's rounded bottom corner. */
  bottomInset?: number;
  /** A name for this scroll area: a refresh comes back to the same spot in it. */
  keep?: string;
  /** Measure that spot from the end, for a chat. */
  keepFromEnd?: boolean;
}) {
  const thumbRef = useRef<HTMLElement | null>(null);
  const [scrolling, setScrolling] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [near, setNear] = useState(false);
  /** While dragging: where on the bar it was grabbed. */
  const [grabbedAt, setGrabbedAt] = useState<number | null>(null);
  /** A finger on the bar: where it landed, until it moves. */
  const tapRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const thumb = thumbRef.current;
    const el = scrollRef?.current ?? thumb?.parentElement;
    if (!el || !thumb) return;
    // The browser moves the bar in the same step as the content. Moving it from a scroll event
    // comes a moment later, so the bar slipped along with the content and jumped back.
    let ride: Animation | null = null;
    let rideKey = '';
    const place = () => {
      const { scrollHeight, clientHeight } = el;
      const scrollable = scrollHeight - clientHeight;
      // Phones bounce past the end. Following that would put the bar below the content, which
      // makes the page longer and leaves blank space that grows with every bounce.
      const scrollTop = Math.min(Math.max(0, el.scrollTop), Math.max(0, scrollable));
      if (scrollable <= 1) {
        thumb.style.display = 'none';
        return;
      }
      const track = clientHeight - topInset - bottomInset;
      const size = Math.max(byTouch() ? 40 : 28, (track * clientHeight) / scrollHeight);
      const offset = (scrollTop / scrollable) * (track - size);
      thumb.style.display = 'block';
      thumb.style.height = `${size}px`;
      // It lives inside the scroll area, so it moves with the content: add scrollTop back.
      if (!ScrollTimelineOf) {
        thumb.style.transform = `translateY(${scrollTop + topInset + offset}px)`;
        return;
      }
      const end = scrollable + topInset + track - size;
      const key = `${scrollable}|${end}`;
      if (key === rideKey) return;
      rideKey = key;
      const before = ride;
      ride = thumb.animate(
        { transform: [`translateY(${topInset}px)`, `translateY(${end}px)`] },
        { fill: 'both', timeline: new ScrollTimelineOf({ source: el, axis: 'block' }) },
      );
      before?.cancel();
    };
    let hideTimer: number | undefined;
    let mouse: { x: number; y: number } | null = null;
    let on = false;
    const checkMouse = () => {
      const bar = thumb.getBoundingClientRect();
      on =
        mouse !== null &&
        mouse.x > bar.right - (on ? ON_BAR_PX : ON_LINE_PX) &&
        mouse.x <= bar.right &&
        mouse.y >= bar.top &&
        mouse.y <= bar.bottom;
      setNear(on);
    };
    const onScroll = () => {
      place();
      if (mouse) checkMouse(); // the bar moved, maybe away from the mouse
      setScrolling(true);
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => setScrolling(false), byTouch() ? LINGER_TOUCH_MS : LINGER_MS);
    };
    const enter = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      place();
      setHovered(true);
    };
    const leave = () => {
      setHovered(false);
      mouse = null;
      checkMouse();
    };
    // Pointer, not mouse, events: those keep coming while the bar is being dragged.
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      mouse = { x: e.clientX, y: e.clientY };
      checkMouse();
    };
    // After the content changed: the bar must not count, or it keeps shorter content tall.
    const measure = () => {
      thumb.style.display = 'none';
      place();
    };
    place();
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('pointerenter', enter);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('pointermove', move, { passive: true });
    // Content opening or closing (folded groups) changes the scroll height.
    // While the area or its content is changing size bit by bit, only once that is done: measuring
    // on every frame lays the list out each time.
    let settle: number | undefined;
    let lastGrew = -1000;
    const highs = new WeakMap<Element, number>();
    const ro = new ResizeObserver((changes) => {
      window.clearTimeout(settle);
      const inside = changes.filter((c) => c.target !== el);
      const shorter = inside.some((c) => c.contentRect.height < (highs.get(c.target) ?? 0));
      inside.forEach((c) => highs.set(c.target, c.contentRect.height));
      const now = performance.now();
      const once = inside.length > 0 && now - lastGrew > 100;
      if (inside.length) lastGrew = now;
      if (once) {
        measure();
        return;
      }
      if (shorter) thumb.style.display = 'none'; // it would hold the shrinking content open
      settle = window.setTimeout(measure, 90);
    });
    // Never the bar itself: placing it would report a change, placing it again, on every frame.
    const watch = () => Array.from(el.children).forEach((c) => c !== thumb && ro.observe(c));
    ro.observe(el);
    watch();
    const mo = new MutationObserver(() => {
      watch();
      measure();
    });
    mo.observe(el, { childList: true });
    return () => {
      window.clearTimeout(hideTimer);
      window.clearTimeout(settle);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('pointerenter', enter);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('pointermove', move);
      ro.disconnect();
      mo.disconnect();
      ride?.cancel();
    };
  }, [scrollRef, topInset, bottomInset]);

  useEffect(() => {
    const el = scrollRef?.current ?? thumbRef.current?.parentElement;
    return keep && el ? keepScroll(el, keep, keepFromEnd) : undefined;
  }, [scrollRef, keep, keepFromEnd]);

  const grab = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    tapRef.current = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY } : null;
    e.preventDefault(); // no text selection, and the box being typed in keeps its cursor
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setGrabbedAt(e.clientY - e.currentTarget.getBoundingClientRect().top);
  };
  const drag = (e: ReactPointerEvent<HTMLElement>) => {
    const thumb = thumbRef.current;
    const el = scrollRef?.current ?? thumb?.parentElement;
    if (grabbedAt === null || !el || !thumb) return;
    const tap = tapRef.current;
    if (tap && Math.abs(e.clientY - tap.y) < 4) return;
    tapRef.current = null;
    const room = el.clientHeight - topInset - bottomInset - thumb.offsetHeight;
    if (room <= 0) return;
    const at = e.clientY - grabbedAt - el.getBoundingClientRect().top - el.clientTop - topInset;
    const top = Math.min(1, Math.max(0, at / room)) * (el.scrollHeight - el.clientHeight);
    el.scrollTo({ top, behavior: 'instant' });
  };
  const letGo = () => setGrabbedAt(null);
  const release = () => {
    letGo();
    const tap = tapRef.current;
    tapRef.current = null;
    const thumb = thumbRef.current;
    if (!tap || !thumb) return;
    // Only tapped, not dragged: that was meant for what is under the bar.
    thumb.style.visibility = 'hidden';
    const under = document.elementFromPoint(tap.x, tap.y);
    thumb.style.visibility = '';
    if (under instanceof HTMLElement || under instanceof SVGElement) {
      under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: tap.x, clientY: tap.y }));
    }
  };
  const dragging = grabbedAt !== null;
  const wide = near || dragging;

  return (
    <Tag
      ref={(el: HTMLElement | null) => {
        thumbRef.current = el;
      }}
      aria-hidden
      onPointerDown={grab}
      onPointerMove={drag}
      onPointerUp={release}
      onPointerCancel={letGo}
      onLostPointerCapture={letGo}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      contentEditable={false}
      className={`overlay-bar absolute top-0 right-0 z-20 w-2.5 cursor-default select-none transition-opacity duration-300 ${
        wide ? 'pointer-events-auto' : 'pointer-events-none'
      } pointer-coarse:w-6 pointer-coarse:touch-none ${
        scrolling || dragging ? 'pointer-coarse:pointer-events-auto' : ''
      } ${scrolling || hovered || dragging ? 'opacity-100' : 'opacity-0'}`}
      style={{ display: 'none', listStyle: 'none' }}
    >
      <span
        className={`absolute inset-y-0 rounded-full transition-[width,right,background-color] duration-150 ease-out ${
          wide ? 'right-[2px] w-[7px]' : 'right-0 w-[2px] pointer-coarse:right-[2px] pointer-coarse:w-[3px]'
        } ${dragging ? 'bg-zinc-400/80' : wide ? 'bg-zinc-400/60' : 'bg-zinc-400/40'}`}
      />
    </Tag>
  );
}
