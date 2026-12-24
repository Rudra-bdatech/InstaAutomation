import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';

export interface SwipeAction {
  label: string;
  icon: ReactNode;
  color: string;
  /** The chat leaves this list: the row slides out first, and the button fills the space. */
  leaves?: boolean;
  onPress: () => void;
}

const TILE = 76; // px per button
const GAP = 6;
const ARM = 72; // px to the right after which letting go marks the chat
const HINT_KEY = 'instaflow.chatSwipeHintSeen';

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Past its end the row follows the finger less and less, like on an iPhone. */
const rubber = (over: number) => (over * 0.55 * 140) / (140 + over * 0.55);

/** Only one row is open at a time. */
let closeOpenRow: (() => void) | null = null;

/** True on phone-sized screens; follows turning the phone or resizing the window. */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

interface Props {
  id: string;
  /** Phones only: elsewhere this is the plain row. */
  swipe: boolean;
  /** Chats are being selected: no swiping, but the row stays the same one so it can animate. */
  locked?: boolean;
  /** Move aside once by itself, so people learn that chats can be swiped. */
  hint?: boolean;
  /** Behind a swipe to the right: done as soon as the finger lets go. */
  lead: SwipeAction;
  /** Buttons behind a swipe to the left. */
  actions: SwipeAction[];
  className: string;
  onClick: () => void;
  /** The mouse button went down: a moment before the click. */
  onPress?: () => void;
  children: ReactNode;
}

export function SwipeChatRow(props: Props) {
  if (props.swipe) return <SwipeRow {...props} />;
  return (
    <div
      data-thread={props.id}
      onPointerDown={(e) => e.button === 0 && props.onPress?.()}
      onClick={props.onClick}
      className={props.className}
    >
      {props.children}
    </div>
  );
}

