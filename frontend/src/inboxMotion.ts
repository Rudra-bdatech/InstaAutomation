import { useLayoutEffect, useRef, type RefObject } from 'react';
import { holdAnswersDuring } from './api';
import { spring } from './springs';

/**
 * How the Inbox moves as things happen: a new message rises into the chat, a chat that gets one
 * glides up its list, and a closed chat slides away while the ones below close the gap.
 *
 * Only what is new moves. Opening a chat, loading older messages and picking another filter
 * simply show the result, and so does everything for people who ask for less motion.
 */

const MESSAGE_MS = 340;
const LIST_MS = 340;
/** Catching up after a while away: more than this many at once just appear. */
const MAX_NEW = 3;
const MAX_LEAVING = 30;

const still = () =>
  document.hidden ||
  document.documentElement.dataset.zoom !== undefined ||
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** What a chat last showed, to tell new messages from ones that were just loaded. */
export interface ShownChat {
  chat: string | null;
  keys: Set<string>;
}

/**
 * Call after new messages are in the page and the chat is scrolled to them; `scrolled` is how far
 * that was. Returns what to pass as `shown` next time.
 */
export function moveNewMessages(
  box: HTMLElement,
  shown: ShownChat | null,
  chat: string | null,
  scrolled: number,
): ShownChat {
  const items = Array.from(box.querySelectorAll<HTMLElement>('[data-item]'));
  const now: ShownChat = { chat, keys: new Set(items.map((el) => el.dataset.item ?? '')) };
  if (!shown || shown.chat !== chat || still()) return now;
  const fresh: HTMLElement[] = [];
  for (let i = items.length - 1; i >= 0 && !shown.keys.has(items[i].dataset.item ?? ''); i -= 1) fresh.push(items[i]);
  if (!fresh.length || fresh.length > MAX_NEW) return now;

  const easing = spring('glide');
  // The chat glides up to make room, unless it was scrolled far back and has to jump.
  const glides = scrolled > 0 && scrolled < box.clientHeight * 0.75;
  if (glides) {
    fresh[0].parentElement?.animate([{ transform: `translateY(${scrolled}px)` }, { transform: 'none' }], {
      duration: MESSAGE_MS,
      easing,
    });
  }
  const floor = box.getBoundingClientRect().bottom;
  for (const item of fresh) {
    const body = item.querySelector<HTMLElement>('[data-item-body]');
    if (!body) continue;
    const theirs = body.dataset.itemBody === 'them';
    // Yours comes up from the reply box; theirs grows out of their corner.
    const rise = theirs ? 6 : glides ? 14 : Math.min(120, Math.max(14, floor - body.getBoundingClientRect().bottom));
    // Its time and photo rise with it; only the bubble grows.
    const row = Array.from(item.children).find((el) => el.contains(body)) ?? body;
    row.animate([{ transform: `translateY(${rise}px)` }, { transform: 'none' }], { duration: MESSAGE_MS, easing });
    if (row !== body) {
      body.style.transformOrigin = theirs ? 'left bottom' : 'right bottom';
      body.animate([{ transform: `scale(${theirs ? 0.86 : 0.94})` }, { transform: 'none' }], {
        duration: MESSAGE_MS,
        easing,
      });
    }
    item.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
  }
  return now;
}

const ENTER_MS = 360;
/** The most the card waits for its chats, so that both come in together. */
const ENTER_WAIT_MS = 120;

/**
 * The Inbox opens: the list's card springs up, and its rows follow in a wave, each from a little
 * further down than the one above. They all start at once, so nobody waits for the last one.
 * Not while a page zooms in: that already moves the card.
 */
