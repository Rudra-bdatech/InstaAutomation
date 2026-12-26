import { useCallback, useEffect, useRef, useState, type ComponentType, type FormEvent } from 'react';
import type { AppProps } from './App';
import LoginPage from './components/LoginPage';
import { BoneApp } from './components/Skeleton';
import { resolveTheme, saveTheme, savedTheme } from './theme';

/* The front door. Someone who isn't signed in gets only the login page, which is small and quick.
   The app itself is ten times larger: it starts downloading as soon as they touch the page, or
   straight away in a browser that was signed in before. */

export interface Account {
  username: string;
  role: string;
  avatar_url: string | null;
  /** The first account, which has no teammate card: its email is set under its own picture. */
  main_admin?: boolean;
}

const SIGNED_IN_BEFORE = 'ha:signed-in';
const signedInBefore = () => {
  try {
    return localStorage.getItem(SIGNED_IN_BEFORE) === '1';
  } catch {
    return false;
  }
};
const remember = (signedIn: boolean) => {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_BEFORE, '1');
    else localStorage.removeItem(SIGNED_IN_BEFORE);
  } catch {
    /* ignore */
  }
};

let asked: Promise<ComponentType<AppProps>> | null = null;
/** Download the app, once. A failed try is forgotten, so the next one starts again. */
const loadApp = () => {
  asked ??= import('./App').then((m) => m.default);
  asked.catch(() => (asked = null));
  return asked;
};

/** Who is signed in, or null. */
const askSession = (): Promise<Account | null> =>
  fetch('/api/auth/session')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

// Both start before React does, so nothing waits in line.
const firstAnswer = askSession();
if (signedInBefore() || window.location.pathname !== '/') void loadApp().catch(() => undefined);

export default function Gate() {
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [App, setApp] = useState<ComponentType<AppProps> | null>(null);
  const [light, setLight] = useState(() => resolveTheme(savedTheme()) === 'light');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  // The password was right, and this account also wants the code from their phone.
  const [askCode, setAskCode] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [happy, setHappy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const wanted = useRef(''); // the page they opened, for after signing in

  const enter = useCallback(async (who: Account) => {
    let app: ComponentType<AppProps>;
    try {
      app = await loadApp();
    } catch {
      window.location.reload(); // a new version replaced the files, or the internet dropped
      return;
    }
    remember(true);
    setUsername(who.username); // still filled in after signing out
    if (wanted.current) window.history.replaceState(null, '', wanted.current);
    setApp(() => app);
    setAccount(who);
  }, []);

  const showLogin = useCallback(() => {
    remember(false);
    const { pathname, search } = window.location;
    wanted.current = '';
    if (pathname !== '/' && !search) {
      wanted.current = pathname;
      window.history.replaceState(null, '', '/');
    }
    setLight(resolveTheme(savedTheme()) === 'light');
    setPassword('');
    setAskCode(false);
    setCode('');
    setAccount(null);
  }, []);

  useEffect(() => {
    void firstAnswer.then((who) => (who ? enter(who) : showLogin()));
  }, [enter, showLogin]);

  const signIn = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    void loadApp().catch(() => undefined);
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, code: askCode ? code : '' }),
    }).catch(() => null);
    const answer = await res?.json().catch(() => null);
    if (!res) {
      setError('Couldn’t reach the server. Check your internet and try again.');
    } else if (res.ok && answer?.status === 'code') {
      setCode('');
      setAskCode(true);
    } else if (res.ok) {
      // The account loads while the robot nods and zooms out, so the goodbye costs no extra wait.
      const me = askSession();
      setHappy(true);
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        await new Promise((r) => window.setTimeout(r, 420));
        await loadApp().catch(() => undefined); // on slow internet the robot keeps smiling
        setLeaving(true);
        await new Promise((r) => window.setTimeout(r, 360));
      }
      const who = await me;
      if (who) await enter(who);
      else setError('Couldn’t reach the server. Check your internet and try again.');
      setLeaving(false);
      setHappy(false);
    } else if (res.status === 429) {
      setError(typeof answer?.detail === 'string' ? answer.detail : 'Too many attempts. Try again later.');
    } else if (res.status === 400 && typeof answer?.detail === 'string') {
      setError(answer.detail); // the phone code
      setCode('');
    } else {
      setError('Invalid credentials');
    }
  };

  if (account && App) return <App account={account} onSignedOut={showLogin} onAccount={setAccount} />;
  if (account === undefined) {
    // At "/" nobody is signed in yet, most likely: the login page is next, not the app.
    return window.location.pathname === '/' ? <div className="login-wait min-h-dvh" /> : <BoneApp />;
  }
  const getReady = () => void loadApp().catch(() => undefined);
  return (
    <div onPointerDownCapture={getReady} onKeyDownCapture={getReady}>
      <LoginPage
        username={username}
        setUsername={setUsername}
        password={password}
        setPassword={setPassword}
        askCode={askCode}
        code={code}
        setCode={setCode}
        onBack={() => {
          setAskCode(false);
          setPassword('');
          setError('');
        }}
        error={error}
        happy={happy}
        leaving={leaving}
        light={light}
        onTheme={(next) => {
          saveTheme(next);
          setLight(next === 'light');
          document.documentElement.dataset.theme = next;
        }}
        onSubmit={signIn}
      />
    </div>
  );
}
