import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { MobileBottomSheet } from './MobileBottomSheet';
import { useSlideAway } from './PopUp';

/* The small window for one's own account (password, phone code): a sheet on phones. */

export const accountInput =
  'w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 outline-none focus:border-zinc-500';
export const accountButton =
  'w-full min-h-[44px] md:min-h-0 rounded-full md:rounded-lg bg-white py-2 text-sm font-semibold text-[#0a0a0a] hover:bg-zinc-200 disabled:opacity-60';

export function PasswordInput({
  value,
  onChange,
  placeholder,
  autoComplete,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  autoComplete: string;
  autoFocus?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input
        type={shown ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        autoComplete={autoComplete}
        required
        autoFocus={autoFocus}
        className={`${accountInput} pr-10`}
      />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={shown ? `Hide ${placeholder.toLowerCase()}` : `Show ${placeholder.toLowerCase()}`}
        className="absolute inset-y-0 right-1.5 my-auto flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06]"
      >
        {shown ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </div>
  );
}

/** A 6-digit code that was sent by email. */
export function MailCodeInput({
  value,
  onChange,
  label = '6-digit code from the email',
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  autoFocus?: boolean;
}) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={label}
      aria-label={label}
      inputMode="numeric"
      autoComplete="one-time-code"
      minLength={6}
      maxLength={10}
      required
      autoFocus={autoFocus}
      className={accountInput}
    />
  );
}

export default function AccountDialog({
  title,
  onClose,
  stay = false,
  children,
}: {
  title: string;
  onClose: () => void;
  /** Don't close by a click beside it (there is something to save first). */
  stay?: boolean;
  children: (close: () => void, phone: boolean) => ReactNode;
}) {
  const { phone, open, close } = useSlideAway(onClose);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (phone || stay) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phone, stay]);
  if (phone) {
    return (
      <MobileBottomSheet
        open={open}
        onClose={() => !stay && close()}
        label={title}
        header={<h2 className="px-5 pb-2 text-[17px] font-semibold tracking-tight text-white">{title}</h2>}
      >
        <div className="px-3 pb-1">{children(close, true)}</div>
      </MobileBottomSheet>
    );
  }
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => !stay && e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-[380px] max-h-full overflow-y-auto rounded-[22px] border border-white/[0.08] bg-[#16171b] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[15px] font-semibold text-white">{title}</h2>
          {!stay && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06]"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        {children(onClose, false)}
      </div>
    </div>
  );
}
