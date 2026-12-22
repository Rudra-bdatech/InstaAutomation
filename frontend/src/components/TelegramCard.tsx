import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ChevronDown, Info, KeyRound, Loader2, QrCode, ShieldCheck, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { TelegramAppIcon } from './brandIcons';
import { Switch } from './SettingsUi';
import { StatusPill, TileHeader, tile } from './channelUi';
import { COUNTRIES } from './WhatsAppWebCard';
import OverlayScrollbar from './OverlayScrollbar';

/** What GET /api/telegram returns. */
export interface TelegramState {
  configured: boolean;
  status: 'off' | 'starting' | 'code' | 'password' | 'qr' | 'linked' | 'error';
  qr: string | null;
  self_number: string;
  self_name: string;
  error: string;
  bot_enabled: boolean;
  paused: boolean;
  linked_at_ms: number | null;
  known_chats: number;
}

const WORKING = new Set(['starting', 'code', 'password', 'qr']);
const blueBtn =
  'apple-press inline-flex items-center justify-center gap-1.5 min-h-[34px] text-[13px] font-semibold px-4 py-1.5 rounded-full bg-[#2AABEE] text-white hover:bg-[#3db5f0] disabled:opacity-50 disabled:cursor-not-allowed';
const fieldLabel = 'text-[11px] font-semibold uppercase tracking-wider text-zinc-400';
const inputBox =
  'w-full rounded-xl border border-white/[0.1] bg-white/[0.03] focus:border-[#2AABEE]/70 px-3.5 h-11 text-sm text-white placeholder-zinc-600 focus:outline-none';

function formatNumber(n: string): string {
  if (!n) return '';
  if (n.startsWith('91') && n.length === 12) return `+91 ${n.slice(2, 7)} ${n.slice(7)}`;
  return `+${n}`;
}

