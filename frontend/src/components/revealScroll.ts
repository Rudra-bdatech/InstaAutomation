import { useEffect } from 'react';

type ElRef = { readonly current: HTMLElement | null };

/**
 * For a form that slides open inside a Settings card: as soon as it starts opening, glide the
 * page so the card's section heading sits near the top and the whole form has room below it.
 * If the page can't scroll that far it stops at the bottom, and it never lets the growing form
 * (with its Cancel / Save buttons) run off screen. Scrolling yourself hands control back.
 *
 * `rootRef` is the component's root (inside the card, right after the section heading);
 * `wrapRef` is the sliding wrapper; `key` changes when a different item opens. `headingRef`
 * overrides what should land near the top (by default the section heading above the card).
 */
export function useRevealScroll(open: boolean, key: unknown, rootRef: ElRef, wrapRef: ElRef, headingRef?: ElRef) {
  useEffect(() => {
    if (!open) return;
    const root = rootRef.current;
    const wrap = wrapRef.current;
    if (!root || !wrap) return;
    let sc: HTMLElement | null = root.parentElement;
    while (sc && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
    const scroller = sc ?? (document.scrollingElement as HTMLElement);
    const viewTop = () => (sc ? sc.getBoundingClientRect().top : 0);
    const viewBottom = () => (sc ? sc.getBoundingClientRect().bottom : window.innerHeight);
    // The section heading sits just above the card that holds this component.
    const card = root.parentElement;
    const heading = headingRef?.current ?? (card?.previousElementSibling as HTMLElement | null) ?? card ?? root;
    const start = scroller.scrollTop;
    // Up or down: a form that opens above the button (or far from it) still comes into view.
    const goal = Math.max(0, start + heading.getBoundingClientRect().top - viewTop() - 24);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = reduce ? 0 : 420;
    const t0 = performance.now();
    let raf = 0;
    let stopped = false;
    // Hand control back the moment the person scrolls themselves.
    const stop = () => {
      stopped = true;
      cancelAnimationFrame(raf);
    };
    const step = () => {
      if (stopped) return;
      const t = duration ? Math.min(1, (performance.now() - t0) / duration) : 1;
      const ease = 1 - Math.pow(1 - t, 3);
      let y = start + (goal - start) * ease;
      // Never let the growing form run off the bottom while gliding.
      const overflow = wrap.getBoundingClientRect().bottom + 24 - viewBottom();
      if (overflow > 0) y = Math.max(y, scroller.scrollTop + overflow);
      scroller.scrollTop = y;
      // Keep following until the form has surely finished growing, even on a slow machine.
      if (performance.now() - t0 < 1000) raf = requestAnimationFrame(step);
    };
    // One last settle once the open animation really ends.
    const settle = (e: TransitionEvent) => {
      if (e.target !== wrap || stopped) return;
      scroller.scrollTop = goal;
      const overflow = wrap.getBoundingClientRect().bottom + 24 - viewBottom();
      if (overflow > 0) scroller.scrollTop += overflow;
    };
    raf = requestAnimationFrame(step);
    wrap.addEventListener('transitionend', settle);
    scroller.addEventListener('wheel', stop, { passive: true });
    scroller.addEventListener('touchstart', stop, { passive: true });
    return () => {
      stop();
      wrap.removeEventListener('transitionend', settle);
      scroller.removeEventListener('wheel', stop);
      scroller.removeEventListener('touchstart', stop);
    };
  }, [open, key, rootRef, wrapRef, headingRef]);
}

/**
 * For a card that folds open inside a scrolling panel (the Inbox Details cards): while it grows,
 * scroll just enough to keep the whole card on screen, like iOS. It never pushes the card's own
 * title off the top, so a card taller than the panel stops with its title near the top.
 * Nothing moves if the card already fits. Scrolling yourself hands control back.
 */
export function useKeepInView(open: boolean, cardRef: ElRef, margin = 12) {
  useEffect(() => {
    if (!open) return;
    const card = cardRef.current;
    if (!card) return;
    let sc: HTMLElement | null = card.parentElement;
    while (sc && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
    if (!sc) return;
    const scroller = sc;
    const t0 = performance.now();
    let raf = 0;
    let stopped = false;
    const stop = () => {
      stopped = true;
      cancelAnimationFrame(raf);
    };
    const step = () => {
      if (stopped) return;
      const view = scroller.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      const below = box.bottom + margin - view.bottom;
      const room = box.top - margin - view.top; // how far it can go up before the title is hidden
      const by = Math.min(below, room);
      if (by > 0.5) scroller.scrollTop += by;
      // Follow the card while it grows (the open animation is ~0.4 s; allow for slow machines).
      if (performance.now() - t0 < 700) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    scroller.addEventListener('wheel', stop, { passive: true });
    scroller.addEventListener('touchstart', stop, { passive: true });
    return () => {
      stop();
      scroller.removeEventListener('wheel', stop);
      scroller.removeEventListener('touchstart', stop);
    };
  }, [open, cardRef, margin]);
}
