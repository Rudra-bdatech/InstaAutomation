import { useEffect, type RefObject } from 'react';

/**
 * Messages hang together by soft springs, as in iMessage: while the chat is scrolled the gaps
 * between them open a little, more the faster it goes, and close again when it stops.
 *
 * They all swing with the same spring, each by how far it is from the edge the chat moves to. So
 * one spring is enough, gaps only ever open, and messages never run into each other.
 *
 * Only for scrolling by hand. Dragging the scroll bar (a small move there is a long way in the chat,
 * so the messages were thrown about), jumping to the latest message, older ones being loaded and new ones
 * coming in move the chat too, and must not shake it.
 */

const SPEED = 11.5; // how fast the spring swings
const DAMPING = 0.5; // under 1: goes a touch too far, then settles
/** The most the furthest message moves: under the room below the last one, or the chat gets longer.
    A mouse wheel goes in steps, so a little less there. */
const TOUCH = { pull: 0.02, most: 4 };
const MOUSE = { pull: 0.017, most: 3.6 };
/** Still the same scroll: a flick goes on by itself after the finger is gone. */
const SAME_SCROLL_MS = 140;
/** Far back in a very long chat this much is drawn, and moving parts of it would stutter. */
const MAX_DRAWN = 300;

export function useSpringyMessages(boxRef: RefObject<HTMLElement | null>, chat: string | null) {
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    let feel = MOUSE;
    let byHand = -Infinity; // when it was last scrolled by hand
    let last = box.scrollTop;
    let moved = 0; // scrolled since the last frame
    let at = 0;
    let speed = 0;
    let frame = 0;
    let before = 0;
    let rows: { el: HTMLElement; top: number; bottom: number }[] = [];
    let measured = '';
    let shifted = new Set<HTMLElement>();

    const measure = (list: Element) => {
      const now = `${list.childElementCount} ${box.scrollHeight} ${box.clientWidth}`;
      if (now === measured) return;
      measured = now;
      const from = box.getBoundingClientRect().top - box.scrollTop;
      rows = (Array.from(list.children) as HTMLElement[]).map((el) => {
        const r = el.getBoundingClientRect();
        const own = parseFloat(el.style.translate.split(' ')[1] ?? '') || 0;
        return { el, top: r.top - from - own, bottom: r.bottom - from - own };
      });
    };
    const rest = (el: HTMLElement) => {
      el.style.translate = '';
      el.style.willChange = '';
    };
    const settle = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      at = speed = moved = 0;
      measured = '';
      shifted.forEach(rest);
      shifted = new Set();
    };
    const step = (time: number) => {
      const list = box.firstElementChild;
      if (!list) return settle();
      let left = Math.min(0.05, Math.max(0.001, (time - before) / 1000));
      before = time;
      at += moved * feel.pull;
      moved = 0;
      while (left > 0) {
        const dt = Math.min(left, 0.008);
        speed += (-SPEED * SPEED * at - 2 * DAMPING * SPEED * speed) * dt;
        at += speed * dt;
        left -= dt;
      }
      if (Math.abs(at) < 0.15 && Math.abs(speed) < 4) return settle();
      measure(list);
      const high = box.clientHeight;
      const top = box.scrollTop;
      const swing = feel.most * Math.tanh(at / feel.most);
      const seen = new Set<HTMLElement>();
      for (const row of rows) {
        if (row.bottom < top - 60) continue;
        if (row.top > top + high + 60) break;
        const from = swing > 0 ? row.top - top : top + high - row.bottom;
        const part = Math.min(1, Math.max(0, from / high));
        // A picture of its own, only while it moves: else the whole chat is painted on every frame.
        if (!shifted.has(row.el)) row.el.style.willChange = 'translate';
        row.el.style.translate = `0 ${(swing * part).toFixed(2)}px`;
        seen.add(row.el);
      }
      shifted.forEach((el) => !seen.has(el) && rest(el));
      shifted = seen;
      frame = requestAnimationFrame(step);
    };
    const onScroll = () => {
      // A phone bounces past the ends: that is not scrolling.
      const top = Math.min(Math.max(0, box.scrollTop), box.scrollHeight - box.clientHeight);
      const by = top - last;
      last = top;
      const now = performance.now();
      if (now - byHand > SAME_SCROLL_MS || calm.matches) return;
      byHand = now;
      // That far at once is a jump: older messages came in above.
      if (Math.abs(by) > box.clientHeight / 2) return;
      if ((box.firstElementChild?.childElementCount ?? 0) > MAX_DRAWN) return;
      moved += by;
      if (!frame && by) {
        before = now;
        frame = requestAnimationFrame(step);
      }
    };
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // zooming the page
      feel = MOUSE;
      byHand = performance.now();
    };
    const touch = (e: TouchEvent) => {
      if ((e.target as Element).closest('.overlay-bar')) {
        byHand = -Infinity;
        return;
      }
      feel = TOUCH;
      byHand = performance.now();
    };
    // A press (the button that jumps to the latest message, the scroll bar) ends the scroll.
    const press = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') byHand = -Infinity;
    };
    const quiet = { passive: true } as const;
    box.addEventListener('scroll', onScroll, quiet);
    box.addEventListener('wheel', wheel, quiet);
    box.addEventListener('touchmove', touch, quiet);
    window.addEventListener('pointerdown', press, quiet);
    return () => {
      settle();
      box.removeEventListener('scroll', onScroll);
      box.removeEventListener('wheel', wheel);
      box.removeEventListener('touchmove', touch);
      window.removeEventListener('pointerdown', press);
    };
  }, [boxRef, chat]);
}
