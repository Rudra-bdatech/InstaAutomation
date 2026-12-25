import { useState } from 'react';
import { api, jsonBody } from '../api';
import AccountDialog, { MailCodeInput, PasswordInput, accountButton } from './AccountDialog';

export default function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // Main admin with a recovery email: where the code went, and what they typed.
  const [mailedTo, setMailedTo] = useState('');
  const [mailCode, setMailCode] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.length < 8) return setError('Use at least 8 characters.');
    if (next !== again) return setError('The two new passwords don’t match.');
    setBusy(true);
    const res = await api('/api/auth/password', {
      method: 'POST',
      ...jsonBody({ current_password: current, new_password: next, email_code: mailedTo ? mailCode : '' }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (res?.ok) {
      if (data?.status === 'email_code') setMailedTo(data.to);
      else setDone(true);
      return;
    }
    setError(typeof data?.detail === 'string' ? data.detail : 'Could not change the password.');
  };

  return (
    <AccountDialog title="Change password" onClose={onClose}>
      {(close, phone) =>
        done ? (
          <div className="space-y-4">
            <p className="text-sm text-emerald-300">Password changed. Use the new one next time you sign in.</p>
            <button type="button" onClick={close} className={accountButton}>
              Done
            </button>
          </div>
        ) : mailedTo ? (
          <form onSubmit={submit} className="space-y-3">
            <p className="text-[13px] leading-[19px] text-zinc-400">
              We sent a code to <span className="text-zinc-200">{mailedTo}</span>. Type it here to change the password. It
              can take a minute to arrive.
            </p>
            <MailCodeInput value={mailCode} onChange={setMailCode} autoFocus={!phone} />
            {error && <p className="text-xs text-rose-300" role="alert">{error}</p>}
            <button type="submit" disabled={busy} className={accountButton}>
              {busy ? 'Checking…' : 'Change password'}
            </button>
            <button
              type="button"
              onClick={() => {
                setMailedTo('');
                setMailCode('');
                setError(null);
              }}
              className="block w-full text-center text-[13px] text-zinc-400 hover:text-white"
            >
              Start again
            </button>
          </form>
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
            <PasswordInput value={again} onChange={setAgain} placeholder="New password again" autoComplete="new-password" />
            {error && <p className="text-xs text-rose-300" role="alert">{error}</p>}
            <button type="submit" disabled={busy} className={accountButton}>
              {busy ? 'Saving…' : 'Change password'}
            </button>
          </form>
        )
      }
    </AccountDialog>
  );
}
