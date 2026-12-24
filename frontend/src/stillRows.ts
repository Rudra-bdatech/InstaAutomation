import { useLayoutEffect } from 'react';

/**
 * Selecting moves every row aside for its tick. Rows out of sight change at once instead: moving
 * them too is work nobody sees, and it made a slower computer stutter ([data-still] in index.css).
 */
export function useStillRows(selecting: boolean) {
  useLayoutEffect(() => {
    const far = Array.from(document.querySelectorAll<HTMLElement>('[data-thread], .contact-row')).filter((row) => {
      const r = row.getBoundingClientRect();
      return r.bottom < -60 || r.top > window.innerHeight + 60;
    });
    for (const row of far) row.dataset.still = '';
    const done = () => far.forEach((row) => delete row.dataset.still);
    const timer = window.setTimeout(done, 400);
    return () => {
      window.clearTimeout(timer);
      done();
    };
  }, [selecting]);
}
