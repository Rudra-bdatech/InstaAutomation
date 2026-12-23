import { useEffect, useState } from 'react';

const EVERY = 3600; // ms each word stays

/**
 * The grey hint inside an empty search box: "Messages" slides up and the next one follows. No
 * "Search" in front, the magnifying glass beside it says that. Calm on purpose: one small move every few seconds, and none while the box
 * is in use, the tab is hidden, or the person asked for less motion.
 */
export function SearchHints({ words, still, className = '' }: { words: string[]; still: boolean; className?: string }) {
  const [at, setAt] = useState({ now: 0, last: -1 });
  useEffect(() => {
    if (still || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setAt((c) => ({ now: (c.now + 1) % words.length, last: c.now }));
    }, EVERY);
    return () => window.clearInterval(timer);
  }, [still, words.length]);
  return (
    <span aria-hidden className={`search-hints pointer-events-none absolute inset-y-0 flex items-center text-zinc-500 ${className}`}>
      <span className="search-hints-words">
        {at.last >= 0 && (
          <span key={`out-${at.last}-${at.now}`} className="search-hint-out">
            {words[at.last]}
          </span>
        )}
        <span key={at.now} className={at.last >= 0 ? 'search-hint-in' : undefined}>
          {words[at.now]}
        </span>
      </span>
    </span>
  );
}
