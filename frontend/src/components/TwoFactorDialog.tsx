import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, ShieldOff, X } from 'lucide-react';
import { api, jsonBody } from '../api';

// A QR code rendered as pure SVG — no library needed.
// We use the provisioning URI as a QR code that Google Authenticator / Authy can scan.
// Since generating a real QR in pure TS is complex we show the URI with a link that
// opens the user's authenticator app via the otpauth:// scheme, plus the raw secret for
// manual entry. This works on mobile (taps the link) and desktop (copy/paste the secret).

interface Props {
  enabled: boolean;
  onClose: () => void;
  onChanged: (enabled: boolean) => void;
}

export default function TwoFactorDialog({ enabled, onClose, onChanged }: Props) {
  const [step, setStep] = useState<'idle' | 'scan' | 'confirm' | 'disable'>(enabled ? 'idle' : 'idle');
  const [uri, setUri] = useState('');
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step === 'scan' || step === 'confirm') codeRef.current?.focus();
  }, [step]);

  const startSetup = async () => {
    setBusy(true);
    setError('');
    const res = await api('/api/auth/totp/setup', { method: 'POST' });
    setBusy(false);
    if (!res.ok) { setError('Could not start setup. Try again.'); return; }
    const data = (await res.json()) as { uri: string; secret: string };
    setUri(data.uri);
    setSecret(data.secret);
    setCode('');
    setStep('scan');
  };

  const confirmCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const res = await api('/api/auth/totp/confirm', { method: 'POST', ...jsonBody({ code }) });
    setBusy(false);
    if (res.ok) {
      onChanged(true);
    } else if (res.status === 401) {
      setError('Wrong code — check the app and try again.');
      setCode('');
    } else {
      setError('Something went wrong.');
    }
  };

  const disableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const res = await api('/api/auth/totp/disable', { method: 'POST', ...jsonBody({ password }) });
    setBusy(false);
    if (res.ok) {
      onChanged(false);
    } else if (res.status === 401) {
      setError('Wrong password.');
    } else {
      setError('Something went wrong.');
    }
  };

  const copySecret = () => {
    void navigator.clipboard.writeText(secret).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  // Format secret in groups of 4 for readability
  const secretFormatted = secret.match(/.{1,4}/g)?.join(' ') ?? secret;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      <div
        className="relative w-full max-w-[400px] rounded-[24px] p-6 space-y-5"
        style={{ background: 'linear-gradient(180deg,#17181b 0%,#111214 100%)', border: '1px solid rgba(255,255,255,0.08)', boxShadow: '0 30px 80px -20px rgba(0,0,0,0.9)' }}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06]"
        >
          <X className="w-4 h-4" />
        </button>

        {/* ---- Idle: show current status ---- */}
        {step === 'idle' && (
          <>
            <div className="flex items-center gap-3">
              {enabled
                ? <ShieldCheck className="w-7 h-7 text-emerald-400 shrink-0" />
                : <ShieldOff className="w-7 h-7 text-zinc-500 shrink-0" />}
              <div>
                <div className="text-[16px] font-semibold text-white">Two-step verification</div>
                <div className="text-[13px] text-zinc-400 mt-0.5">
                  {enabled ? '2FA is active on your account.' : 'Add a second layer of security to your login.'}
                </div>
              </div>
            </div>
            {!enabled && (
              <p className="text-[13px] text-zinc-400 leading-relaxed">
                After enabling, you'll enter a 6-digit code from an authenticator app (Google Authenticator, Authy, or similar) every time you sign in.
              </p>
            )}
            {enabled ? (
              <button
                type="button"
                onClick={() => { setStep('disable'); setPassword(''); setError(''); }}
                className="w-full min-h-[44px] rounded-xl text-[14px] font-semibold bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 transition-colors"
              >
                Disable 2FA
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void startSetup()}
                disabled={busy}
                className="w-full min-h-[44px] rounded-xl text-[14px] font-semibold transition-[filter] hover:brightness-110 disabled:opacity-60"
                style={{ background: '#34d399', color: '#04140d' }}
              >
                {busy ? 'Loading…' : 'Set up 2FA'}
              </button>
            )}
            {error && <p className="text-[13px] text-red-400 text-center">{error}</p>}
          </>
        )}

        {/* ---- Scan: show secret + link, then enter code ---- */}
        {(step === 'scan' || step === 'confirm') && (
          <form onSubmit={(e) => void confirmCode(e)} className="space-y-4">
            <div className="text-[16px] font-semibold text-white">Scan or enter the key</div>
            <div className="rounded-xl p-4 space-y-3" style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
              <p className="text-[13px] text-zinc-400">
                Open your authenticator app and tap <strong className="text-zinc-200">Add account → Enter key manually</strong>, or tap the link below on your phone.
              </p>
              {/* Secret key for manual entry */}
              <div className="flex items-center gap-2">
                <code className="flex-1 text-[13px] font-mono text-emerald-300 break-all">{secretFormatted}</code>
                <button
                  type="button"
                  onClick={copySecret}
                  className="shrink-0 text-[11px] font-medium px-2.5 py-1 rounded-lg text-zinc-300 bg-white/[0.06] hover:bg-white/[0.1]"
                >
                  {copied ? 'Copied!' : 'Copy'}
                </button>
              </div>
              {/* Deep link for mobile */}
              <a
                href={uri}
                className="inline-block text-[12px] text-emerald-400 underline underline-offset-2"
              >
                Open in authenticator app →
              </a>
            </div>
            <div className="space-y-2">
              <label className="text-[13px] text-zinc-400">Enter the 6-digit code to confirm</label>
              <input
                ref={codeRef}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="w-full rounded-xl px-4 py-3 text-center text-[22px] tracking-[0.4em] text-white placeholder-zinc-600 outline-none"
                style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', fontVariantNumeric: 'tabular-nums' }}
              />
            </div>
            {error && <p className="text-[13px] text-red-400">{error}</p>}
            <div className="flex gap-2">
              <button type="button" onClick={() => setStep('idle')} className="flex-1 min-h-[44px] rounded-xl text-[14px] text-zinc-400 bg-white/[0.04] hover:bg-white/[0.08]">
                Back
              </button>
              <button
                type="submit"
                disabled={code.length < 6 || busy}
                className="flex-1 min-h-[44px] rounded-xl text-[14px] font-semibold transition-[filter] hover:brightness-110 disabled:opacity-50"
                style={{ background: '#34d399', color: '#04140d' }}
              >
                {busy ? 'Verifying…' : 'Enable 2FA'}
              </button>
            </div>
          </form>
        )}

        {/* ---- Disable: confirm with password ---- */}
        {step === 'disable' && (
          <form onSubmit={(e) => void disableTotp(e)} className="space-y-4">
            <div className="text-[16px] font-semibold text-white">Disable two-step verification</div>
            <p className="text-[13px] text-zinc-400">Enter your password to confirm. You can re-enable 2FA at any time.</p>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Your password"
              autoFocus
              className="w-full rounded-xl px-4 py-3 text-[15px] text-white placeholder-zinc-500 outline-none"
              style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)' }}
            />
            {error && <p className="text-[13px] text-red-400">{error}</p>}
            <div className="flex gap-2">
              <button type="button" onClick={() => setStep('idle')} className="flex-1 min-h-[44px] rounded-xl text-[14px] text-zinc-400 bg-white/[0.04] hover:bg-white/[0.08]">
                Back
              </button>
              <button
                type="submit"
                disabled={!password || busy}
                className="flex-1 min-h-[44px] rounded-xl text-[14px] font-semibold bg-rose-500 text-white hover:brightness-110 disabled:opacity-50"
              >
                {busy ? 'Disabling…' : 'Disable 2FA'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
