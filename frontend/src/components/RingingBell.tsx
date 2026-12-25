import { forwardRef, useImperativeHandle, useRef, useState } from 'react';

/**
 * The notification bell. Hollow when there is nothing new, solid with a red number when there
 * is. `ring()` swings it like a real bell: the clapper lags behind, and two sound waves go out.
 */
export interface BellHandle {
  /** `soft` is the small swing for opening the panel yourself. */
  ring: (soft?: boolean) => void;
}

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const SWING = [0, 21, -18, 14, -10, 6, -3, 0];

/** The red number. `inRow` stands at the end of a labelled row instead of on the bell's corner. */
export function BellCount({ count, inRow = false }: { count: number; inRow?: boolean }) {
  // The number stays readable while the badge shrinks away.
  const [last, setLast] = useState(count);
  if (count > 0 && count !== last) setLast(count);
  return (
    <span aria-hidden className={`nb-badge ${inRow ? 'nb-in-row' : last > 99 ? 'nb-long' : ''} ${count > 0 ? '' : 'nb-none'}`}>
      <span key={last} className="nb-number">{last > 99 ? '99+' : last}</span>
    </span>
  );
}

export const RingingBell = forwardRef<BellHandle, { count: number; active: boolean; hideCount?: boolean }>(function RingingBell(
  { count, active, hideCount = false },
  handle,
) {
  const bell = useRef<SVGGElement>(null);
  const clapper = useRef<SVGPathElement>(null);
  const waves = useRef<SVGGElement>(null);

  useImperativeHandle(handle, () => ({
    ring(soft = false) {
      if (still() || !bell.current?.animate) return;
      const power = soft ? 0.55 : 1;
      const timing: KeyframeAnimationOptions = { duration: soft ? 700 : 1100 };
      const swing = (el: SVGElement | null, frames: Keyframe[], extra: KeyframeAnimationOptions = {}) => {
        el?.getAnimations().forEach((a) => a.cancel()); // rung again while still swinging
        el?.animate(frames.map((f) => ({ easing: 'ease-in-out', ...f })), { ...timing, ...extra });
      };
      swing(bell.current, SWING.map((deg) => ({ transform: `rotate(${deg * power}deg)` })));
      swing(clapper.current, SWING.map((deg) => ({ transform: `translateX(${(deg / 7) * power}px)` })), { delay: 45 });
      if (soft) return;
      const out = { opacity: 0, transform: 'scale(1.12)' };
      swing(waves.current, [
        { opacity: 0, transform: 'scale(0.8)' },
        { opacity: 0.9, transform: 'scale(0.95)', offset: 0.14 },
        { ...out, offset: 0.42 },
        { opacity: 0, transform: 'scale(0.8)', offset: 0.43 },
        { opacity: 0.6, transform: 'scale(0.95)', offset: 0.56 },
        out,
      ]);
    },
  }));

  const filled = count > 0 || active;
  return (
    <span aria-hidden className="ri relative shrink-0">
      <svg viewBox="0 0 24 24" className="nb w-5 h-5 overflow-visible" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <g ref={waves} className="nb-waves" strokeWidth="1.7">
          <path d="M2.2 4.2a9 9 0 0 0-1.7 4.6" />
          <path d="M21.8 4.2a9 9 0 0 1 1.7 4.6" />
        </g>
        <g ref={bell} className="nb-bell">
          <path ref={clapper} d="M9.7 20.3a2.5 2.5 0 0 0 4.6 0" />
          <path d="M12 3a6 6 0 0 0-6 6c0 3.3-.8 5.1-2 6.6-.6.8-.1 1.9.9 1.9h14.2c1 0 1.5-1.1.9-1.9-1.2-1.5-2-3.3-2-6.6a6 6 0 0 0-6-6Z" className={`nb-body ${filled ? 'nb-full' : ''}`} />
        </g>
      </svg>
      {!hideCount && <BellCount count={count} />}
    </span>
  );
});
