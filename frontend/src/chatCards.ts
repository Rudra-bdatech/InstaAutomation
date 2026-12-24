import { useLayoutEffect, useRef } from 'react';
import { holdAnswersDuring } from './api';
import { spring } from './springs';

/**
 * How the Inbox's right side opens: picking the first chat shrinks the big empty card to the
 * chat's size while Details springs in from the edge. Showing or hiding Details moves the same way.
 *
 * The page is laid out once, as it ends up; only finished pictures move. On phones, during a zoom
 * and for people who ask for less motion, it simply shows the result.
 */

const MOVE_MS = 360;
const LEAVE_MS = 240;
/** The most the cards wait for the chat, so it is built before they move and not halfway. */
const WAIT_MS = 90;
/** By now they look landed: what loads meanwhile is shown from here on, so it can't make them stutter. */
const LANDED_MS = 240;

interface Before {
  chat: HTMLElement;
  chatBox: DOMRect;
  details: HTMLElement | null;
  detailsBox: DOMRect | undefined;
  listLeft: number;
}

const part = (name: string) => document.querySelector<HTMLElement>(`[data-vt="${name}"]`);

/** Puts something that is no longer on the page back where it was, out of reach, for the way out. */
function ghost(el: HTMLElement, box: DOMRect, next: HTMLElement | null) {
  el.inert = true;
  el.setAttribute('aria-hidden', 'true');
  el.removeAttribute('data-vt');
  Object.assign(el.style, {
    position: 'fixed',
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    margin: '0',
    minWidth: '0',
    pointerEvents: 'none',
  });
  if (next) next.before(el);
  else document.body.append(el);
}

/**
 * Call the returned function right before a click changes which cards are open. `chatId` and
 * `details` say what is open now; `loaded` turns true once the chat's own Details card is there.
 */
export function useChatCards(chatId: string | null, details: boolean, loaded: boolean) {
  const before = useRef<Before | null>(null);
  const slide = useRef<{ at: number; by: number } | null>(null);
  // Everything stands ready at its first frame, and starts together.
  const go = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const was = before.current;
    before.current = null;
    go.current?.();
    slide.current = null;
    const chat = part('chat');
    if (!was || !chat) return;
    const box = chat.getBoundingClientRect();
    const card = part('details');
    const cardBox = card?.getBoundingClientRect();
    const easing = spring('glide');
    const move = { duration: MOVE_MS, easing };
    const runs: Animation[] = [];
    const run = (el: Element, frames: PropertyIndexedKeyframes, how: KeyframeAnimationOptions) => {
      const a = el.animate(frames, how);
      runs.push(a);
      return a;
    };
    const opened = chat !== was.chat;
    const narrower = was.chatBox.right - box.right;

    // The folder column folded away, or came back: the list glides to its new place, the chat with it.
    const list = part('list');
    const listBy = list ? was.listLeft - list.getBoundingClientRect().left : 0;
    if (list && listBy) run(list, { translate: [`${listBy}px 0`, '0 0'] }, move);

    if (listBy) run(chat, { translate: [`${listBy}px 0`, '0 0'] }, move);

    if (narrower > 1) {
      // The card as it was, behind the new one, closing in on it.
      const old = opened ? was.chat : (chat.cloneNode(false) as HTMLElement);
      ghost(old, was.chatBox, chat);
      for (const child of old.children) child.animate({ opacity: 0 }, { duration: 80, easing: 'ease-out', fill: 'forwards' });
      const end = () => old.remove();
      run(
        old,
        { left: [`${was.chatBox.left}px`, `${box.left}px`], width: [`${was.chatBox.width}px`, `${box.width}px`] },
        move,
      ).finished.then(end, end);
    }
    if (opened) {
      // Its own layer, so it lies on the old card.
      run(chat, { opacity: [0, 1] }, { duration: 110, easing: 'ease-out' });
      for (const [i, child] of Array.from(chat.children).entries()) {
        run(child, { translate: [i ? '0 18px' : '0 -8px', '0 0'] }, move);
      }
    } else if (narrower) {
      // The same chat, wider or narrower: what keeps to its right edge glides there.
      if (!listBy) chat.animate({ translate: ['0 0', '0 0'] }, move);
      const { height } = document.documentElement.getBoundingClientRect();
      const ours = Array.from(chat.querySelectorAll<HTMLElement>('[data-item]')).filter((item) => {
        const r = item.getBoundingClientRect();
        const body = item.querySelector<HTMLElement>('[data-item-body]');
        return body && body.dataset.itemBody !== 'them' && r.bottom > 0 && r.top < height;
      });
      const tools = chat.firstElementChild?.lastElementChild;
      for (const el of tools ? [...ours, tools] : ours) el.animate({ translate: [`${narrower - listBy}px 0`, '0 0'] }, move);
    }

    if (card && cardBox?.width && !was.details) {
      slide.current = { at: performance.now(), by: window.innerWidth - cardBox.left };
      run(card, { translate: [`${slide.current.by}px 0`, '0 0'] }, move);
    } else if (was.details && was.detailsBox?.width && !card) {
      const old = was.details;
      ghost(old, was.detailsBox, null);
      const end = () => old.remove();
      old
        .animate(
          { translate: `${window.innerWidth - was.detailsBox.left}px 0` },
          { duration: LEAVE_MS, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' },
        )
        .finished.then(end, end);
    }

    if (!opened || loaded || !chatId) return;
    runs.forEach((a) => a.pause());
    const timer = window.setTimeout(() => go.current?.(), WAIT_MS);
    go.current = () => {
      window.clearTimeout(timer);
      go.current = null;
      if (slide.current) slide.current.at = performance.now();
      runs.forEach((a) => a.playState === 'paused' && a.play());
      holdAnswersDuring(new Promise((done) => window.setTimeout(done, LANDED_MS)));
    };
    // `loaded` only matters as the chat opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, details]);

  // The chat arrived while its empty Details card was still on the way: the full one takes over.
  useLayoutEffect(() => {
    const s = slide.current;
    if (!loaded) return;
    const start = go.current;
    const now = performance.now();
    const late = start ? 0 : s ? now - s.at : MOVE_MS;
    const run =
      s && late < MOVE_MS
        ? part('details')?.animate({ translate: [`${s.by}px 0`, '0 0'] }, { duration: MOVE_MS, easing: spring('glide') })
        : undefined;
    if (run) run.currentTime = late;
    if (!start) return;
    // Once the chat has been drawn, which is the slow part.
    run?.pause();
    go.current = () => {
      start();
      run?.play();
    };
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => go.current?.()));
    return () => cancelAnimationFrame(frame);
  }, [loaded]);

  return () => {
    const chat = part('chat');
    const calm =
      window.innerWidth < 1024 ||
      document.hidden ||
      document.documentElement.dataset.zoom !== undefined ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      navigator.userActivation?.isActive === false; // opened by the page itself, as after a refresh
    if (calm || !chat) return;
    const card = part('details');
    before.current = {
      chat,
      chatBox: chat.getBoundingClientRect(),
      details: card,
      detailsBox: card?.getBoundingClientRect(),
      listLeft: part('list')?.getBoundingClientRect().left ?? 0,
    };
    // Nothing changed after all: don't let it count for something later.
    const mine = before.current;
    window.setTimeout(() => {
      if (before.current === mine) before.current = null;
    }, 200);
  };
}