/** Settings → Channels → Telegram: log in a Telegram account by code or QR, like Telegram Desktop. */
export function TelegramCard({
  onLinkedChange,
  activity,
}: {
  onLinkedChange?: (linked: boolean) => void;
  activity?: ReactNode;
}) {
  const [state, setState] = useState<TelegramState | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api('/api/telegram');
    if (r.ok) setState((await r.json()) as TelegramState);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const linked = state?.status === 'linked';
  useEffect(() => {
    if (state) onLinkedChange?.(linked);
  }, [linked, state, onLinkedChange]);

  const patch = async (data: { bot_enabled?: boolean; paused?: boolean }) => {
    setError(null);
    const r = await api('/api/telegram/settings', { method: 'PATCH', ...jsonBody(data) });
    if (r.ok) setState((await r.json()) as TelegramState);
    else setError('Could not save. Try again.');
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api('/api/telegram/disconnect', { method: 'POST' });
      const d = await r.json().catch(() => null);
      if (!r.ok) setError(typeof d?.detail === 'string' ? d.detail : 'Could not disconnect. Try again.');
      else setState(d as TelegramState);
    } finally {
      setBusy(false);
      setConfirmOff(false);
    }
  };

  const status = state?.status ?? 'off';

  return (
    <div className={`${tile} space-y-4`} data-testid="telegram-card">
      <TileHeader
        icon={<TelegramAppIcon />}
        title="Telegram"
        subtitle={
          linked
            ? [state!.self_name, formatNumber(state!.self_number)].filter(Boolean).join(' · ') || 'Logged in'
            : 'Log in your Telegram account with a login code or QR code. Reply to DMs from your own account.'
        }
        right={
          <StatusPill
            tone={
              !state ? 'loading' : linked ? (state.paused ? 'warn' : 'on') : status === 'error' ? 'error' : WORKING.has(status) ? 'working' : 'off'
            }
          >
            {!state
              ? 'Checking'
              : linked
                ? state.paused
                  ? 'Paused'
                  : 'Connected'
                : status === 'error'
                  ? 'Problem'
                  : WORKING.has(status)
                    ? 'Logging in'
                    : 'Not connected'}
          </StatusPill>
        }
      />

      {state && !state.configured && (
        <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-amber-500/[0.08] border border-amber-500/20 text-[11.5px] text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
          <span>
            Telegram isn't set up on this server yet. It needs the Telegram service and a free app key from
            my.telegram.org (TELEGRAM_API_ID, TELEGRAM_API_HASH).
          </span>
        </div>
      )}

      {!linked && (
        <div className="flex items-center justify-between gap-4 pt-4 border-t border-white/[0.06]">
          <p className={`text-[12px] leading-relaxed ${status === 'error' && state?.error ? 'text-rose-300' : 'text-zinc-500'}`}>
            {(status === 'error' && state?.error) ||
              'Private chats land in the Live Inbox and the bot answers first. Groups and channels are never touched.'}
          </p>
          <button type="button" onClick={() => setOpen(true)} disabled={!state || !state.configured} className={blueBtn}>
            <TelegramPlane />
            {WORKING.has(status) ? 'Continue' : 'Connect'}
          </button>
        </div>
      )}

      {linked && activity}

      {linked && state && (
        <div className="space-y-3.5 pt-4 border-t border-white/[0.06]">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] text-zinc-100">Bot answers first</div>
              <div className="text-[11px] text-zinc-500">Replies from your Knowledge; your team takes over when it can't help.</div>
            </div>
            <Switch checked={state.bot_enabled} onChange={(v) => void patch({ bot_enabled: v })} label="Bot answers Telegram messages" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] text-zinc-100">Pause automatic replies</div>
              <div className="text-[11px] text-zinc-500">Stops every bot reply on Telegram at once. Chats still arrive.</div>
            </div>
            <Switch checked={state.paused} onChange={(v) => void patch({ paused: v })} label="Pause Telegram automatic replies" />
          </div>
          <p className="flex items-start gap-1.5 text-[11px] text-zinc-500">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-sky-400/80" />
            Only people who message you first get replies, never groups or channels.
            {state.known_chats > 0 &&
              ` ${state.known_chats} existing chat${state.known_chats === 1 ? '' : 's'} never get bot replies.`}
          </p>
          <div className="flex items-center justify-end gap-2 pt-1">
            {!confirmOff ? (
              <button
                type="button"
                onClick={() => setConfirmOff(true)}
                className="apple-press text-[13px] font-medium text-rose-400 hover:text-rose-300 px-2 py-1"
              >
                Disconnect
              </button>
            ) : (
              <>
                <button type="button" onClick={() => setConfirmOff(false)} className="text-[13px] text-zinc-400 hover:text-white px-2 py-1">
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void disconnect()}
                  className="apple-press text-[13px] font-semibold px-3.5 py-1.5 rounded-full bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 disabled:opacity-50"
                >
                  {busy ? 'Disconnecting…' : 'Log out of Telegram'}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {error && <p className="text-xs text-rose-300">{error}</p>}

      {open && (
        <ConnectTelegramDialog
          initial={state}
          onClose={() => {
            setOpen(false);
            void load();
          }}
          onLinked={(d) => {
            setState(d);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

function TelegramPlane() {
  return (
    <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" aria-hidden="true">
      <path
        fill="currentColor"
        d="M21.9 4.6 18.7 19.7c-.2 1.1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.3-5 9.1-8.2c.4-.4-.1-.6-.6-.2L6.2 13.4l-4.8-1.5c-1-.3-1.1-1 .2-1.5L20.5 3.1c.9-.3 1.7.2 1.4 1.5Z"
      />
    </svg>
  );
}

function ConnectTelegramDialog({
  initial,
  onClose,
  onLinked,
}: {
  initial: TelegramState | null;
  onClose: () => void;
  onLinked: (d: TelegramState) => void;
}) {
  const [mode, setMode] = useState<'code' | 'qr'>('code');
  const [country, setCountry] = useState('IN');
  const [national, setNational] = useState('');
  const [importChats, setImportChats] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [state, setState] = useState<TelegramState | null>(initial);
  const [started, setStarted] = useState(Boolean(initial && WORKING.has(initial.status)));
  const [error, setError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const linkedRef = useRef(false);

  const take = useCallback(
    (d: TelegramState) => {
      setState(d);
      if (d.status === 'linked' && !linkedRef.current) {
        linkedRef.current = true;
        onLinked(d);
      }
    },
    [onLinked],
  );

  // While a QR is on screen, fetch the newest one (and notice the scan) every 2 seconds.
  const polling = started && (state?.status === 'qr' || state?.status === 'starting');
  useEffect(() => {
    if (!polling) return;
    let stop = false;
    const id = window.setInterval(async () => {
      const r = await api('/api/telegram');
      if (r.ok && !stop) take((await r.json()) as TelegramState);
    }, 2000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [polling, take]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const dial = COUNTRIES.find((c) => c.iso === country)?.dial ?? '91';
  const nationalDigits = national.replace(/\D/g, '').replace(/^0+/, '');
  const numberOk = nationalDigits.length >= 6 && nationalDigits.length <= 14;
  const fullPhone = `${dial}${nationalDigits}`;

  const post = async (path: string, body: object) => {
    setError(null);
    setRequesting(true);
    try {
      const r = await api(path, { method: 'POST', ...jsonBody(body) });
      const d = await r.json().catch(() => null);
      if (!r.ok) {
        setError(typeof d?.detail === 'string' ? d.detail : 'Something went wrong. Try again.');
        return null;
      }
      const next = d as TelegramState;
      take(next);
      if (next.error && next.status !== 'linked') setError(next.error);
      return next;
    } finally {
      setRequesting(false);
    }
  };

  const start = async () => {
    const d = await post('/api/telegram/connect', {
      mode,
      phone: mode === 'code' ? fullPhone : '',
      import_contacts: importChats,
      restart: true,
    });
    if (d && d.status !== 'off') setStarted(true);
  };

  const status = state?.status ?? 'off';
  const showForm = !started || status === 'off' || status === 'error';

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Connect Telegram"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-[500px] max-h-[92vh] flex flex-col rounded-[22px] border border-white/[0.08] bg-[#18181b] shadow-2xl apple-enter"
      >
        <div className="flex items-center justify-between gap-3 px-6 py-5 border-b border-white/[0.06]">
          <div className="flex items-center gap-3">
            <TelegramAppIcon className="w-10 h-10" />
            <div>
              <h3 className="text-base font-semibold text-white">Connect Telegram</h3>
              <p className="text-[12px] text-zinc-500">Link your Telegram account in a few steps.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-5 overflow-y-auto no-scrollbar relative">
          <OverlayScrollbar topInset={0} />
          {!showForm && status === 'code' ? (
            <div className="space-y-3">
              <div className={fieldLabel}>Login code</div>
              <p className="text-[12.5px] text-zinc-400 leading-relaxed">
                Telegram sent a code to <b className="text-zinc-200">your Telegram app</b> (on your phone or computer), not by
                SMS. Look for a message from "Telegram".
              </p>
              <input
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                onKeyDown={(e) => e.key === 'Enter' && code.length >= 5 && void post('/api/telegram/code', { code })}
                placeholder="12345"
                aria-label="Login code"
                className={`${inputBox} font-mono text-lg tracking-[0.35em] text-center`}
              />
              <button
                type="button"
                disabled={requesting || code.length < 5}
                onClick={() => void post('/api/telegram/code', { code })}
                className={`${blueBtn} w-full min-h-[40px]`}
              >
                {requesting && <Loader2 className="w-4 h-4 animate-spin" />}
                Log in
              </button>
            </div>
          ) : !showForm && status === 'password' ? (
            <div className="space-y-3">
              <div className={fieldLabel}>Two-step verification</div>
              <p className="text-[12.5px] text-zinc-400 leading-relaxed">
                This account has a cloud password. Type it to finish logging in. It goes straight to Telegram; HelpAssist
                never saves it.
              </p>
              <div className="relative">
                <KeyRound className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                <input
                  autoFocus
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && password && void post('/api/telegram/password', { password })}
                  aria-label="Telegram password"
                  className={`${inputBox} pl-10`}
                />
              </div>
              <button
                type="button"
                disabled={requesting || !password}
                onClick={() => void post('/api/telegram/password', { password })}
                className={`${blueBtn} w-full min-h-[40px]`}
              >
                {requesting && <Loader2 className="w-4 h-4 animate-spin" />}
                Log in
              </button>
            </div>
          ) : !showForm && status === 'qr' && state?.qr ? (
            <div className="space-y-3">
              <div className="mx-auto w-[240px] h-[240px] rounded-2xl bg-white p-2.5">
                <img src={state.qr} alt="Telegram login QR code" className="w-full h-full" />
              </div>
              <ol className="text-xs text-zinc-300 space-y-1 list-decimal pl-4">
                <li>Open Telegram on your phone.</li>
                <li>
                  Go to <b>Settings</b> → <b>Devices</b> → <b>Link Desktop Device</b>.
                </li>
                <li>Point the phone at this QR code. It refreshes by itself.</li>
              </ol>
            </div>
          ) : !showForm ? (
            <div className="flex flex-col items-center gap-2.5 py-10 text-sm text-zinc-300">
              <Loader2 className="w-6 h-6 animate-spin text-[#2AABEE]" />
              Connecting to Telegram…
            </div>
          ) : (
            <>
              {mode === 'code' ? (
                <div className="space-y-2">
                  <label htmlFor="tg-phone" className={fieldLabel}>
                    Phone number
                  </label>
                  <p className="text-[12px] text-zinc-500">The number of the Telegram account you want to connect.</p>
                  <div className="flex items-stretch rounded-xl border border-white/[0.1] bg-white/[0.03] focus-within:border-[#2AABEE]/70 overflow-hidden">
                    <div className="relative flex items-center border-r border-white/[0.08]">
                      <select
                        aria-label="Country"
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        className="appearance-none bg-transparent pl-3.5 pr-8 h-11 text-sm font-medium text-zinc-100 cursor-pointer focus:outline-none"
                      >
                        {COUNTRIES.map((c) => (
                          <option key={c.iso} value={c.iso} className="bg-[#18181b] text-white">
                            {c.iso}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-2.5 w-3.5 h-3.5 text-zinc-500" />
                    </div>
                    <span className="flex items-center pl-3.5 pr-1.5 text-sm text-zinc-500">+{dial}</span>
                    <input
                      id="tg-phone"
                      autoFocus
                      inputMode="tel"
                      autoComplete="tel-national"
                      value={national}
                      onChange={(e) => setNational(e.target.value.replace(/[^\d\s-]/g, ''))}
                      placeholder="98765 43210"
                      className="flex-1 min-w-0 bg-transparent pr-3.5 h-11 text-sm text-white placeholder-zinc-600 focus:outline-none"
                    />
                  </div>
                  {national && !numberOk && (
                    <p className="text-[11.5px] text-amber-400">Enter the number without the country code.</p>
                  )}
                </div>
              ) : (
                <p className="text-[12.5px] text-zinc-400 leading-relaxed">
                  You'll scan a QR code with Telegram on your phone, like logging in to Telegram Desktop.
                </p>
              )}

              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className={fieldLabel}>Import existing chats</div>
                  <p className="text-[12px] text-zinc-500 mt-1">
                    Mark everyone already in your Telegram chats so the bot never replies to them.
                  </p>
                </div>
                <Switch checked={importChats} onChange={setImportChats} label="Import existing chats" />
              </div>

              <div className="flex items-start gap-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] px-4 py-3.5 text-[12.5px] text-zinc-400 leading-relaxed">
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-zinc-500" />
                <span>
                  HelpAssist shows up in Telegram's <b>Devices</b> list, like Telegram Desktop. Only private chats reach the
                  inbox, and the bot only answers people who message you first. Remove it any time from Telegram or here.
                </span>
              </div>

              <div className="space-y-3 pt-1">
                <button
                  type="button"
                  disabled={requesting || (mode === 'code' && !numberOk)}
                  onClick={() => void start()}
                  className={`${blueBtn} min-h-[40px] px-5`}
                >
                  {requesting ? <Loader2 className="w-4 h-4 animate-spin" /> : mode === 'qr' ? <QrCode className="w-4 h-4" /> : <TelegramPlane />}
                  {mode === 'qr' ? 'Show QR code' : 'Send login code'}
                </button>
                <div>
                  <button
                    type="button"
                    onClick={() => setMode(mode === 'qr' ? 'code' : 'qr')}
                    className="text-[13px] font-medium text-[#2AABEE] hover:text-[#5cc0f2]"
                  >
                    {mode === 'qr' ? 'Log in with a phone number instead' : 'Log in with a QR code instead'}
                  </button>
                </div>
              </div>
            </>
          )}

          {error && (
            <p className="flex items-start gap-1.5 text-xs text-rose-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-white/[0.06]">
          {!showForm ? (
            <button
              type="button"
              onClick={() => {
                setStarted(false);
                setError(null);
              }}
              className="text-xs font-medium text-zinc-400 hover:text-white"
            >
              Start over
            </button>
          ) : (
            <span />
          )}
          <button type="button" onClick={onClose} className="text-[13px] font-medium px-3 py-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06]">
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
