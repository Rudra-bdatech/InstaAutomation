import { useEffect, useState } from 'react';

/** Keeps a popover mounted briefly while its Apple closing animation plays. */
export function useAnimatedOpen(open: boolean, ms = 180) {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) return;
    setClosing(true);
    const t = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, ms);
    return () => window.clearTimeout(t);
  }, [open, mounted, ms]);
  return { mounted, closing };
}
