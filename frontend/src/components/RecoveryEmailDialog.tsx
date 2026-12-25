import { useEffect, useState, type FormEvent } from 'react';
import { MailCheck } from 'lucide-react';
import { api, jsonBody } from '../api';
import AccountDialog, { PasswordInput, accountButton, accountInput } from './AccountDialog';
import CodeBoxes, { ResendCode } from './CodeBoxes';

/* Main admin only: the address that must confirm password changes, and gets the reset link. */

const note = 'text-[13px] leading-[19px] text-zinc-400';

export default function RecoveryEmailDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<'loading' | 'form' | 'codes' | 'set'>('loading');
  const [saved, setSaved] = useState('');
  const [canSend, setCanSend] = useState(true);
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState({ to: '', old: '' });
  const [code, setCode] = useState('');
  const [oldCode, setOldCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await api('/api/auth/recovery-email').catch(() => null);
      const data = res?.ok ? await res.json() : null;
      if (!data) return setError('Couldn’t reach the server. Close this and try again.');
      setSaved(data.email);
      setCanSend(data.can_send);
      setStep(data.email ? 'set' : 'form');
    })();
  }, []);

  const send = async (e: FormEvent | null, path: string, body: object, then: (data: any) => void): Promise<boolean> => {
    e?.preventDefault();
    if (busy) return false;
    setBusy(true);
    setError(null);
    const res = await api(`/api/auth/recovery-email${path}`, { method: 'POST', ...jsonBody(body) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (res?.ok) {
      then(data);
      return true;
    }
    if (res?.status === 400 && path) {
      setCode('');
      setOldCode('');
    }
    setError(typeof data?.detail === 'string' ? data.detail : 'Check what you typed and try again.');
    return false;
  };
  const restart = () => {
    setPassword('');
    setCode('');
    setOldCode('');
    setError(null);
    setStep('form');
  };

  const problem = error && <p className="text-xs text-rose-300" role="alert">{error}</p>;

  return (
    <AccountDialog title="Recovery email" onClose={onClose}>
      {(close, phone) => (
        <>
          {step === 'loading' && (problem || <div className="h-24" aria-busy="true" />)}

          {step === 'form' && (
            <form
              className="space-y-3"
              onSubmit={(e) => send(e, '', { password, email }, (d) => { setSent(d); setStep('codes'); })}
            >
              <p className={note}>
                {saved
                  ? 'We send a code to your present address and one to the new address. You need both.'
                  : 'Changing the admin password will then need a code sent to this address, and “Forgot password?” will work for this account.'}
              </p>
              {!saved && (
                <p className={note}>Do others know the admin password? Change it first, so only you can set this email.</p>
              )}
              {!canSend && <p className="text-[13px] text-amber-400">This server can’t send emails yet, so this won’t work.</p>}
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={saved ? 'New email address' : 'Your email address'}
                aria-label={saved ? 'New email address' : 'Your email address'}
                autoComplete="email"
                maxLength={254}
                required
                autoFocus={!phone}
                className={accountInput}
              />
              <PasswordInput value={password} onChange={setPassword} placeholder="Admin password" autoComplete="current-password" />
              {problem}
              <button type="submit" disabled={busy || !canSend} className={accountButton}>
                {busy ? 'Sending…' : saved ? 'Send the codes' : 'Send the code'}
              </button>
            </form>
          )}

          {step === 'codes' && (
            <form
              className="space-y-3"
              onSubmit={(e) =>
                send(e, '/confirm', { code, old_code: oldCode }, (d) => {
                  setSaved(d.email);
                  setPassword('');
                  setEmail('');
                  setCode('');
                  setOldCode('');
                  setStep('set');
                })
              }
            >
              <p className={note}>
                We sent a code to <span className="text-zinc-200">{sent.to}</span>
                {sent.old && <> and another to <span className="text-zinc-200">{sent.old}</span></>}. Type or paste{' '}
                {sent.old ? 'both' : 'it'} here.
              </p>
              {sent.old && (
                <div className="space-y-2 pt-1">
                  <p className={note}>Code sent to {sent.old}</p>
                  <CodeBoxes value={oldCode} onChange={setOldCode} label={`Code sent to ${sent.old}`} autoFocus={!phone} bad={Boolean(error) && !oldCode} busy={busy} />
                </div>
              )}
              <div className={sent.old ? 'space-y-2 pb-2' : 'py-2'}>
                {sent.old && <p className={note}>Code sent to {sent.to}</p>}
                <CodeBoxes value={code} onChange={setCode} label={`Code sent to ${sent.to}`} autoFocus={!phone && !sent.old} bad={Boolean(error) && !code && !sent.old} busy={busy} />
              </div>
              {problem}
              <button type="submit" disabled={busy} className={accountButton}>{busy ? 'Checking…' : 'Save this email'}</button>
              <ResendCode
                onResend={() => {
                  setCode('');
                  setOldCode('');
                  return send(null, '', { password, email }, setSent);
                }}
                onRestart={restart}
              />
            </form>
          )}

          {step === 'set' && (
            <div className="space-y-4">
              <p className="flex items-center gap-2 text-sm text-emerald-300">
                <MailCheck className="h-4 w-4 shrink-0" /> <span className="[overflow-wrap:anywhere]">{saved}</span>
              </p>
              <p className={note}>Changing the password or setting up the phone code needs a code sent to this address.</p>
              <button type="button" onClick={close} className={accountButton}>Done</button>
              <button type="button" onClick={restart} className="block w-full text-center text-[13px] text-zinc-400 hover:text-white">
                Use another email
              </button>
            </div>
          )}
        </>
      )}
    </AccountDialog>
  );
}
