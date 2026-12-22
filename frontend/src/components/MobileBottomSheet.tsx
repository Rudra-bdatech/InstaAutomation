import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import OverlayScrollbar from './OverlayScrollbar';

interface MobileBottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}

/**
 * Apple-style bottom sheet for mobile viewports: slides up smoothly from the
 * bottom edge with a dimmed backdrop and slides back down on dismiss.
 */
export function MobileBottomSheet({ open, onClose, title, children }: MobileBottomSheetProps) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => setShown(true));
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    }
    setShown(false);
    const timer = window.setTimeout(() => setMounted(false), 320);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!mounted) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mounted, onClose]);

  if (!mounted || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-end justify-center md:hidden">
      <div
        aria-hidden="true"
        onClick={onClose}
        className={`fixed inset-0 bg-black/60 backdrop-blur-[2px] transition-opacity duration-300 ease-out ${
          shown ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title || 'Menu'}
        style={{
          paddingBottom: 'max(1rem, env(safe-area-inset-bottom))',
          transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)',
        }}
        className={`relative z-10 w-full max-h-[82dvh] flex flex-col rounded-t-[26px] border-t border-white/[0.12] bg-[#16171b]/95 backdrop-blur-2xl shadow-2xl transition-transform duration-300 will-change-transform motion-reduce:transition-opacity motion-reduce:duration-100 motion-reduce:translate-y-0 ${
          shown ? 'translate-y-0 opacity-100' : 'translate-y-full motion-reduce:opacity-0'
        }`}
      >
        <div className="flex flex-col items-center pt-2.5 pb-1 shrink-0">
          <span className="w-9 h-1 rounded-full bg-white/20" />
        </div>
        {title && (
          <div className="flex items-center justify-between px-4 pb-2.5 pt-1 border-b border-white/[0.07] shrink-0">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              {title}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="w-7 h-7 rounded-full bg-white/[0.08] hover:bg-white/[0.14] flex items-center justify-center text-zinc-300"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <div className="overflow-y-auto no-scrollbar relative overscroll-contain px-2 py-2">{children}<OverlayScrollbar />
        </div>
      </div>
    </div>,
    document.body,
  );
}
