import { flushSync } from 'react-dom';
import { api, getProjectId } from './api';

/**
 * The iPhone "zoom" between a contact's row and their open chat: the row grows into the chat
 * while the photo and name fly to the header, and going back plays it in reverse.
 *
 * Uses the browser's View Transitions (what moves where is in index.css, "zoom"). Browsers
 * without it, and people who ask for less motion, simply switch pages.
 */

/** The most the click may wait for the chat's messages, so they're there as it opens. */
const WAIT_MS = 120;
const ROW = 'zoom-row';

let preload: { key: string; at: number; data: Promise<unknown> } | null = null;
const keyOf = (id: string) => `${getProjectId()}:${id}`;

/** Start loading a chat as the row is pressed. Not yet "seen": the Inbox does that on opening. */
export function preloadChat(id: string) {
  const data = api(`/api/inbox/threads/${id}?limit=100&seen=false`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  preload = { key: keyOf(id), at: Date.now(), data };
}

/** The chat being preloaded, once, if it is this one and only just asked for. */
export function takePreloadedChat(id: string): Promise<unknown> | null {
  const p = preload;
  preload = null;
  return p && p.key === keyOf(id) && Date.now() - p.at < 3000 ? p.data : null;
}

const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-contact-id="${CSS.escape(id)}"]`);

const page = () => document.querySelector<HTMLElement>('[data-vt="page"]');

let latest: ViewTransition | null = null;
let leftAt = 0; // how far the list was scrolled when a contact was opened

function run(direction: 'open' | 'back', update: () => void | Promise<void>, instant: () => void) {
  if (!document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    instant();
    return;
  }
  const root = document.documentElement;
  root.dataset.zoom = direction;
  const transition = document.startViewTransition(update);
  latest = transition;
  transition.ready.catch(() => undefined); // skipped (a newer one started, or the tab is hidden)
  void transition.finished
    .catch(() => undefined)
    .then(() => {
      if (latest !== transition) return;
      delete root.dataset.zoom;
      document.querySelectorAll(`.${ROW}`).forEach((el) => el.classList.remove(ROW));
    });
}

export function zoomIntoChat(contactId: string, show: () => void) {
  document.querySelectorAll(`.${ROW}`).forEach((el) => el.classList.remove(ROW));
  rowOf(contactId)?.classList.add(ROW);
  leftAt = page()?.scrollTop ?? 0;
  run(
    'open',
    async () => {
      flushSync(show);
      const until = performance.now() + WAIT_MS;
      while (performance.now() < until && !document.querySelector('[data-vt="chat"][data-loaded="true"]')) {
        await new Promise((r) => window.setTimeout(r, 10));
      }
    },
    show,
  );
}

export function zoomBackToContact(contactId: string | null, show: () => void) {
  const land = () => {
    const row = contactId ? rowOf(contactId) : null;
    const list = page();
    if (row && list) {
      list.scrollTop = leftAt;
      const [r, l] = [row.getBoundingClientRect(), list.getBoundingClientRect()];
      if (r.top < l.top || r.bottom > l.bottom) row.scrollIntoView({ block: 'center' });
    }
    return row;
  };
  run(
    'back',
    () => {
      flushSync(show);
      land()?.classList.add(ROW);
    },
    () => {
      flushSync(show);
      land();
    },
  );
}
