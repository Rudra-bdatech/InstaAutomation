import { useEffect, useRef, useState } from 'react';

const EVERY = 3600; // ms each word stays

/**
 * The grey hint inside an empty search box: "Messages" slides up and the next one follows. No
 * "Search" in front, the magnifying glass beside it says that. Calm on purpose: one small move every few
 * seconds, and none while the box is in use, the tab is hidden, or the person asked for less motion.
 * `opensReady`: a box that opens with the cursor already in it, so that doesn't count as in use.
 */
export function SearchHints({
  words,
  opensReady = false,
  className = '',
}: {
  words: string[];
  opensReady?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState({ now: 0, last: -1 });
  useEffect(() => {
    if (words.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => {
      const box = ref.current?.parentElement?.querySelector('input');
      if (document.hidden || (!opensReady && box === document.activeElement)) return;
      setAt((c) => ({ now: (c.now + 1) % words.length, last: c.now % words.length }));
    }, EVERY);
    return () => window.clearInterval(timer);
  }, [opensReady, words.length]);
  return (
    <span ref={ref} aria-hidden className={`search-hints pointer-events-none absolute inset-y-0 flex items-center text-zinc-500 ${className}`}>
      <span className="search-hints-words">
        {at.last >= 0 && (
          <span key={`out-${at.last}-${at.now}`} className="search-hint-out">
            {words[at.last % words.length]}
          </span>
        )}
        <span key={at.now} className={at.last >= 0 ? 'search-hint-in' : undefined}>
          {words[at.now % words.length]}
        </span>
      </span>
    </span>
  );
}
