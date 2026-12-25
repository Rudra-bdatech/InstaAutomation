import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import LoginInput from './LoginInput';
import CodeBoxes from './CodeBoxes';
import { FESTIVE, LoginBackdrop, SantaHat } from './LoginScene';

// The sign-in card is the HelpAssist robot's head: antenna, ears, and a visor with two eyes.
// It wakes up when the page opens. The eyes follow the pointer and the letters you type, blink now
// and then, close while you type your password, scan while it is checked, turn red (with a little
// head shake) when it is wrong, and smile when it is right.

type Mood = 'asleep' | 'open' | 'shy' | 'thinking' | 'error' | 'happy';

const BLUE = '#45a3ff';
const RED = '#fb7185';

interface Props {
  username: string;
  setUsername: (v: string) => void;
  password: string;
  setPassword: (v: string) => void;
  /** Second step: the 6-digit code from their phone (or a backup code). */
  askCode: boolean;
  code: string;
  setCode: (v: string) => void;
  /** Back to the password. */
  onBack: () => void;
  error: string;
  /** The password was right: smile and nod, just before `leaving`. */
  happy?: boolean;
  leaving?: boolean;
  light: boolean;
  onTheme: (theme: 'light' | 'dark') => void;
  onSubmit: (e: React.FormEvent) => void | Promise<void>;
}

/** The code boxes in the robot's colours. */
const BOX_COLOURS = {
  '--cb-bg': 'var(--ha-field)',
  '--cb-ink': 'var(--ha-ink)',
  '--cb-on': BLUE,
  '--cb-glow': 'rgba(69,163,255,0.25)',
  '--cb-bad': 'var(--ha-bad)',
} as React.CSSProperties;

