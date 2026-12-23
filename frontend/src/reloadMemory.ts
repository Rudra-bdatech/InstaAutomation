import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { getProjectId } from './api';

/**
 * Refreshing puts you back where you were: how far each part was scrolled, the open chat, the
 * chosen filters. Only for a refresh, and only for the page that was open: going to another page
 * forgets it, so every page you change to starts fresh at its top.
 */

const KEY = 'instaflow.reload';
/** Pages fill in as their answers arrive: how long to keep going back to the same spot. */
const GIVE_UP_MS = 8000;
const SETTLED_MS = 1200;

interface Kept {
  path: string;
  project: number | null;
  scroll: Record<string, number>;
  values: Record<string, unknown>;
}

function read(): Kept | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (!raw || nav?.type !== 'reload') return null;
    const kept = JSON.parse(raw) as Kept;
    return kept.path === window.location.pathname ? kept : null;
  } catch {
    return null; // storage blocked
  }
}

let kept = read();
const mine = () => (kept && kept.project === getProjectId() ? kept : null);

const spots = new Map<string, () => number | null>();
const values = new Map<string, () => unknown>();

/** Another page was opened: it starts fresh. */
export function forgetReload(): void {
  kept = null;
}

window.addEventListener('pagehide', () => {
  const now: Kept = { path: window.location.pathname, project: getProjectId(), scroll: {}, values: {} };
  spots.forEach((at, name) => {
    const top = at();
    if (top !== null) now.scroll[name] = top;
  });
  values.forEach((value, name) => {
    now.values[name] = value();
  });
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(now));
  } catch {
    /* storage blocked: a refresh starts at the top */
  }
});

/** What `name` was before the refresh, if this is still the same page. */
export function keptValue<T>(name: string): T | undefined {
  return mine()?.values[name] as T | undefined;
}

/** Remember a value for a refresh for as long as the returned function isn't called. */
export function keepValue(name: string, value: () => unknown): () => void {
  values.set(name, value);
  return () => {
    if (values.get(name) === value) values.delete(name);
  };
}

/** useState whose value is still there after a refresh. */
export function useKeptState<T>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => keptValue<T>(name) ?? initial);
  useEffect(() => keepValue(name, () => value), [name, value]);
  return [value, setValue];
}

/**
 * Remember how far `el` is scrolled, and go back there after a refresh. A chat is measured from
 * its end (`fromEnd`), and left alone when it was at the end: it opens there by itself.
 */
export function keepScroll(el: HTMLElement, name: string, fromEnd = false): () => void {
  const wanted = mine()?.scroll[name];
  if (kept) delete kept.scroll[name]; // once
  let goingTo = wanted ?? null;
  const top = (spot: number) => (fromEnd ? el.scrollHeight - el.clientHeight - spot : spot);
  const at = () => {
    if (goingTo !== null) return goingTo; // refreshed again before it got there
    const spot = Math.round(fromEnd ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop);
    return spot > (fromEnd ? 80 : 0) ? spot : null;
  };
  spots.set(name, at);

  // The moment someone scrolls or clicks, the page is theirs.
  const letGo = () => {
    goingTo = null;
    ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach((e) => window.removeEventListener(e, letGo));
  };
  if (goingTo !== null) {
    ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach((e) =>
      window.addEventListener(e, letGo, { passive: true }),
    );
    const start = performance.now();
    let height = -1;
    let since = start;
    const step = () => {
      if (goingTo === null || !el.isConnected) return;
      const now = performance.now();
      if (el.scrollHeight !== height) {
        height = el.scrollHeight;
        since = now;
      }
      const to = Math.max(0, top(goingTo));
      if (Math.abs(el.scrollTop - to) > 1) el.scrollTop = to;
      const there = Math.abs(el.scrollTop - to) <= 2;
      if (now - start > GIVE_UP_MS || (there && now - since > SETTLED_MS)) letGo();
      else requestAnimationFrame(step);
    };
    step();
  }
  return () => {
    letGo();
    if (spots.get(name) === at) spots.delete(name);
  };
}