export function useListEntry(listRef: RefObject<HTMLElement | null>, loaded: boolean) {
  const startCard = useRef<() => void>(() => undefined);
  const rowsToCome = useRef(false);

  useLayoutEffect(() => {
    const el = listRef.current?.closest<HTMLElement>('[data-vt="list"]');
    if (!el || still()) return;
    const move = el.animate({ translate: ['0 18px', '0 0'] }, { duration: ENTER_MS, easing: spring('glide') });
    const fade = el.animate({ opacity: [0, 1] }, { duration: 130, easing: 'ease-out' });
    move.pause();
    fade.pause();
    rowsToCome.current = true;
    const start = () => {
      if (move.playState !== 'paused') return;
      move.play();
      fade.play();
    };
    const timer = window.setTimeout(start, ENTER_WAIT_MS);
    startCard.current = start;
    return () => {
      window.clearTimeout(timer);
      move.cancel();
      fade.cancel();
    };
  }, [listRef]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!loaded || !rowsToCome.current || !list) return;
    rowsToCome.current = false;
    const area = list.getBoundingClientRect();
    const seen: HTMLElement[] = [];
    for (const row of rowsOf(list)) {
      const r = row.getBoundingClientRect();
      if (r.top >= area.bottom) break;
      if (r.height && r.bottom > area.top) seen.push(row);
    }
    const easing = spring('glide');
    const runs = seen.flatMap((row, i) => [
      row.animate({ translate: [`0 ${14 + i * 9}px`, '0 0'] }, { duration: ENTER_MS, easing }),
      row.animate({ opacity: [0, 1] }, { duration: 150, easing: 'ease-out' }),
    ]);
    runs.forEach((a) => a.pause());
    // Once the rows have been drawn, which is the slow part.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        startCard.current();
        runs.forEach((a) => a.playState === 'paused' && a.play());
        holdAnswersDuring(new Promise((done) => window.setTimeout(done, 240)));
      }),
    );
  }, [loaded, listRef]);
}

interface Snapshot {
  tops: Map<string, number>;
  top: number;
  bottom: number;
  scrollTop: number;
  leaving: { node: HTMLElement; top: number; left: number; width: number; height: number }[];
}

const rowsOf = (list: HTMLElement) => Array.from(list.querySelectorAll<HTMLElement>('[data-thread]'));

/**
 * Where a row is. The rows of a block that is far outside the list (see .list-block) all count as
 * being where their block is: asking each one would make the browser lay them all out.
 */
function measurer(area: DOMRect) {
  const blocks = new Map<Element, DOMRect | null>();
  return (row: HTMLElement): DOMRect => {
    const block = row.parentElement;
    if (!block?.classList.contains('list-block')) return row.getBoundingClientRect();
    let far = blocks.get(block);
    if (far === undefined) {
      const r = block.getBoundingClientRect();
      far = r.bottom < area.top - 400 || r.top > area.bottom + 400 ? r : null;
      blocks.set(block, far);
    }
    return far ?? row.getBoundingClientRect();
  };
}

/**
 * `ids` is the list in order (the `data-thread` of each row); `view` is everything the person picks
 * (filter, sorting, search). Also used by the Tickets page.
 */