/** Moved directly on the page, not through React: the inbox is too big to redraw per frame. */
function SwipeRow({ id, locked, hint, lead, actions, className, onClick, children }: Props) {
  const box = useRef<HTMLDivElement | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const leadRef = useRef<HTMLDivElement | null>(null);
  const tiles = useRef<HTMLDivElement | null>(null);
  const x = useRef(0);
  const frame = useRef(0);
  const mode = useRef<'off' | 'maybe' | 'swipe'>('off');
  const start = useRef({ x: 0, y: 0, from: 0 });
  const trail = useRef<{ x: number; at: number }[]>([]);
  const swiped = useRef(false);
  const armed = useRef(false);
  const [open, setOpen] = useState(false);
  const rest = actions.length * (TILE + GAP);

  const place = (to: number) => {
    x.current = to;
    if (!box.current || !card.current || !leadRef.current || !tiles.current) return;
    const moving = Math.abs(to) > 0.1;
    // Clipped only while aside: the line under a row sits just outside it.
    box.current.style.clipPath = moving ? 'inset(0 0 -1px 0)' : '';
    card.current.style.transform = moving ? `translateX(${to}px)` : '';
    tiles.current.style.width = `${Math.max(0, -to - GAP)}px`;
    tiles.current.style.setProperty('--p', String(Math.min(1, Math.max(0, -to / rest))));
    leadRef.current.style.width = `${Math.max(0, to - GAP)}px`;
    leadRef.current.style.setProperty('--p', String(Math.min(1, Math.max(0, to / ARM))));
  };

  /** A spring that starts at the finger's speed (px per second) and can be caught any time. */
  const glide = (to: number, speed = 0, done?: () => void) => {
    cancelAnimationFrame(frame.current);
    if (still()) {
      place(to);
      done?.();
      return;
    }
    let v = speed;
    let last = performance.now();
    const step = (now: number) => {
      let left = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      let at = x.current;
      while (left > 0) {
        const dt = Math.min(left, 0.004);
        v += (-380 * (at - to) - 36 * v) * dt;
        at += v * dt;
        left -= dt;
      }
      if (Math.abs(at - to) < 0.4 && Math.abs(v) < 12) {
        place(to);
        done?.();
        return;
      }
      place(at);
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  };

  const shut = useRef(() => {});
  shut.current = () => {
    setOpen(false);
    glide(0);
  };
  const closer = useRef(() => shut.current());

  useLayoutEffect(() => {
    const mine = closer.current;
    return () => {
      cancelAnimationFrame(frame.current);
      if (closeOpenRow === mine) closeOpenRow = null;
    };
  }, []);

  // An open row closes when the list scrolls or something else is touched.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e.type === 'scroll' || !box.current?.contains(e.target as Node)) shut.current();
    };
    document.addEventListener('scroll', away, { capture: true, passive: true });
    document.addEventListener('pointerdown', away, true);
    return () => {
      document.removeEventListener('scroll', away, true);
      document.removeEventListener('pointerdown', away, true);
    };
  }, [open]);

  useEffect(() => {
    if (!hint || still() || localStorage.getItem(HINT_KEY)) return;
    const out = window.setTimeout(() => {
      if (mode.current !== 'off') return;
      localStorage.setItem(HINT_KEY, '1');
      glide(-rest * 0.55);
    }, 900);
    const back = window.setTimeout(() => {
      if (mode.current !== 'swipe' && closeOpenRow !== closer.current) glide(0);
    }, 1700);
    return () => {
      window.clearTimeout(out);
      window.clearTimeout(back);
      if (x.current && mode.current !== 'swipe') glide(0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hint]);

  const arm = (on: boolean) => {
    if (armed.current === on) return;
    armed.current = on;
    leadRef.current?.toggleAttribute('data-armed', on);
    if (on) navigator.vibrate?.(8);
  };

  const down = (e: PointerEvent<HTMLElement>) => {
    // The left edge belongs to the phone's own "back" swipe.
    if (locked || !e.isPrimary || e.button !== 0 || e.clientX < 20) return;
    start.current = { x: e.clientX, y: e.clientY, from: 0 };
    mode.current = 'maybe';
    swiped.current = false;
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    if (mode.current === 'off') return;
    if (mode.current === 'maybe') {
      const dx = Math.abs(e.clientX - start.current.x);
      const dy = Math.abs(e.clientY - start.current.y);
      if (dy > 8 && dy >= dx) mode.current = 'off';
      if (dx <= 8 || dx <= dy) return;
      mode.current = 'swipe';
      swiped.current = true;
      cancelAnimationFrame(frame.current);
      // Counted from where the swipe became clear, so a quick one loses nothing.
      const side = Math.sign(e.clientX - start.current.x);
      start.current = { ...start.current, x: start.current.x + side * 8, from: x.current };
      trail.current = [{ x: start.current.x, at: e.timeStamp - 16 }];
      e.currentTarget.setPointerCapture(e.pointerId);
      if (closeOpenRow && closeOpenRow !== closer.current) closeOpenRow();
      closeOpenRow = closer.current;
    }
    const now = performance.now();
    trail.current = [...trail.current.filter((p) => now - p.at < 90), { x: e.clientX, at: now }];
    let to = start.current.from + e.clientX - start.current.x;
    if (open) to = Math.min(0, to);
    if (to < -rest) to = -rest - rubber(-rest - to);
    if (to > ARM) to = ARM + rubber(to - ARM);
    place(to);
    arm(to >= ARM);
  };
  const up = (e: PointerEvent<HTMLElement>) => {
    const was = mode.current;
    mode.current = 'off';
    if (was !== 'swipe') return;
    const first = trail.current[0];
    const now = performance.now();
    const speed = first && now - first.at > 8 ? ((e.clientX - first.x) / (now - first.at)) * 1000 : 0;
    const go = armed.current && e.type === 'pointerup';
    arm(false);
    const aside = e.type === 'pointerup' && x.current < 0 && x.current + speed * 0.12 < -rest / 2;
    setOpen(aside);
    if (!aside && closeOpenRow === closer.current) closeOpenRow = null;
    glide(aside ? -rest : 0, e.type === 'pointerup' ? Math.max(-1600, Math.min(1600, speed)) : 0);
    if (go) lead.onPress();
  };
  // A swipe isn't a tap, and tapping an open row only closes it again.
  const click = (e: MouseEvent) => {
    if (!swiped.current && !open) return;
    e.preventDefault();
    e.stopPropagation();
    if (!swiped.current) shut.current();
    swiped.current = false;
  };

  const press = (a: SwipeAction, button: HTMLElement) => {
    if (!a.leaves) {
      shut.current();
      a.onPress();
      return;
    }
    button.setAttribute('data-wide', '');
    setOpen(false);
    glide(-(box.current?.offsetWidth ?? 360), -500);
    // The gap closes while the row is still on its way out.
    window.setTimeout(a.onPress, still() ? 0 : 170);
    // Not saved after all (offline): the row comes back.
    window.setTimeout(() => {
      button.removeAttribute('data-wide');
      if (box.current?.isConnected) glide(0);
    }, 900);
  };

  return (
    <div ref={box} data-thread={id} className="chat-swipe relative">
      <div ref={leadRef} aria-hidden className="chat-swipe-lead" style={{ background: lead.color }}>
        <span className="chat-swipe-face">
          {lead.icon}
          {lead.label}
        </span>
      </div>
      <div ref={tiles} className="chat-swipe-tiles" aria-hidden={!open}>
        {actions.map((a) => (
          <button
            key={a.label}
            type="button"
            tabIndex={open ? 0 : -1}
            onClick={(e) => press(a, e.currentTarget)}
            style={{ background: a.color }}
          >
            <span className="chat-swipe-face">
              {a.icon}
              {a.label}
            </span>
          </button>
        ))}
      </div>
      <div
        ref={card}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onClickCapture={click}
        onClick={onClick}
        className={`${className} select-none`}
        style={{ touchAction: 'pan-y' }}
      >
        {children}
      </div>
    </div>
  );
}
