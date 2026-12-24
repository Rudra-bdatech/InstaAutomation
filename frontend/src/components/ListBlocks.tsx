import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { landingAt, zoomLanded } from '../zoomTransition';

/** Long lists in blocks: far from the screen only a block's height is left (Tickets, Contacts,
    Help Center, Knowledge). */

interface Block<T> {
  key: number;
  items: T[];
}

const SIZE = 25;
/** A list that is there all at once only starts with this many rows; the rest follow when near. */
const FIRST = 50;
/** Rows are built this far above and below the screen. */
const NEAR_PX = 2000;
/** More is asked for this far before the end, so scrolling normally never has to wait. */
const EARLY_PX = 1600;
let lastBlock = 0;

/** Real row heights seen, to the fraction: coming back to a long list lands on the same row. */
const seenRows = new Map<string, number>();
const sizeName = (name: string) => `${name} ${window.innerWidth}`;

/**
 * An item stays in its block when others come or go, so no row is built again; a new one joins the
 * block of the item below it.
 */
function toBlocks<T>(items: T[], idOf: (item: T) => string | number, cur: Block<T>[]): Block<T>[] {
  const at = new Map<string | number, number>();
  for (const b of cur) for (const item of b.items) at.set(idOf(item), b.key);
  const out: Block<T>[] = [];
  let next: number | null = null; // the block of the item below
  for (let i = items.length - 1; i >= 0; i--) {
    const known = at.get(idOf(items[i]));
    if (known !== undefined) next = known;
    const last: Block<T> | undefined = out[out.length - 1];
    if (next !== null) {
      if (last?.key === next) last.items.push(items[i]);
      else out.push({ key: next, items: [items[i]] });
    } else if (last && (i + 1) % SIZE) last.items.push(items[i]);
    else out.push({ key: ++lastBlock, items: [items[i]] });
  }
  out.reverse().forEach((b) => b.items.reverse());
  return out;
}

function ListBlock<T>({ items, row, name, before }: { items: T[]; row: (item: T) => ReactNode; name: string; /** Rows above it. */ before: number }) {
  const ref = useRef<HTMLDivElement>(null);
  // Back from a chat: only the rows that will be on screen, so the chat starts moving at once.
  const [near, setNear] = useState(() => {
    const [at, high] = [landingAt(), seenRows.get(sizeName(name))];
    if (at === null || !high) return before < FIRST;
    return before * high < at + window.innerHeight && (before + items.length) * high > at;
  });
  const count = useRef(items.length);
  count.current = items.length;
  const rowHeight = useRef(near ? 0 : (seenRows.get(sizeName(name)) ?? 0));
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const guess = parseFloat(getComputedStyle(el).getPropertyValue('--row'));
    let inside = false;
    const seen = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        if (!e.isIntersecting && el.childElementCount) {
          rowHeight.current = e.boundingClientRect.height / count.current;
          // Never on screen: still the guess, which must not replace a height really seen.
          if (Math.abs(rowHeight.current - guess) > 0.01 || !seenRows.has(sizeName(name))) seenRows.set(sizeName(name), rowHeight.current);
        }
        inside = e.isIntersecting;
        // Building rows in the middle of a zoom would make it stutter.
        if (inside) void zoomLanded().then(() => inside && setNear(true));
        else setNear(false);
      },
      { root: el.closest('[data-zoom-scroll]'), rootMargin: `${NEAR_PX}px 0px` },
    );
    seen.observe(el);
    return () => {
      inside = false;
      seen.disconnect();
    };
  }, [name]);
  const known = seenRows.get(sizeName(name));
  return (
    <div
      ref={ref}
      role="presentation"
      className="list-block"
      style={
        {
          '--rows': items.length,
          ...(known ? { '--row': `${known}px` } : null),
          height: near ? undefined : rowHeight.current ? rowHeight.current * items.length : 'calc(var(--rows) * var(--row))',
        } as CSSProperties
      }
    >
      {near && items.map(row)}
    </div>
  );
}

/**
 * The rows of a list, inside a scroller marked `data-zoom-scroll`. `list` says which list it is
 * (its filters): another list gets blocks of its own. The parent sets --row, a row's usual height.
 */
export function ListBlocks<T>({
  name,
  items,
  idOf,
  list,
  row,
}: {
  /** Whose rows: "tickets", "contacts", "articles", "questions". */
  name: string;
  items: T[];
  idOf: (item: T) => string | number;
  list: string;
  row: (item: T) => ReactNode;
}) {
  const kept = useRef<{ of: string; blocks: Block<T>[] }>({ of: '', blocks: [] });
  const blocks = useMemo(
    () => toBlocks(items, idOf, kept.current.of === list ? kept.current.blocks : []),
    [items, idOf, list],
  );
  useEffect(() => {
    kept.current = { of: list, blocks };
  }, [blocks, list]);
  let above = 0;
  return (
    <>
      {blocks.map((b) => {
        const before = above;
        above += b.items.length;
        return <ListBlock key={b.key} name={name} items={b.items} row={row} before={before} />;
      })}
    </>
  );
}

/** Put the ref on the last thing in the list: `more` is called while that is nearly in view. */
export function useNearEnd<E extends HTMLElement>(more: () => void, on: boolean, again: unknown) {
  const ref = useRef<E>(null);
  const moreRef = useRef(more);
  moreRef.current = more;
  useEffect(() => {
    const end = ref.current;
    if (!end || !on) return;
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && moreRef.current(), {
      root: end.closest('[data-zoom-scroll]'),
      rootMargin: `${EARLY_PX}px 0px`,
    });
    seen.observe(end);
    return () => seen.disconnect();
  }, [on, again]);
  return ref;
}
