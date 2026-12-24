import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Something that opens in the page: what is below glides down for it, and back up as it closes. */
export function Unfold({ open, className = '', children }: { open: boolean; className?: string; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  // Keep showing the same thing while it closes.
  const last = useRef(children);
  if (open) last.current = children;
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setMounted(false), 300);
    return () => window.clearTimeout(timer);
  }, [open]);
  if (!open && !mounted) return null;
  return (
    <div ref={(el) => el?.toggleAttribute('inert', !open)} className={`unfold ${className}`} data-open={open}>
      <div>{last.current}</div>
    </div>
  );
}
