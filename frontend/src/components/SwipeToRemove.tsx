import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Trash2 } from 'lucide-react';

const BUTTON = 84; // px the card moves aside to show the button
const GAP = 6;

/**
 * Phones: a card that slides to the left to show a red Remove button, like in Mail on an
 * iPhone. A long or quick swipe removes it at once. Up and down still scrolls the list.
 */
export function SwipeToRemove({
  open,
  onOpenChange,
  onRemove,
  removing,
  hint = false,
  className = '',
  children,
}: {
  /** The button is showing. The list keeps only one card open at a time. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemove: () => void;
  removing: boolean;
  /** Move aside once by itself, so people learn that the card can be swiped. */
  hint?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const start = useRef({ x: 0, y: 0, from: 0, at: 0 });
  /** Finger down: not yet clear which way ("maybe"), or swiping this card. */
  const mode = useRef<'off' | 'maybe' | 'swipe'>('off');
  const swiped = useRef(false);
  const [drag, setDrag] = useState<number | null>(null);
  const [peek, setPeek] = useState(false);

  useEffect(() => {
    if (!hint) return;
    const out = window.setTimeout(() => setPeek(true), 550);
    const back = window.setTimeout(() => setPeek(false), 1250);
    return () => {
      window.clearTimeout(out);
      window.clearTimeout(back);
      setPeek(false);
    };
  }, [hint]);

  const down = (e: PointerEvent<HTMLElement>) => {
    if (removing || !e.isPrimary) return;
    start.current = { x: e.clientX, y: e.clientY, from: open ? -BUTTON : 0, at: performance.now() };
    mode.current = 'maybe';
    swiped.current = false;
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    if (mode.current === 'off') return;
    const dx = e.clientX - start.current.x;
    const dy = e.clientY - start.current.y;
    if (mode.current === 'maybe') {
      if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) mode.current = 'off';
      if (Math.abs(dx) <= 8 || Math.abs(dx) <= Math.abs(dy)) return;
      mode.current = 'swipe';
      swiped.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    setDrag(Math.min(0, start.current.from + dx));
  };
  const up = (e: PointerEvent<HTMLElement>) => {
    const was = mode.current;
    mode.current = 'off';
    if (was !== 'swipe') return;
    setDrag(null);
    if (e.type !== 'pointerup') return;
    const dx = e.clientX - start.current.x;
    const at = start.current.from + dx;
    const speed = dx / Math.max(1, performance.now() - start.current.at); // px per ms, left is minus
    const width = boxRef.current?.offsetWidth || 320;
    if (at < -width * 0.55 || (dx < -90 && speed < -0.9)) onRemove();
    else onOpenChange(at < -BUTTON / 2 && speed < 0.3);
  };
  // A swipe isn't a tap, and tapping an open card only closes it again.
  const click = (e: MouseEvent) => {
    if (!swiped.current && !open) return;
    e.preventDefault();
    e.stopPropagation();
    if (!swiped.current) onOpenChange(false);
    swiped.current = false;
  };

  const rest = removing ? -(boxRef.current?.offsetWidth || 400) - GAP : open ? -BUTTON : peek ? -56 : 0;
  const x = drag ?? rest;
  const ease = drag === null ? '240ms cubic-bezier(0.32, 0.72, 0, 1)' : '0ms';
  return (
    <div ref={boxRef} className={`swipe-box relative overflow-hidden rounded-[16px] ${className}`}>
      <button
        type="button"
        aria-label="Remove notification"
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && onOpenChange(true)}
        onClick={onRemove}
        style={{ width: Math.max(0, -x - GAP), transition: `width ${ease}` }}
        className="absolute inset-y-0 right-0 overflow-hidden rounded-[16px] bg-[#e5383b] active:bg-[#c92a2d]"
      >
        <span
          className="absolute inset-y-0 left-1/2 -translate-x-1/2 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium"
          style={{ color: '#fff' }}
        >
          <Trash2 className="w-[18px] h-[18px]" />
          Remove
        </span>
      </button>
      <div
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onClickCapture={click}
        style={{ transform: `translateX(${x}px)`, transition: `transform ${ease}`, touchAction: 'pan-y' }}
        className="relative select-none"
      >
        {children}
      </div>
    </div>
  );
}
