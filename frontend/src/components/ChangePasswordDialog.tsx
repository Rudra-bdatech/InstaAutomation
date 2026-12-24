import { useState } from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { MobileBottomSheet } from './MobileBottomSheet';
import { useSlideAway } from './PopUp';

const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-lg px-3 pr-10 py-2 text-base md:text-sm text-white placeholder-zinc-500 outline-none focus:border-zinc-500';

function PasswordInput({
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
        autoComplete={autoComplete}
        required
        autoFocus={autoFocus}
        className={inputCls}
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

export default function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const { phone, open, close } = useSlideAway(onClose);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.length < 8) return setError('Use at least 8 characters.');
    if (next !== again) return setError('The two new passwords don’t match.');
    setBusy(true);
    const res = await api('/api/auth/password', {
      method: 'POST',
      ...jsonBody({ current_password: current, new_password: next }),
    });
    setBusy(false);
    if (res.ok) {
      setDone(true);
      return;
    }
    const data = await res.json().catch(() => null);
    setError(typeof data?.detail === 'string' ? data.detail : 'Could not change the password.');
  };

  const body = done ? (
          <div className="space-y-4">
            <p className="text-sm text-emerald-300">Password changed. Use the new one next time you sign in.</p>
            <button
              type="button"
              onClick={close}
              className="w-full min-h-[44px] md:min-h-0 rounded-full md:rounded-lg bg-white py-2 text-sm font-semibold text-[#0a0a0a] hover:bg-zinc-200"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <PasswordInput
              value={current}
              onChange={setCurrent}
              placeholder="Current password"
              autoComplete="current-password"
              autoFocus={!phone}
            />
            <PasswordInput
              value={next}
              onChange={setNext}
              placeholder="New password (8+ characters)"
              autoComplete="new-password"
            />
            <PasswordInput
              value={again}
              onChange={setAgain}
              placeholder="New password again"
              autoComplete="new-password"
            />
            {error && <p className="text-xs text-rose-300" role="alert">{error}</p>}
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[44px] md:min-h-0 rounded-full md:rounded-lg bg-white py-2 text-sm font-semibold text-[#0a0a0a] hover:bg-zinc-200 disabled:opacity-60"
            >
              {busy ? 'Saving…' : 'Change password'}
            </button>
          </form>
        );

  if (phone) {
    return (
      <MobileBottomSheet
        open={open}
        onClose={close}
        label="Change password"
        header={<h2 className="px-5 pb-2 text-[17px] font-semibold tracking-tight text-white">Change password</h2>}
      >
        <div className="px-3 pb-1">{body}</div>
      </MobileBottomSheet>
    );
  }
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Change password"
        className="w-full max-w-[380px] rounded-[22px] border border-white/[0.08] bg-[#16171b] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[15px] font-semibold text-white">Change password</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {body}
      </div>
    </div>
  );
}
