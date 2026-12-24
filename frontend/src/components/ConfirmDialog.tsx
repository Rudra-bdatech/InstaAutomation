import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { MobileBottomSheet } from './MobileBottomSheet';
import { usePhone } from './SwipeChatRow';

/** Apple-style question with Cancel and a confirm button: a centred card, or on a phone a sheet
 * that slides up. */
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
  const phone = usePhone();
  // Keep the words while the sheet slides away.
  const last = useRef({ title, message, confirmLabel, destructive });
  if (open) last.current = { title, message, confirmLabel, destructive };

  useEffect(() => {
    if (!open || phone) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onCancel, phone]);

  if (phone) {
    const shown = last.current;
    return (
      <MobileBottomSheet
        open={open}
        onClose={onCancel}
        label={shown.title}
        header={
          <div className="px-5 pb-3">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-white [overflow-wrap:anywhere]">{shown.title}</h2>
            {shown.message && (
              <p className="text-[13px] leading-relaxed text-zinc-400 mt-1 [overflow-wrap:anywhere]">{shown.message}</p>
            )}
          </div>
        }
      >
        <div className="grid grid-cols-2 gap-2 px-3 pb-1">
          <button
            type="button"
            onClick={onCancel}
            className="apple-press min-h-[44px] rounded-full text-sm font-medium bg-white/[0.08] text-zinc-100"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`apple-press min-h-[44px] rounded-full text-sm font-medium text-white ${
              shown.destructive ? 'bg-rose-500' : 'bg-sky-500'
            }`}
          >
            {shown.confirmLabel}
          </button>
        </div>
      </MobileBottomSheet>
    );
  }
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
