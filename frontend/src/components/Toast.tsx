import { createPortal } from 'react-dom';

/** A short message at the bottom of the screen, with one thing to press (Undo). */
export function Toast({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  return createPortal(
    <div
      role="status"
      className="fixed z-[110] left-1/2 -translate-x-1/2 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] md:bottom-6 w-max max-w-[calc(100vw-2rem)]"
    >
      <div className="ios-view-push flex items-center gap-3 rounded-[22px] bg-[#2a2a2e] border border-white/[0.1] shadow-[0_12px_40px_rgba(0,0,0,0.45)] pl-4 pr-1.5 min-h-[44px] text-[13px] text-white">
        <span className="py-2 pr-2.5">{text}</span>
        {action && (
          <button
            type="button"
            onClick={onAction}
            className="apple-press shrink-0 min-h-[36px] px-3.5 rounded-full font-semibold text-sky-400 hover:bg-white/[0.07]"
          >
            {action}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
