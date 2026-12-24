import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { spring } from './springs';

/**
 * How reports move: bars grow one after another, big numbers count up, and picking other dates
 * lets every bar glide from where it was to where it belongs now.
 *
 * The page always holds the final result; this only draws the way there. With less motion asked
 * for, or the tab in the background, the result is simply shown.
 */

const GROW_MS = 460;
const GLIDE_MS = 400;
const COUNT_MS = 520;
/** The last bar starts this long after the first, however many there are. */
const WAVE_MS = 200;

const still = () => document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Runs `start` now if the element is on screen, or else just before it is scrolled to. */
function whenSeen(el: Element, start: () => void): () => void {
  const r = el.getBoundingClientRect();
  if ((r.top < window.innerHeight && r.bottom > 0) || !('IntersectionObserver' in window)) {
    start();
    return () => {};
  }
  const watch = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      watch.disconnect();
      if (!still()) start();
    },
    { rootMargin: '24px' },
  );
  watch.observe(el);
  return () => watch.disconnect();
}

/** A number that counts to its value. `format` gets the number on the way, and the value itself. */
export function Rolling({ value, format = (v) => String(Math.round(v)) }: { value: number; format?: (v: number, to: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  const latest = useRef(format);
  latest.current = format;

  useLayoutEffect(() => {
    const text = ref.current?.firstChild;
    const from = shown.current;
    if (!ref.current || !text || from === value || still()) {
      shown.current = value;
      return;
    }
    let frame = 0;
    const stopWaiting = whenSeen(ref.current, () => {
      const began = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - began) / COUNT_MS));
        shown.current = t === 1 ? value : from + (value - from) * (1 - (1 - t) ** 4);
        const next = latest.current(shown.current, value);
        if (text.nodeValue !== next) text.nodeValue = next;
        if (t < 1) frame = requestAnimationFrame(step);
      };
      step(began);
    });
    return () => {
      stopWaiting();
      cancelAnimationFrame(frame);
    };
  }, [value]);

  return <span ref={ref}>{format(value, value)}</span>;
}

/** The filled part of a horizontal bar. `order` staggers bars that stand under each other. */
export function Meter({ percent, order = 0, className }: { percent: number; order?: number; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef<number | null>(null);
  const running = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const first = shown.current === null;
    let from = shown.current ?? 0;
    // Changed again halfway: go on from where it is.
    if (running.current?.playState === 'running' && el.parentElement) {
      from = (el.getBoundingClientRect().width / Math.max(1, el.parentElement.getBoundingClientRect().width)) * 100;
    }
    running.current?.cancel();
    shown.current = percent;
    if (from === percent || still()) return;
    return whenSeen(el, () => {
      running.current = el.animate(
        { width: [`${from}%`, `${percent}%`] },
        { duration: first ? GROW_MS : GLIDE_MS, delay: first ? order * 30 : 0, easing: spring('glide'), fill: 'backwards' },
      );
    });
    // `order` only matters the first time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [percent]);

  return <span ref={ref} className={`block h-full rounded-full ${className}`} style={{ width: `${percent}%` }} />;
}

interface Spot {
  el: HTMLElement;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Stacked colours: where each starts and how tall it is, as parts of the bar. */
  parts: Map<string, [number, number]>;
}

/** Where every bar is drawn at this moment, also halfway through a move. */
function look(box: HTMLElement): Map<string, Spot> {
  const home = box.getBoundingClientRect();
  const spots = new Map<string, Spot>();
  box.querySelectorAll<HTMLElement>('[data-bar]').forEach((el) => {
    const r = el.getBoundingClientRect();
    const parts = new Map<string, [number, number]>();
    el.querySelectorAll<HTMLElement>('[data-part]').forEach((part) => {
      const p = part.getBoundingClientRect();
      if (r.height > 0) parts.set(part.dataset.part!, [(p.top - r.top) / r.height, p.height / r.height]);
    });
    spots.set(el.dataset.bar!, { el, left: r.left - home.left, top: r.top - home.top, width: r.width, height: r.height, parts });
  });
  return spots;
}

function growBars(bars: HTMLElement[]) {
  bars.forEach((el, i) => {
    el.animate(
      { transform: ['scaleY(0)', 'none'], transformOrigin: ['bottom', 'bottom'] },
      { duration: GROW_MS, delay: (i / Math.max(1, bars.length - 1)) * WAVE_MS, easing: spring('glide'), fill: 'backwards' },
    );
  });
}

function glideBars(box: HTMLElement, before: Map<string, Spot>) {
  box.querySelectorAll('[data-leaving]').forEach((el) => el.remove());
  box.querySelectorAll('[data-bar], [data-part]').forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
  const after = look(box);
  const fresh: HTMLElement[] = [];

  after.forEach((now, key) => {
    const was = before.get(key);
    if (!was || !was.width || !now.width || !now.height) {
      fresh.push(now.el);
      return;
    }
    const dx = was.left - now.left;
    const dy = was.top - now.top;
    const sx = was.width / now.width;
    const sy = was.height / now.height;
    if (Math.abs(dx) + Math.abs(dy) > 0.5 || Math.abs(sx - 1) + Math.abs(sy - 1) > 0.01) {
      now.el.animate(
        { transform: [`translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, 'none'], transformOrigin: ['0 0', '0 0'] },
        { duration: GLIDE_MS, easing: spring('glide') },
      );
    }
    now.el.querySelectorAll<HTMLElement>('[data-part]').forEach((part) => {
      const old = was.parts.get(part.dataset.part!);
      const cur = now.parts.get(part.dataset.part!);
      if (!old || !cur || cur[1] === 0 || Math.abs(old[0] - cur[0]) + Math.abs(old[1] - cur[1]) < 0.01) return;
      part.animate(
        {
          transform: [`translateY(${(old[0] - cur[0]) * now.height}px) scaleY(${old[1] / cur[1]})`, 'none'],
          transformOrigin: ['top', 'top'],
        },
        { duration: GLIDE_MS, easing: spring('glide') },
      );
    });
  });
  growBars(fresh);

  // Days that are no longer shown sink away under the ones that spread out.
  before.forEach((was, key) => {
    if (after.has(key) || !was.width) return;
    const ghost = was.el.cloneNode(true) as HTMLElement;
    ghost.removeAttribute('data-bar');
    ghost.setAttribute('data-leaving', '');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.cssText = `position:absolute;pointer-events:none;left:${was.left}px;top:${was.top}px;width:${was.width}px;height:${was.height}px`;
    box.prepend(ghost);
    ghost.animate(
      { transform: ['none', 'scaleY(0)'], transformOrigin: ['bottom', 'bottom'], opacity: [1, 0.2] },
      { duration: 240, easing: 'ease-in', fill: 'forwards' },
    ).onfinish = () => ghost.remove();
  });
}

/**
 * For a chart of upright bars: put `box` on a `relative` element around them, `data-bar={key}` on
 * each bar and `data-part={name}` on its colours. Call `note` right before showing other numbers.
 */
export function useBars(shown: unknown): { box: RefObject<HTMLDivElement>; note: () => void } {
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<Map<string, Spot> | null>(null);
  const note = useCallback(() => {
    before.current = box.current && !still() ? look(box.current) : null;
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    const was = before.current;
    before.current = null;
    if (!el || !shown || still()) return;
    if (was?.size) {
      glideBars(el, was);
      return;
    }
    return whenSeen(el, () => growBars([...el.querySelectorAll<HTMLElement>('[data-bar]')]));
  }, [shown]);

  return { box, note };
}
