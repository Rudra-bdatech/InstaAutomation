import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

/** Apple-style alert: a centred card with a title, a short message, Cancel and a confirm button. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Delete',
  destructive = true,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;
  return createPortal(
    <div
      onClick={onCancel}
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-[3px] flex items-center justify-center p-4 apple-backdrop"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[19rem] rounded-2xl bg-[#232327] border border-white/[0.08] shadow-[0_24px_60px_rgba(0,0,0,0.5)] p-5 text-center apple-enter"
      >
        <h2 id="confirm-title" className="text-[15px] font-semibold tracking-[-0.01em] text-white">
          {title}
        </h2>
        {message && <p className="text-[13px] leading-snug text-zinc-400 mt-1.5">{message}</p>}
        <div className="grid grid-cols-2 gap-2 mt-5">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="apple-press h-9 rounded-full text-sm font-medium bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`apple-press h-9 rounded-full text-sm font-medium text-white ${
              destructive ? 'bg-rose-500 hover:bg-rose-600' : 'bg-sky-500 hover:bg-sky-600'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