export default function LoginPage({ username, setUsername, password, setPassword, askCode, code, setCode, onBack, error, happy = false, leaving = false, light, onTheme, onSubmit }: Props) {
  const visorRef = useRef<HTMLDivElement | null>(null);
  const antennaRef = useRef<HTMLDivElement | null>(null);
  const [capsLock, setCapsLock] = useState(false);
  const [look, setLook] = useState({ x: 0, y: 0 });
  const [blink, setBlink] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [shake, setShake] = useState(false);
  const [busy, setBusy] = useState(false);
  // 0 = asleep, 1 = the antenna lights up, 2 = eyes open.
  const [awake, setAwake] = useState(() =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 2 : 0,
  );
  const [forgot, setForgot] = useState(false);
  const [forgotMsg, setForgotMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Eyes follow the pointer (at most 6px each way).
  useEffect(() => {
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = visorRef.current?.getBoundingClientRect();
        if (!box) return;
        const dx = e.clientX - (box.left + box.width / 2);
        const dy = e.clientY - (box.top + box.height / 2);
        const dist = Math.hypot(dx, dy) || 1;
        const reach = Math.min(1, dist / 260);
        setLook({ x: (dx / dist) * 6 * reach, y: (dy / dist) * 4 * reach });
      });
    };
    window.addEventListener('pointermove', onMove);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
    };
  }, []);

  // Waking up. The form can be used from the start; this is only the robot's face.
  useEffect(() => {
    const light = window.setTimeout(() => setAwake((a) => Math.max(a, 1)), 450);
    const eyes = window.setTimeout(() => setAwake(2), 850);
    return () => {
      window.clearTimeout(light);
      window.clearTimeout(eyes);
    };
  }, []);

  // Reading along: the eyes look down at the letter being typed.
  const readAlong = (box: HTMLInputElement) => {
    const at = Math.min(1, (box.selectionStart ?? box.value.length) / 26);
    setLook({ x: -8 + at * 16, y: 5 });
  };

  // A blink every few seconds.
  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        setBlink(true);
        window.setTimeout(() => setBlink(false), 140);
        schedule();
      }, 2800 + Math.random() * 2600);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, []);

  // Wrong password: shake the head.
  useEffect(() => {
    if (!error) return;
    setShake(true);
    const t = window.setTimeout(() => setShake(false), 500);
    return () => window.clearTimeout(t);
  }, [error]);

  const shownError = forgot ? (forgotMsg && !forgotMsg.ok ? forgotMsg.text : '') : error;
  const mood: Mood =
    happy || leaving || (forgot && forgotMsg?.ok)
      ? 'happy'
      : busy
        ? 'thinking'
        : shownError && !passwordFocused
          ? 'error'
          : passwordFocused && !showPassword
            ? 'shy'
            : awake < 2
              ? 'asleep'
              : 'open';
  const capsNote = capsLock && passwordFocused && !forgot && !busy && !happy;
  const checkCapsLock = (e: React.KeyboardEvent | React.MouseEvent) => setCapsLock(e.getModifierState('CapsLock'));
  const eyeColor = mood === 'error' ? RED : BLUE;
  const lit = awake > 0 || mood !== 'asleep';
  const closed = mood === 'shy' || mood === 'asleep' || (blink && mood !== 'thinking');
  // Showing the password: the robot politely looks away.
  const gaze = mood === 'thinking' ? { x: 0, y: 0 } : passwordFocused && showPassword ? { x: -7, y: -3 } : look;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      if (forgot) await requestReset();
      else await onSubmit(e);
    } finally {
      setBusy(false);
    }
  };

  const requestReset = async () => {
    setForgotMsg(null);
    if (!username.trim()) {
      setForgotMsg({ ok: false, text: 'Enter your username or email.' });
      return;
    }
    const res = await fetch('/api/auth/forgot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: username.trim() }),
    });
    if (res.ok) {
      setForgotMsg({
        ok: true,
        text: 'If that account has an email, a reset link is on its way. Check your inbox (and spam).',
      });
      return;
    }
    const data = await res.json().catch(() => null);
    setForgotMsg({ ok: false, text: typeof data?.detail === 'string' ? data.detail : 'Something went wrong. Try again.' });
  };

  // The code replaces the password box: its "typing a password" face is over.
  const [backup, setBackup] = useState(false);
  useEffect(() => {
    setPasswordFocused(false);
    setBackup(false);
  }, [askCode]);

  const switchMode = (next: boolean) => {
    setForgot(next);
    setForgotMsg(null);
    setPasswordFocused(false);
  };

  // The antenna wobbles, the robot blinks, and the colours fade over.
  const switchTheme = () => {
    const change = () => flushSync(() => onTheme(light ? 'dark' : 'light'));
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      change();
      return;
    }
    antennaRef.current?.animate(
      [0, 9, -7, 4, -2, 0].map((deg) => ({ transform: `rotate(${deg}deg)`, easing: 'ease-in-out' })),
      { duration: 700 },
    );
    setBlink(true);
    window.setTimeout(() => setBlink(false), 260);
    if (document.startViewTransition) document.startViewTransition(change);
    else change();
  };

  const field =
    'w-full rounded-xl px-4 py-3 text-[15px] leading-[22px] outline-none';
  const fieldStyle: React.CSSProperties = {
    color: 'var(--ha-ink)',
    background: 'var(--ha-field)',
    border: '1px solid transparent', // LoginInput draws the outline
  };

  return (
    <div
      role="main"
      className="ha-login relative min-h-dvh flex items-center justify-center p-4 overflow-clip"
      style={{ background: 'var(--ha-bg)' }}
    >
      <LoginBackdrop festive={FESTIVE} />
      <style>{`
        @keyframes ha-shake { 0%,100%{transform:translateX(0)} 20%{transform:translateX(-10px)} 40%{transform:translateX(9px)} 60%{transform:translateX(-6px)} 80%{transform:translateX(4px)} }
        @keyframes ha-pulse { 0%,100%{opacity:1; box-shadow:0 0 14px var(--ha-bulb)} 50%{opacity:.55; box-shadow:0 0 6px var(--ha-bulb)} }
        @keyframes ha-fade { from{opacity:0; letter-spacing:.6em; filter:blur(3px)} to{opacity:1; letter-spacing:.42em; filter:none} }
        @keyframes ha-line { from{opacity:0; transform:scaleX(.2)} to{opacity:1; transform:none} }
        @keyframes ha-rise { from{opacity:0; transform:translateY(14px) scale(.98)} to{opacity:1; transform:none} }
        @keyframes ha-nod { 0%,100%{transform:translateY(0)} 30%{transform:translateY(9px)} 58%{transform:translateY(-3px)} 80%{transform:translateY(3px)} }
        @keyframes ha-scan { 0%,100%{transform:translateX(0)} 25%{transform:translateX(-15px)} 75%{transform:translateX(15px)} }
        @keyframes ha-smile { from{opacity:0; transform:translateY(7px) scaleY(.35)} to{opacity:1; transform:none} }
        @keyframes ha-ring { from{opacity:.7; transform:scale(1)} to{opacity:0; transform:scale(4.2)} }
        @keyframes ha-tip { 0%,100%{transform:rotate(0)} 25%{transform:rotate(14deg)} 55%{transform:rotate(-10deg)} 80%{transform:rotate(5deg)} }
        @keyframes ha-tip-idle { 0%,100%{transform:rotate(-2deg)} 50%{transform:rotate(3deg)} }
        /* Easy to hit: the ball stays small, the area around it is a full fingertip. */
        .ha-ball { cursor: pointer; transition: scale .3s var(--pop); -webkit-tap-highlight-color: transparent; }
        .ha-ball::before { content: ''; position: absolute; inset: -15px; border-radius: 999px; }
        .ha-ball:active { scale: .85; }
        .ha-ball:focus-visible { outline: 2px solid var(--ha-ink); outline-offset: 7px; }
        @media (hover: hover) { .ha-ball:hover { scale: 1.2; } }
        ::view-transition-old(root), ::view-transition-new(root) { animation-duration: .4s; }
        .ha-link:hover { color: var(--ha-ink); }
        .ha-link { color: var(--ha-muted); }
        @media (prefers-reduced-motion: reduce) { .ha-anim { animation: none !important; } .ha-eye, .ha-ball { transition: none !important; } }
      `}</style>

      <div
        className="relative w-full max-w-[380px] pt-14 ha-anim"
        style={{
          animation: leaving ? undefined : 'ha-rise .5s var(--glide)',
          transform: leaving ? 'scale(0.84) translateY(-8px)' : 'scale(1) translateY(0)',
          opacity: leaving ? 0 : 1,
          filter: leaving ? 'blur(8px)' : 'none',
          transition: 'transform .4s var(--glide), opacity .36s ease, filter .36s ease',
        }}
      >
        <form
          onSubmit={submit}
          className="relative rounded-[34px] px-7 pb-7 pt-6 ha-anim"
          style={{
            background: 'var(--ha-head)',
            border: '1px solid var(--ha-line)',
            boxShadow: 'var(--ha-head-shadow)',
            animation: shake ? 'ha-shake .5s ease' : happy ? 'ha-nod .5s ease' : undefined,
          }}
        >
          {FESTIVE && <SantaHat swing={shake || happy} />}
          {/* Ears */}
          {[-1, 1].map((side) => (
            <div
              key={side}
              aria-hidden
              className="absolute top-14 h-14 w-2.5 rounded-full"
              style={{
                [side < 0 ? 'left' : 'right']: -7,
                background: 'var(--ha-ear)',
                border: '1px solid var(--ha-line)',
              }}
            />
          ))}

          {/* Visor with the eyes */}
          <div
            ref={visorRef}
            aria-hidden
            data-mood={mood}
            className="mx-auto h-[92px] overflow-hidden rounded-[24px]"
            style={{
              background: 'radial-gradient(80% 90% at 50% 30%, #0d1320 0%, #08090a 100%)',
              border: '1px solid rgba(255,255,255,0.06)',
              boxShadow: 'inset 0 2px 10px rgba(0,0,0,0.6)',
            }}
          >
            <div
              className="ha-anim flex h-full items-center justify-center gap-7"
              style={{ animation: mood === 'thinking' ? 'ha-scan 1.1s ease-in-out .12s infinite' : undefined }}
            >
            {[0, 1].map((i) =>
              mood === 'happy' ? (
                <svg
                  key={`smile-${i}`}
                  className="ha-anim"
                  width="38"
                  height="26"
                  viewBox="0 0 38 26"
                  style={{ margin: '0 -4px', overflow: 'visible', filter: `drop-shadow(0 0 7px ${BLUE}99)`, animation: 'ha-smile .2s ease-out' }}
                >
                  <path d="M5 21 C8 2 30 2 33 21" fill="none" stroke={BLUE} strokeWidth="8" strokeLinecap="round" />
                </svg>
              ) : (
              <div
                key={i}
                className="ha-eye"
                style={{
                  width: 30,
                  height: closed ? 5 : mood === 'thinking' ? 20 : 36,
                  opacity: lit ? 1 : 0.3,
                  borderRadius: closed ? 999 : 12,
                  background: eyeColor,
                  boxShadow: `0 0 18px ${eyeColor}99, 0 0 4px ${eyeColor}`,
                  transform: `translate(${gaze.x}px, ${closed ? 6 : gaze.y}px)`,
                  transition:
                    'height .14s ease, border-radius .14s ease, transform .18s ease-out, opacity .3s, background .3s, box-shadow .3s',
                }}
              />
              ),
            )}
            </div>
          </div>

          <div className="mt-6 text-center">
            {/* Wordmark: thin, widely spaced letters over a fine line with a glowing diamond. */}
            <h1
              className="ha-anim text-[24px]"
              style={{
                color: 'var(--ha-ink)',
                fontWeight: 'var(--ha-word)',
                letterSpacing: '0.42em',
                marginRight: '-0.42em', // letter-spacing adds space after the last letter
                fontFamily: "'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif",
                animation: 'ha-fade 1.4s cubic-bezier(.22,.61,.36,1) .2s both',
              }}
            >
              HELPASSIST
            </h1>
            <svg
              aria-hidden
              className="ha-anim mx-auto mt-2.5 block"
              width="230"
              height="10"
              viewBox="0 0 230 10"
              style={{ animation: 'ha-line 1.2s cubic-bezier(.22,.61,.36,1) .5s both', overflow: 'visible' }}
            >
              <defs>
                <linearGradient id="ha-line-fade" x1="0" x2="1" y1="0" y2="0">
                  <stop offset="0" stopColor="var(--ha-ink)" stopOpacity="0" />
                  <stop offset="0.5" stopColor="var(--ha-ink)" stopOpacity="0.9" />
                  <stop offset="1" stopColor="var(--ha-ink)" stopOpacity="0" />
                </linearGradient>
              </defs>
              {/* Tapered line: thickest in the middle, fading to nothing at the ends. */}
              <path d="M0 5 Q115 3.6 230 5 Q115 6.4 0 5 Z" fill="url(#ha-line-fade)" />
              <path
                d="M115 2.2 L118.6 5 L115 7.8 L111.4 5 Z"
                fill={eyeColor}
                style={{ filter: `drop-shadow(0 0 4px ${eyeColor})`, transition: 'fill .3s' }}
              />
            </svg>
          </div>

          <div className="mt-7 space-y-4">
            {askCode ? (
              <>
                <p className="text-center text-[13.5px] leading-[19px]" style={{ color: 'var(--ha-muted)' }}>
                  {backup
                    ? 'Type one of the backup codes you saved. Each one works once.'
                    : 'Open the code app on your phone and type the 6 digits for HelpAssist.'}
                </p>
                {backup ? (
                <LoginInput
                  key="code"
                  label="Backup code"
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value);
                    readAlong(e.target);
                  }}
                  onSelect={(e) => readAlong(e.currentTarget)}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoFocus
                  maxLength={16}
                  className={field}
                  style={fieldStyle}
                />
                ) : (
                <CodeBoxes
                  value={code}
                  onChange={setCode}
                  label="6-digit code from your phone"
                  autoFocus
                  bad={Boolean(error) && !code}
                  busy={busy}
                  onMove={(at) => setLook({ x: -8 + (at / 6) * 16, y: 5 })}
                  onBackupCode={(c) => {
                    setBackup(true);
                    setCode(c);
                  }}
                  style={BOX_COLOURS}
                />
                )}
                <button
                  type="button"
                  onClick={() => {
                    setBackup((b) => !b);
                    setCode('');
                  }}
                  className="block w-full text-center text-[13px] ha-link transition-colors"
                >
                  {backup ? 'Use the code from my phone' : 'No phone? Use a backup code'}
                </button>
              </>
            ) : (
            <LoginInput
              label={forgot ? 'Username or email' : 'Username'}
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                readAlong(e.target);
              }}
              onSelect={(e) => readAlong(e.currentTarget)}
              autoComplete="username"
              className={field}
              style={fieldStyle}
            />
            )}
            {!forgot && !askCode && (
            <div className="relative">
              <LoginInput
                label="Password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onFocus={() => setPasswordFocused(true)}
                onBlur={() => setPasswordFocused(false)}
                onKeyDown={checkCapsLock}
                onKeyUp={checkCapsLock}
                onMouseDown={checkCapsLock}
                aria-describedby={capsNote ? 'ha-caps' : undefined}
                autoComplete="current-password"
                className={`${field} pr-16`}
                style={fieldStyle}
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                title={showPassword ? 'Hide password' : 'Show password'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 z-[3] -translate-y-1/2 flex h-7 w-10 items-center justify-center gap-1 rounded-lg transition-colors hover:brightness-125 focus:outline-none"
                style={{
                  background: 'radial-gradient(80% 90% at 50% 30%, #0d1320 0%, #08090a 100%)',
                  border: showPassword
                    ? '1px solid rgba(69,163,255,0.45)'
                    : '1px solid rgba(255,255,255,0.08)',
                  boxShadow: showPassword
                    ? '0 0 10px -2px rgba(69,163,255,0.4), inset 0 1px 4px rgba(0,0,0,0.6)'
                    : 'inset 0 1px 4px rgba(0,0,0,0.6)',
                }}
              >
                {[0, 1].map((i) => (
                  <span
                    key={i}
                    aria-hidden
                    className="ha-eye block"
                    style={{
                      width: 8,
                      height: showPassword ? 10 : 2.5,
                      borderRadius: showPassword ? 3 : 999,
                      background: showPassword ? BLUE : 'rgba(69,163,255,0.55)',
                      boxShadow: showPassword ? `0 0 8px ${BLUE}` : 'none',
                      transition: 'height .16s ease, border-radius .16s ease, background .2s, box-shadow .2s',
                    }}
                  />
                ))}
              </button>
              {capsNote && (
                <p
                  id="ha-caps"
                  role="status"
                  className="absolute left-1 top-full mt-[3px] text-[11.5px] leading-[14px]"
                  style={{ color: 'var(--ha-warn)' }}
                >
                  Caps Lock is on
                </p>
              )}
            </div>
            )}
          </div>

          {shownError && (
            <p className={`${capsNote ? 'mt-6' : 'mt-3'} text-center text-[13px]`} style={{ color: 'var(--ha-bad)' }} role="alert">
              {shownError === 'Invalid credentials' ? 'That username or password isn’t right.' : shownError}
            </p>
          )}
          {forgot && forgotMsg?.ok && (
            <p className="mt-3 text-center text-[13px]" style={{ color: 'var(--ha-ok)' }} role="status">
              {forgotMsg.text}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="mt-5 w-full min-h-[48px] rounded-xl text-[15px] font-semibold transition-[filter,transform] duration-150 hover:brightness-110 active:scale-[0.99] disabled:opacity-70"
            style={{ background: 'var(--ha-button)', color: 'var(--ha-button-ink)', boxShadow: 'var(--ha-button-shadow)' }}
          >
            {forgot ? (busy ? 'Sending…' : 'Send reset link') : busy ? (askCode ? 'Checking…' : 'Signing in…') : askCode ? 'Continue' : 'Sign in'}
          </button>
          <button
            type="button"
            onClick={() => (askCode ? onBack() : switchMode(!forgot))}
            className="mt-3 block w-full text-center text-[13px] ha-link transition-colors"
          >
            {forgot || askCode ? 'Back to sign in' : 'Forgot password?'}
          </button>
        </form>

        {/* Antenna: its ball switches between light and dark. After the form, so Tab still
            starts at the username. */}
        <div ref={antennaRef} className="absolute left-1/2 top-0 -ml-[7px] flex w-3.5 flex-col items-center" style={{ transformOrigin: '50% 100%' }}>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={switchTheme}
            aria-label={light ? 'Switch to dark mode' : 'Switch to light mode'}
            className="ha-ball relative h-3.5 w-3.5 rounded-full outline-none"
          >
            <span
              aria-hidden
              className="absolute inset-0 rounded-full ha-anim"
              style={{
                background: lit ? (mood === 'error' ? RED : 'var(--ha-bulb)') : 'var(--ha-off)',
                animation: lit ? `ha-pulse ${mood === 'thinking' ? '.6s' : '2.4s'} ease-in-out infinite` : undefined,
                transition: 'background .3s',
              }}
            />
            {/* A ring of light when it wakes up, and again when the password is right. */}
            {lit && mood !== 'error' && (
              <span
                key={mood === 'happy' ? 'happy' : 'awake'}
                aria-hidden
                className="absolute inset-0 rounded-full ha-anim"
                style={{ border: '1.5px solid var(--ha-bulb)', opacity: 0, animation: 'ha-ring .8s ease-out' }}
              />
            )}
          </button>
          <div aria-hidden className="h-10 w-[3px] rounded-full" style={{ background: 'var(--ha-stem)' }} />
        </div>
      </div>
    </div>
  );
}
