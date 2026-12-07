import { useEffect, useState } from 'react';

const GREEN = '#34d399';
const RED = '#fb7185';

type LinkInfo = { username: string; display_name: string; purpose: 'invite' | 'reset' };

function readToken(): string {
  const match = window.location.hash.match(/[#&]t=([^&]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

export default function SetPasswordPage() {
  const [token] = useState(readToken);
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [linkError, setLinkError] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    // Keep the token out of the address bar and browser history.
    window.history.replaceState(null, '', '/set-password');
    if (!token) {
      setLinkError('This link is incomplete. Open it straight from the email.');
      return;
    }
    void (async () => {
      const res = await fetch('/api/auth/password-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) setInfo(data);
      else setLinkError(typeof data?.detail === 'string' ? data.detail : 'This link isn’t valid.');
    })();
  }, [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (next.length < 8) return setError('Use at least 8 characters.');
    if (next !== again) return setError('The two passwords don’t match.');
    setBusy(true);
    const res = await fetch('/api/auth/set-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, new_password: next }),
    });
    setBusy(false);
    if (res.ok) {
      setDone(true);
      return;
    }
    const data = await res.json().catch(() => null);
    setError(typeof data?.detail === 'string' ? data.detail : 'Could not save the password.');
  };

  const field =
    'w-full rounded-xl px-4 py-3 text-[15px] text-white placeholder-zinc-500 outline-none focus:border-emerald-400/60';
  const fieldStyle: React.CSSProperties = {
    background: 'rgba(255,255,255,0.04)',
    border: '1px solid rgba(255,255,255,0.08)',
  };
  const button =
    'mt-5 w-full min-h-[48px] rounded-xl text-[15px] font-semibold hover:brightness-110 disabled:opacity-70';
  const buttonStyle: React.CSSProperties = { background: GREEN, color: '#04140d' };
  const goToSignIn = () => window.location.assign('/');

  return (
    <div
      className="min-h-dvh flex items-center justify-center p-4"
      style={{ background: 'radial-gradient(60% 50% at 50% 40%, rgba(52,211,153,0.10), transparent 70%), #070708' }}
    >
      <div
        className="w-full max-w-[380px] rounded-[28px] px-7 py-7"
        style={{
          background: 'linear-gradient(180deg, #17181b 0%, #111214 100%)',
          border: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        <div className="text-center text-[13px] text-zinc-500" style={{ letterSpacing: '0.3em' }}>
          HELPASSIST
        </div>

        {linkError ? (
          <>
            <h1 className="mt-5 text-center text-lg font-semibold text-white">Link not valid</h1>
            <p className="mt-2 text-center text-[14px] text-zinc-400">{linkError}</p>
            <button type="button" onClick={goToSignIn} className={button} style={buttonStyle}>
              Go to sign in
            </button>
          </>
        ) : done ? (
          <>
            <h1 className="mt-5 text-center text-lg font-semibold text-white">Password saved</h1>
            <p className="mt-2 text-center text-[14px] text-zinc-400">
              Sign in with your username <span className="text-white font-mono">{info?.username}</span> and
              the new password.
            </p>
            <button type="button" onClick={goToSignIn} className={button} style={buttonStyle}>
              Sign in
            </button>
          </>
        ) : !info ? (
          <p className="mt-6 text-center text-[14px] text-zinc-400">Checking your link…</p>
        ) : (
          <form onSubmit={submit}>
            <h1 className="mt-5 text-center text-lg font-semibold text-white">
              {info.purpose === 'invite' ? `Welcome, ${info.display_name}` : 'Choose a new password'}
            </h1>
            <p className="mt-1.5 text-center text-[14px] text-zinc-400">
              {info.purpose === 'invite' ? 'Pick a password for ' : 'For '}
              <span className="text-white font-mono">{info.username}</span>
            </p>
            <input type="text" value={info.username} autoComplete="username" readOnly hidden />
            <div className="mt-5 space-y-3">
              <input
                type="password"
                value={next}
                onChange={(e) => setNext(e.target.value)}
                placeholder="New password (8+ characters)"
                autoComplete="new-password"
                aria-label="New password"
                required
                autoFocus
                className={field}
                style={fieldStyle}
              />
              <input
                type="password"
                value={again}
                onChange={(e) => setAgain(e.target.value)}
                placeholder="New password again"
                autoComplete="new-password"
                aria-label="New password again"
                required
                className={field}
                style={fieldStyle}
              />
            </div>
            {error && (
              <p className="mt-3 text-center text-[13px]" style={{ color: RED }} role="alert">
                {error}
              </p>
            )}
            <button type="submit" disabled={busy} className={button} style={buttonStyle}>
              {busy ? 'Saving…' : 'Save password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
