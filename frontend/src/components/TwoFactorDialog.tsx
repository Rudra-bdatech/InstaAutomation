import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, Copy, Download, ShieldCheck } from 'lucide-react';
import { api, jsonBody } from '../api';
import { qrCode } from '../qr';
import AccountDialog, { PasswordInput, accountButton, accountInput } from './AccountDialog';
import CodeBoxes, { ResendCode } from './CodeBoxes';

/* The phone code at sign-in: turn it on (password, scan, first code, backup codes) or off. */

type Step = 'loading' | 'off' | 'mail' | 'scan' | 'codes' | 'on' | 'renew' | 'turnoff';

const quiet =
  'inline-flex flex-1 items-center justify-center gap-1.5 min-h-[44px] md:min-h-[36px] rounded-full md:rounded-lg bg-white/[0.06] px-3 text-sm text-zinc-200 hover:bg-white/[0.1]';
const note = 'text-[13px] leading-[19px] text-zinc-400';

function QrPicture({ text }: { text: string }) {
  const squares = useMemo(() => qrCode(text), [text]);
  if (!squares) return null;
  const n = squares.length;
  const path = squares.flatMap((row, r) => row.map((on, c) => (on ? `M${c + 4} ${r + 4}h1v1h-1z` : ''))).join('');
  // Always dark on white, also in dark mode: phones read that best.
  return (
    <svg
      viewBox={`0 0 ${n + 8} ${n + 8}`}
      role="img"
      aria-label="QR code to scan with your phone app"
      shapeRendering="crispEdges"
      className="mx-auto block h-[196px] w-[196px] rounded-xl"
    >
      <rect width="100%" height="100%" fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

/** The code from the phone, or one of the backup codes. */
function CodeInput({
  value,
  onChange,
  autoFocus,
  ...rest
}: {
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  bad: boolean;
  busy: boolean;
  autoSend?: boolean;
}) {
  const [backup, setBackup] = useState(false);
  return (
    <div className="space-y-2.5">
      {backup ? (
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Backup code"
          aria-label="Backup code"
          autoComplete="off"
          autoCapitalize="none"
          maxLength={16}
          required
          autoFocus
          className={accountInput}
        />
      ) : (
        <>
          <p className={note}>Code from the app on your phone:</p>
          <CodeBoxes
            value={value}
            onChange={onChange}
            label="6-digit code from the app"
            autoFocus={autoFocus}
            onBackupCode={(c) => {
              setBackup(true);
              onChange(c);
            }}
            {...rest}
          />
        </>
      )}
      <button
        type="button"
        onClick={() => {
          setBackup((b) => !b);
          onChange('');
        }}
        className="block w-full text-center text-[13px] text-zinc-400 hover:text-white"
      >
        {backup ? 'Use the code from my phone' : 'No phone? Use a backup code'}
      </button>
    </div>
  );
}

export default function TwoFactorDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>('loading');
  const [left, setLeft] = useState(0);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [key, setKey] = useState({ secret: '', uri: '' });
  const [backup, setBackup] = useState<string[]>([]);
  const [mailedTo, setMailedTo] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const go = (next: Step) => {
    setPassword('');
    setCode('');
    setError(null);
    setCopied(false);
    setStep(next);
  };

  const load = async () => {
    const res = await api('/api/auth/two-factor').catch(() => null);
    const data = res?.ok ? await res.json() : null;
    if (!data) return setError('Couldn’t reach the server. Close this and try again.');
    setLeft(data.backup_left);
    go(data.enabled ? 'on' : 'off');
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Send, and hand over the answer; anything wrong is shown. */
  const send = async (e: FormEvent | null, path: string, body: object, then: (data: any) => void): Promise<boolean> => {
    e?.preventDefault();
    if (busy) return false;
    setBusy(true);
    setError(null);
    const res = await api(`/api/auth/two-factor/${path}`, { method: 'POST', ...jsonBody(body) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (res?.ok) {
      then(data);
      return true;
    }
    const why = typeof data?.detail === 'string' ? data.detail : 'Check what you typed and try again.';
    if (res?.status === 400 && /code/i.test(why)) setCode('');
    setError(why);
    return false;
  };
  const showBackup = (data: { backup_codes: string[] }) => {
    setBackup(data.backup_codes);
    go('codes');
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(backup.join('\n'));
      setCopied(true);
    } catch {
      setError('Couldn’t copy. Write them down or download them.');
    }
  };
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([`HelpAssist backup codes. Each one works once.\r\n\r\n${backup.join('\r\n')}\r\n`], { type: 'text/plain' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'helpassist-backup-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const wrongCode = Boolean(error) && /code/i.test(error ?? '') && !code;
  const problem = error && <p className="text-xs text-rose-300" role="alert">{error}</p>;
  const title = step === 'codes' ? 'Save your backup codes' : 'Phone code';

  return (
    <AccountDialog title={title} onClose={onClose} stay={step === 'codes'}>
      {(close, phone) => (
        <>
          {step === 'loading' && (problem || <div className="h-24" aria-busy="true" />)}

          {step === 'off' && (
            <form className="space-y-3" onSubmit={(e) => send(e, 'setup', { password }, (d) => {
              if (d.status === 'email_code') {
                setMailedTo(d.to); // the password stays: it is sent again with the code
                setStep('mail');
                return;
              }
              setKey(d);
              go('scan');
            })}>
              <p className={note}>
                After your password, HelpAssist also asks for a 6-digit code from your phone. Someone who finds out your
                password still can’t get in.
              </p>
              <p className={note}>
                You need a free app such as Google Authenticator or Microsoft Authenticator. First, type your password.
              </p>
              <PasswordInput value={password} onChange={setPassword} placeholder="Your password" autoComplete="current-password" autoFocus={!phone} />
              {problem}
              <button type="submit" disabled={busy} className={accountButton}>{busy ? 'Checking…' : 'Continue'}</button>
            </form>
          )}

          {step === 'mail' && (
            <form className="space-y-3" onSubmit={(e) => send(e, 'setup', { password, email_code: code }, (d) => { setKey(d); go('scan'); })}>
              <p className={note}>
                We sent a code to <span className="text-zinc-200">{mailedTo}</span>. Type or paste it here to go on.
              </p>
              <div className="py-2">
                <CodeBoxes value={code} onChange={setCode} label="6-digit code from the email" autoFocus={!phone} bad={wrongCode} busy={busy} />
              </div>
              {problem}
              <button type="submit" disabled={busy} className={accountButton}>{busy ? 'Checking…' : 'Continue'}</button>
              <ResendCode
                onResend={() => {
                  setCode('');
                  return send(null, 'setup', { password }, () => undefined);
                }}
                onRestart={() => go('off')}
              />
            </form>
          )}

          {step === 'scan' && (
            <form className="space-y-3" onSubmit={(e) => send(e, 'enable', { code }, showBackup)}>
              <p className={note}>1. In the app on your phone, tap + and scan this:</p>
              <QrPicture text={key.uri} />
              <p className={`${note} text-center`}>
                Can’t scan? Type this key:
                <span className="mt-1 block select-all break-all font-mono text-[12.5px] text-zinc-200">
                  {key.secret.match(/.{1,4}/g)?.join(' ')}
                </span>
              </p>
              <p className={note}>2. Type the code the app shows:</p>
              <CodeBoxes value={code} onChange={setCode} label="6-digit code from the app" autoFocus={!phone} bad={wrongCode} busy={busy} />
              {problem}
              <button type="submit" disabled={busy} className={accountButton}>{busy ? 'Checking…' : 'Turn on'}</button>
            </form>
          )}

          {step === 'codes' && (
            <div className="space-y-3">
              <p className={note}>
                Lost your phone? One of these gets you in. Each works once, and they are shown only now, so keep them
                somewhere safe.
              </p>
              <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-xl bg-white/[0.04] px-4 py-3 text-center font-mono text-[14px] text-white">
                {backup.map((c) => <li key={c} className="select-all">{c}</li>)}
              </ul>
              <div className="flex gap-2">
                <button type="button" onClick={copy} className={quiet}>
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? 'Copied' : 'Copy'}
                </button>
                <button type="button" onClick={download} className={quiet}><Download className="h-4 w-4" /> Download</button>
              </div>
              {problem}
              <button type="button" onClick={() => { setLeft(backup.length); setBackup([]); go('on'); }} className={accountButton}>
                I saved them
              </button>
            </div>
          )}

          {step === 'on' && (
            <div className="space-y-4">
              <p className="flex items-center gap-2 text-sm text-emerald-300">
                <ShieldCheck className="h-4 w-4 shrink-0" /> On. Signing in asks for a code from your phone.
              </p>
              <p className={left < 3 ? 'text-[13px] text-amber-400' : note}>
                {left} backup {left === 1 ? 'code' : 'codes'} left.
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => go('renew')} className={quiet}>New backup codes</button>
                <button type="button" onClick={() => go('turnoff')} className={quiet}>Turn off</button>
              </div>
              <button type="button" onClick={close} className={accountButton}>Done</button>
            </div>
          )}

          {step === 'renew' && (
            <form className="space-y-3" onSubmit={(e) => send(e, 'backup-codes', { code }, showBackup)}>
              <p className={note}>You get eight new codes, and the old ones stop working.</p>
              <CodeInput value={code} onChange={setCode} autoFocus={!phone} bad={wrongCode} busy={busy} />
              {problem}
              <button type="submit" disabled={busy} className={accountButton}>{busy ? 'Checking…' : 'Make new codes'}</button>
              <button type="button" onClick={() => go('on')} className="block w-full text-center text-[13px] text-zinc-400 hover:text-white">Back</button>
            </form>
          )}

          {step === 'turnoff' && (
            <form className="space-y-3" onSubmit={(e) => send(e, 'disable', { password, code }, () => go('off'))}>
              <p className={note}>Signing in will ask only for your password again.</p>
              <PasswordInput value={password} onChange={setPassword} placeholder="Your password" autoComplete="current-password" autoFocus={!phone} />
              <CodeInput value={code} onChange={setCode} bad={wrongCode} busy={busy} autoSend={false} />
              {problem}
              <button type="submit" disabled={busy} className={accountButton}>{busy ? 'Checking…' : 'Turn off'}</button>
              <button type="button" onClick={() => go('on')} className="block w-full text-center text-[13px] text-zinc-400 hover:text-white">Back</button>
            </form>
          )}
        </>
      )}
    </AccountDialog>
  );
}
