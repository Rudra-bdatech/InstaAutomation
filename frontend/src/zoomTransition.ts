import { flushSync } from 'react-dom';
import { api, getProjectId, holdAnswersDuring } from './api';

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
let list: { project: number | null; at: number; data: Promise<unknown> } | null = null;
const keyOf = (id: string) => `${getProjectId()}:${id}`;

/** Start loading a chat as the row is pressed. Not yet "seen": the Inbox does that on opening. */
export function preloadChat(id: string) {
  const load = (path: string): Promise<unknown> =>
    api(path)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  const at = Date.now();
  preload = { key: keyOf(id), at, data: load(`/api/inbox/threads/${id}?limit=100&seen=false`) };
  list = { project: getProjectId(), at, data: load('/api/inbox/threads') };
}

/** The Inbox's chat list, asked for along with the chat. */
export function takePreloadedList(): Promise<unknown> | null {
  const l = list;
  list = null;
  return l && l.project === getProjectId() && Date.now() - l.at < 3000 ? l.data : null;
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
  // From the moment the new page is in place (its first load is worth waiting for) until it lands.
  transition.updateCallbackDone.then(() => holdAnswersDuring(transition.finished)).catch(() => undefined);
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
  if (preload?.key !== keyOf(contactId)) preloadChat(contactId); // opened with the keyboard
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