export function useListMotion(listRef: RefObject<HTMLElement | null>, ids: string[], view: string) {
  const order = ids.join('\n');
  const shown = useRef({ order, view });
  const before = useRef<Snapshot | null>(null);

  // While rendering, the page still shows the old order: note where every row is now.
  // Older ones added at the end move nothing.
  if (order !== shown.current.order && !order.startsWith(`${shown.current.order}\n`) && !before.current) {
    const list = listRef.current;
    if (list && shown.current.order && view === shown.current.view && !still()) {
      const area = list.getBoundingClientRect();
      const stays = new Set(ids);
      const snap: Snapshot = {
        tops: new Map(),
        top: area.top,
        bottom: area.bottom,
        scrollTop: list.scrollTop,
        leaving: [],
      };
      const where = measurer(area);
      for (const row of rowsOf(list)) {
        const id = row.dataset.thread ?? '';
        const r = where(row);
        snap.tops.set(id, r.top);
        // A row that already folded away (height 0) has nothing left to show.
        if (!stays.has(id) && r.height > 1 && r.bottom > area.top && r.top < area.bottom && snap.leaving.length < MAX_LEAVING) {
          snap.leaving.push({
            node: row.cloneNode(true) as HTMLElement,
            top: r.top - area.top + list.scrollTop,
            left: r.left - area.left,
            width: r.width,
            height: r.height,
          });
        }
      }
      before.current = snap;
    }
  }

  useLayoutEffect(() => {
    const same = view === shown.current.view;
    shown.current = { order, view };
    const snap = before.current;
    before.current = null;
    const list = listRef.current;
    if (!snap || !list || !same) return;
    const rows = rowsOf(list);
    const placed = rows.map((row) => ({ row, was: snap.tops.get(row.dataset.thread ?? ''), top: 0, height: 0 }));
    if (!placed.some((p) => p.was !== undefined)) return; // nothing in common: a different list

    const measure = () => {
      const where = measurer(list.getBoundingClientRect());
      placed.forEach((p) => {
        const r = where(p.row);
        p.top = r.top;
        p.height = r.height;
      });
    };
    measure();
    if (snap.scrollTop > 0) {
      // Reading further down: most rows keep their place on screen, only the changed ones move.
      const shifts = placed
        .filter((p) => p.was !== undefined && p.was >= snap.top && p.was < snap.bottom)
        .map((p) => p.top - (p.was as number))
        .sort((a, b) => a - b);
      const usual = shifts[Math.floor(shifts.length / 2)] ?? 0;
      if (usual) {
        list.scrollTop += usual;
        measure();
      }
    }

    const easing = spring('glide');
    const fellBack = placed.some((p) => p.was !== undefined && p.top > p.was + 1);
    const card = getComputedStyle(list.closest('[data-vt="list"]') ?? list).backgroundColor;
    for (const { row, was, top, height } of placed) {
      const onScreen = top + height > snap.top && top < snap.bottom;
      if (was === undefined) {
        if (onScreen) {
          row.animate([{ opacity: 0, transform: 'translateY(-14px)' }, { opacity: 1, transform: 'none' }], {
            duration: LIST_MS,
            easing,
          });
        }
        continue;
      }
      // From far outside the list it only needs to come from just past the edge.
      const from = Math.min(snap.bottom, Math.max(snap.top - height, was)) - top;
      const wasOnScreen = was + height > snap.top && was < snap.bottom;
      if (Math.abs(from) < 1 || (!onScreen && !wasOnScreen)) continue;
      // The one moving up past the others passes in front of them, on a solid background
      // (as images: the light theme's colour rules are !important, which an animation can't beat).
      const front = from > 0 && fellBack;
      const tint = front ? getComputedStyle(row).backgroundColor : '';
      const solid = front
        ? { zIndex: 2, backgroundImage: `linear-gradient(${tint}, ${tint}), linear-gradient(${card}, ${card})` }
        : {};
      row.animate([{ transform: `translateY(${from}px)`, ...solid }, { transform: 'translateY(0)', ...solid }], {
        duration: LIST_MS,
        easing,
        // A row that leaves gets a head start before the gap closes.
        delay: snap.leaving.length ? 50 : 0,
        fill: 'backwards',
      });
    }

    for (const { node, top, left, width, height } of snap.leaving) {
      node.removeAttribute('data-thread');
      node.setAttribute('aria-hidden', 'true');
      Object.assign(node.style, {
        position: 'absolute',
        margin: '0',
        top: `${top - snap.scrollTop + list.scrollTop}px`,
        left: `${left}px`,
        width: `${width}px`,
        height: `${height}px`,
        pointerEvents: 'none',
      });
      list.appendChild(node);
      node
        .animate([{ transform: 'none', opacity: 1 }, { transform: 'translateX(-70%)', opacity: 0 }], {
          duration: 200,
          easing: 'cubic-bezier(0.3, 0, 0.6, 1)',
          fill: 'forwards',
        })
        .finished.catch(() => undefined)
        .then(() => node.remove());
    }
  }, [order, view, listRef]);
}
