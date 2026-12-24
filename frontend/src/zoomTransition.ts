import { flushSync } from 'react-dom';
import { api, getProjectId, holdAnswersDuring } from './api';

/**
 * The iPhone "zoom" between a row (a contact, a ticket, an automation) and what it opens (its chat,
 * or the editor): the row grows into the chat, a contact's photo and name fly to the header, and going back plays it in reverse.
 *
 * A row is marked with data-zoom-id ("c:<chat>", "t:<ticket>" or "f:<automation>"), what flies with data-vt="face"
 * and "name", and the part of the page that scrolls with data-zoom-scroll.
 *
 * Uses the browser's View Transitions (what moves where is in index.css, "zoom"). Browsers
 * without it, and people who ask for less motion, simply switch pages.
 */

/** The most the click may wait for the chat's messages, so they're there as it opens. */
const WAIT_MS = 90;
const ROW = 'zoom-row';

let preload: { key: string; at: number; data: Promise<unknown> } | null = null;
let list: { project: number | null; at: number; data: Promise<unknown> } | null = null;
const keyOf = (id: string) => `${getProjectId()}:${id}`;

/** Start loading a chat as the row is pressed. Not yet "seen": the Inbox does that on opening. */
export function preloadChat(id: string, withList = true) {
  const load = (path: string): Promise<unknown> =>
    api(path)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  const at = Date.now();
  preload = { key: keyOf(id), at, data: load(`/api/inbox/threads/${id}?limit=100&seen=false`) };
  if (withList) list = { project: getProjectId(), at, data: load('/api/inbox/threads') };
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

let flow: { id: number; at: number; data: Promise<unknown> } | null = null;

/** Start loading an automation as its row is pressed. */
export function preloadFlow(id: number) {
  const data = api(`/api/flows/${id}`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  flow = { id, at: Date.now(), data };
}

/** The automation being preloaded, once, if it is this one and only just asked for. */
export function takePreloadedFlow(id: number): Promise<unknown> | null {
  const f = flow;
  flow = null;
  return f && f.id === id && Date.now() - f.at < 3000 ? f.data : null;
}

const rowOf = (rowId: string) => document.querySelector<HTMLElement>(`[data-zoom-id="${CSS.escape(rowId)}"]`);
const scroller = () => document.querySelector<HTMLElement>('[data-zoom-scroll]');

/** Only what the row has flies. A ticket's row has neither, so the chat's stay in the card. */
function markParts(row: HTMLElement | null) {
  const parts = ['face', 'name'].filter((part) => row?.querySelector(`[data-vt="${part}"]`));
  document.documentElement.dataset.zoomParts = parts.join(' ');
}

let comingBack = false;
/** True while a page is being drawn again to land on: it should look as it was left. */
export const isComingBack = () => comingBack;

let latest: ViewTransition | null = null;
/** Once nothing is zooming any more (at once, if nothing is). */
export const zoomLanded = (): Promise<unknown> =>
  document.documentElement.dataset.zoom && latest ? latest.finished.catch(() => undefined) : Promise.resolve();

/** How far down the list that is being landed on was scrolled; null when not coming back. */
export const landingAt = () => (landing ? left.top : null);
let landing = false;

let left = { row: '', top: 0 }; // how far the list was scrolled when a row was opened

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
      delete root.dataset.zoomParts;
      delete root.dataset.zoomTo;
      delete root.dataset.zoomLost;
      document.querySelectorAll(`.${ROW}`).forEach((el) => el.classList.remove(ROW));
    });
}

export function zoomIntoChat(chatId: string, rowId: string, show: () => void) {
  if (preload?.key !== keyOf(chatId)) preloadChat(chatId); // opened with the keyboard
  zoomIntoRow(rowId, show);
}

export function zoomIntoFlow(id: number, show: () => void) {
  if (flow?.id !== id) preloadFlow(id);
  zoomIntoRow(`f:${id}`, show);
}

function zoomIntoRow(rowId: string, show: () => void) {
  document.querySelectorAll(`.${ROW}`).forEach((el) => el.classList.remove(ROW));
  const row = rowOf(rowId);
  row?.classList.add(ROW);
  markParts(row);
  left = { row: rowId, top: scroller()?.scrollTop ?? 0 };
  document.documentElement.dataset.zoomTo = rowId.startsWith('f:') ? 'editor' : 'chat';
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

export function zoomBackToRow(chatId: string | null, rowId: string, show: () => void) {
  // Another chat was picked in the Inbox meanwhile: land on that person, if the page lists people.
  const current = document.querySelector<HTMLElement>('[data-vt="chat"]')?.dataset.chat ?? chatId;
  const target = current === chatId ? rowId : rowId.startsWith('c:') ? `c:${current}` : '';
  document.documentElement.dataset.zoomParts = target.startsWith('c:') ? 'face name' : target.startsWith('f:') ? 'name' : '';
  document.documentElement.dataset.zoomTo = rowId.startsWith('f:') ? 'editor' : 'chat';
  if (left.row !== rowId) left = { row: '', top: 0 };
  const land = () => {
    comingBack = true;
    landing = left.row === target; // someone else can be anywhere in the list
    flushSync(show);
    comingBack = landing = false;
    const row = target ? rowOf(target) : null;
    const list = scroller();
    if (row && list) {
      if (left.row === rowId) list.scrollTop = left.top;
      const [r, l] = [row.getBoundingClientRect(), list.getBoundingClientRect()];
      if (r.top < l.top || r.bottom > l.bottom) row.scrollIntoView({ block: 'center' });
    }
    return row;
  };
  run(
    'back',
    () => {
      const row = land();
      row?.classList.add(ROW);
      // Its row isn't in the list any more, like a ticket closed meanwhile: the chat just fades.
      document.documentElement.toggleAttribute('data-zoom-lost', !row);
    },
    () => {
      land();
    },
  );
}
