import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { MobileBottomSheet } from './MobileBottomSheet';
import { usePhone } from './SwipeChatRow';

/** For a pop-up its parent removes as soon as it closes: on a phone it slides away first. */
export function useSlideAway(onClose: () => void) {
  const phone = usePhone();
  const [open, setOpen] = useState(true);
  const timer = useRef<number | undefined>(undefined);
  const done = useRef(onClose);
  done.current = onClose;
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const close = useCallback(() => {
    if (!phone) return done.current();
    setOpen(false);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => done.current(), 320);
  }, [phone]);
  return { phone, open, close };
}

/** A pop-up: a card in the middle on a computer, a sheet that slides up on a phone. */
export function PopUp({
  open,
  onClose,
  label,
  header,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  /** The top part. On a phone it can be pulled down to close. */
  header: ReactNode;
  /** The card on a computer. */
  className: string;
  children: ReactNode;
}) {
  const phone = usePhone();
  // Keep showing the same thing while the sheet slides away.
  const last = useRef({ label, header, children });
  if (open) last.current = { label, header, children };
  if (phone) {
    const shown = last.current;
    return (
      <MobileBottomSheet open={open} onClose={onClose} label={shown.label} header={shown.header}>
        <div className="-mx-2">{shown.children}</div>
      </MobileBottomSheet>
    );
  }
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
      className="apple-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
    >
      <div onClick={(e) => e.stopPropagation()} className={className}>
        {header}
        {children}
      </div>
    </div>
  );
}
