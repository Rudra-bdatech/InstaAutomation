import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react';
import { ChevronDown } from 'lucide-react';

export interface LatestHandle {
  /** The chat is at its newest message, so new ones scroll into view by themselves. */
  following: () => boolean;
  /** Go along with new messages again (the chat was opened, or you wrote something). */
  follow: () => void;
  /** This many arrived while reading further up. */
  missed: (count: number) => void;
}

/** This close to the end still counts as being there (the same in the website chat). */
const NEAR_PX = 64;

/**
 * The round button above the reply box that brings you back to the newest message, like in the
 * website chat. It keeps its own state, so scrolling never draws the whole Inbox again.
 */
export const JumpToLatest = forwardRef<LatestHandle, { boxRef: RefObject<HTMLElement | null> }>(
  function JumpToLatest({ boxRef }, ref) {
    const following = useRef(true);
    const gliding = useRef(false);
    const [away, setAway] = useState(false);
    const [missed, setMissed] = useState(0);

    const arrived = () => {
      following.current = true;
      setAway(false);
      setMissed(0);
    };

    useImperativeHandle(ref, () => ({
      following: () => following.current,
      follow: arrived,
      missed: (count) => setMissed((n) => n + count),
    }));

    useEffect(() => {
      const box = boxRef.current;
      if (!box) return;
      const onScroll = () => {
        if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_PX) {
          gliding.current = false;
          arrived();
        } else if (!gliding.current) {
          following.current = false;
          setAway(true);
        }
      };
      // Someone takes over while it glides down.
      const stop = () => {
        gliding.current = false;
      };
      // The keyboard opened, the reply box grew or a photo came in: stay at the newest message.
      const stay = () => {
        if (following.current && !gliding.current) box.scrollTop = box.scrollHeight;
      };
      const size = new ResizeObserver(stay);
      size.observe(box);
      box.addEventListener('load', stay, true);
      box.addEventListener('scroll', onScroll, { passive: true });
      box.addEventListener('wheel', stop, { passive: true });
      box.addEventListener('touchstart', stop, { passive: true });
      box.addEventListener('pointerdown', stop, { passive: true });
      return () => {
        size.disconnect();
        box.removeEventListener('load', stay, true);
        box.removeEventListener('scroll', onScroll);
        box.removeEventListener('wheel', stop);
        box.removeEventListener('touchstart', stop);
        box.removeEventListener('pointerdown', stop);
      };
    }, [boxRef]);

    const jump = () => {
      const box = boxRef.current;
      if (!box) return;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      gliding.current = !still;
      arrived();
      // From far back, only the last bit glides: flying past hundreds of messages can't be smooth.
      const far = box.scrollHeight - box.clientHeight * 3;
      if (box.scrollTop < far) box.scrollTop = far;
      box.scrollTo({ top: box.scrollHeight, behavior: still ? 'auto' : 'smooth' });
    };

    return (
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()} // keeps the phone's keyboard open
        onClick={jump}
        aria-label={missed ? `Jump to latest, ${missed} new` : 'Jump to latest message'}
        title="Jump to latest"
        className="jump-latest"
        data-show={away}
      >
        <ChevronDown aria-hidden className="block w-5 h-5" strokeWidth={2.2} />
        {missed > 0 && <span className="jump-latest-count">{missed > 9 ? '9+' : missed}</span>}
      </button>
    );
  },
);
