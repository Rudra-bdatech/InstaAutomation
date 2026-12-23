import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Loader2, QrCode, ShieldCheck, Smartphone, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { WhatsAppAppIcon, WhatsAppGlyph } from './brandIcons';
import { StatusPill, TileHeader, tile, tileRow } from './channelUi';
import { Switch } from './SettingsUi';
import { DarkSelect } from './DarkSelect';
import OverlayScrollbar from './OverlayScrollbar';
import { DailyLimit, RiskWarnings } from './WhatsAppSafety';

/** What GET /api/whatsapp returns. */
export interface WhatsAppState {
  configured: boolean;
  status: 'off' | 'starting' | 'qr' | 'code' | 'connecting' | 'linked' | 'error';
  qr: string | null;
  pairing_code: string | null;
  self_number: string;
  self_name: string;
  error: string;
  bot_enabled: boolean;
  paused: boolean;
  sent_today: number;
  daily_limit: number;
  linked_at_ms: number | null;
  known_contacts: number;
  warmup: {
    /** The day whose limit applies now, and the one the number got to by itself. */
    day: number;
    earned_day: number;
    /** Messages a day on each warm-up day. */
    limits: number[];
    max_per_day: number;
    own_risk_max: number;
  };
  followups: boolean;
  keyword_only: boolean;
  keywords: string;
  warnings: { level: 'high' | 'medium'; title: string; text: string }[];
}

const greenBtn =
  'apple-press inline-flex items-center justify-center gap-1.5 min-h-[34px] text-[13px] font-semibold px-4 py-1.5 rounded-full bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed';

function formatNumber(n: string): string {
  if (!n) return '';
  if (n.startsWith('91') && n.length === 12) return `+91 ${n.slice(2, 7)} ${n.slice(7)}`;
  return `+${n}`;
}

const WORKING = new Set(['starting', 'qr', 'code', 'connecting']);

/** Settings → Channels → WhatsApp Web: link a phone like WhatsApp Web does, by QR or code. */
export function WhatsAppWebCard({
  onLinkedChange,
  activity,
}: {
  onLinkedChange?: (linked: boolean) => void;
  /** The live graph shown while a number is linked. */
  activity?: ReactNode;
}) {
  const [state, setState] = useState<WhatsAppState | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api('/api/whatsapp');
    if (r.ok) {
      const d = (await r.json()) as WhatsAppState;
      setState(d);
      return d;
    }
    return null;
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const linked = state?.status === 'linked';
  useEffect(() => {
    if (state) onLinkedChange?.(linked);
  }, [linked, state, onLinkedChange]);

  const patch = async (data: Partial<Pick<WhatsAppState, 'bot_enabled' | 'paused' | 'followups' | 'keyword_only' | 'keywords'>>) => {
    setError(null);
    const r = await api('/api/whatsapp/settings', { method: 'PATCH', ...jsonBody(data) });
    if (r.ok) setState((await r.json()) as WhatsAppState);
    else {
      const d = await r.json().catch(() => null);
      setError(typeof d?.detail === 'string' ? d.detail : 'Could not save. Try again.');
    }
    return r.ok;
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api('/api/whatsapp/disconnect', { method: 'POST' });
      const d = await r.json().catch(() => null);
      if (!r.ok) setError(typeof d?.detail === 'string' ? d.detail : 'Could not disconnect. Try again.');
      else setState(d as WhatsAppState);
    } finally {
      setBusy(false);
      setConfirmOff(false);
    }
  };

  const status = state?.status ?? 'off';
  // A number that was linked and is coming back by itself, after a restart or lost internet.
  const reconnecting = Boolean(state?.self_number) && (status === 'starting' || status === 'connecting');

  return (
    <div className={`${tile} space-y-4`} data-testid="whatsapp-web-card">
      <TileHeader
        icon={<WhatsAppAppIcon />}
        title="WhatsApp Web"
        subtitle={
          linked
            ? `${formatNumber(state!.self_number) || 'Linked'}${state!.self_name ? ` · ${state!.self_name}` : ''}`
            : "Pair your phone's WhatsApp by QR code or a pairing code. No Business API needed."
        }
        right={
          <StatusPill
            tone={
              !state
                ? 'loading'
                : linked
                  ? state.paused
                    ? 'warn'
                    : 'on'
                  : status === 'error'
                    ? 'error'
                    : WORKING.has(status)
                      ? 'working'
                      : 'off'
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
                  : reconnecting
                    ? 'Reconnecting'
                  : WORKING.has(status)
                    ? 'Linking'
                    : 'Not connected'}
          </StatusPill>
        }
      />

      {state && !state.configured && (
        <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-amber-500/[0.08] border border-amber-500/20 text-[11.5px] text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
          <span>WhatsApp isn't set up on this server yet (the WhatsApp service and its secret are missing).</span>
        </div>
      )}

      {state && state.warnings.length > 0 && <RiskWarnings list={state.warnings} />}

      {!linked && (
        <div className={`${tileRow} pt-4 border-t border-white/[0.06]`}>
          <p className={`text-[12px] leading-relaxed ${status === 'error' && state?.error ? 'text-rose-300' : 'text-zinc-500'}`}>
            {((status === 'error' || status === 'connecting') && state?.error) ||
              (reconnecting && 'Reconnecting your number. This can take a minute.') ||
              'Chats land in the Live Inbox and the bot answers first. Each number warms up to a daily send limit.'}
          </p>
          <button
            type="button"
            onClick={() => setOpen(true)}
            disabled={!state || !state.configured}
            className={greenBtn}
          >
            <WhatsAppGlyph className="w-3.5 h-3.5 [&_path]:fill-white" />
            {status === 'error' || WORKING.has(status) ? 'Continue' : 'Connect'}
          </button>
        </div>
      )}

      {linked && activity}

      {linked && state && (
        <div className="space-y-3.5 pt-4 border-t border-white/[0.06]">
          <DailyLimit state={state} onChange={setState} />
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] text-zinc-100">Bot answers first</div>
              <div className="text-[11px] max-md:text-xs text-zinc-500">Replies from your Knowledge; your team takes over when it can't help.</div>
            </div>
            <Switch checked={state.bot_enabled} onChange={(v) => void patch({ bot_enabled: v })} label="Bot answers WhatsApp messages" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] text-zinc-100">Pause automatic replies</div>
              <div className="text-[11px] max-md:text-xs text-zinc-500">Stops every bot reply on WhatsApp at once. Chats still arrive.</div>
            </div>
            <Switch checked={state.paused} onChange={(v) => void patch({ paused: v })} label="Pause WhatsApp automatic replies" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] text-zinc-100">Automatic follow-ups</div>
              <div className="text-[11px] max-md:text-xs text-zinc-500">
                Automations may write to someone who has been quiet for a day: once, then not again until they answer.
              </div>
            </div>
            <Switch checked={state.followups} onChange={(v) => void patch({ followups: v })} label="Automatic WhatsApp follow-ups" />
          </div>
          <KeywordOnly key={state.keywords} state={state} onSave={patch} />
          <p className="flex items-start gap-1.5 text-[11px] max-md:text-xs text-zinc-500">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-emerald-400/80" />
            Only people who message you first get replies, and the bot never answers group chats.
            {state.known_contacts > 0 &&
              ` ${state.known_contacts} existing contact${state.known_contacts === 1 ? '' : 's'} never get bot replies.`}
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
                  {busy ? 'Disconnecting…' : 'Confirm disconnect'}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {error && <p className="text-xs text-rose-300">{error}</p>}

      {open && (
        <ConnectWhatsAppDialog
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

/** For a number that is also used privately: chats without a keyword never reach HelpAssist. */
function KeywordOnly({
  state,
  onSave,
}: {
  state: WhatsAppState;
  onSave: (data: { keyword_only?: boolean; keywords?: string }) => Promise<boolean>;
}) {
  const [words, setWords] = useState(state.keywords);
  const [asking, setAsking] = useState(false); // switched on, but no keyword yet
  const open = state.keyword_only || asking;
  const changed = words.trim() !== state.keywords;
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] text-zinc-100">Only save chats that mention a keyword</div>
          <div className="text-[11px] max-md:text-xs text-zinc-500">
            For a number you also use privately. New people whose first message has none of your keywords are left out: no
            contact, no chat, no bot answer.
          </div>
        </div>
        <Switch
          checked={open}
          onChange={(v) => {
            if (v && !state.keywords) setAsking(true);
            else {
              setAsking(false);
              if (v !== state.keyword_only) void onSave({ keyword_only: v });
            }
          }}
          label="Only save WhatsApp chats that mention a keyword"
        />
      </div>
      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void onSave({ keyword_only: true, keywords: words });
          }}
          className="arrive flex items-center gap-2"
        >
          <input
            value={words}
            onChange={(e) => setWords(e.target.value)}
            maxLength={300}
            autoFocus={asking}
            aria-label="Keywords, separated by commas"
            placeholder="price, demo, order"
            className="flex-1 min-w-0 h-9 bg-black/20 border border-white/[0.1] rounded-xl px-3 text-base md:text-[13px] text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.25]"
          />
          <button type="submit" disabled={!words.trim() || (!changed && state.keyword_only)} className={greenBtn}>
            {state.keyword_only && !changed ? 'Saved' : 'Save'}
          </button>
        </form>
      )}
      {asking && !state.keyword_only && (
        <p className="text-[11px] text-amber-300">Not on yet: add your keywords, separated by commas, and press Save.</p>
      )}
    </div>
  );
}

/** Countries offered in the number picker (dial code without "+"). */
export const COUNTRIES: { iso: string; dial: string }[] = [
  { iso: 'IN', dial: '91' },
  { iso: 'US', dial: '1' },
  { iso: 'GB', dial: '44' },
  { iso: 'AE', dial: '971' },
  { iso: 'SA', dial: '966' },
  { iso: 'SG', dial: '65' },
  { iso: 'MY', dial: '60' },
  { iso: 'AU', dial: '61' },
  { iso: 'CA', dial: '1' },
  { iso: 'BD', dial: '880' },
  { iso: 'NP', dial: '977' },
  { iso: 'LK', dial: '94' },
];

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
const COUNTRY_OPTIONS = COUNTRIES.map((c) => ({ value: c.iso, label: countryNames.of(c.iso) ?? c.iso }));

const panel = 'rounded-2xl bg-white/[0.04] px-4 py-3.5';

function ConnectWhatsAppDialog({
  initial,
  onClose,
  onLinked,
}: {
  initial: WhatsAppState | null;
  onClose: () => void;
  onLinked: (d: WhatsAppState) => void;
}) {
  const [mode, setMode] = useState<'qr' | 'code'>('qr');
  const [country, setCountry] = useState('IN');
  const [national, setNational] = useState('');
  const [importContacts, setImportContacts] = useState(false);
  const [state, setState] = useState<WhatsAppState | null>(initial);
  const [started, setStarted] = useState(Boolean(initial && WORKING.has(initial.status)));
  const [error, setError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const linkedRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // While linking, ask for the newest QR / status every 2 seconds.
  useEffect(() => {
    if (!started) return;
    let stop = false;
    const tick = async () => {
      const r = await api('/api/whatsapp');
      if (!r.ok || stop) return;
      const d = (await r.json()) as WhatsAppState;
      setState(d);
      if (d.status === 'linked' && !linkedRef.current) {
        linkedRef.current = true;
        onLinked(d);
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 2000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [started, onLinked]);

  useEffect(() => {
    // Seen before the country list sees it: with the list open, Escape closes only the list.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dialogRef.current?.querySelector('[aria-expanded="true"]')) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const dial = COUNTRIES.find((c) => c.iso === country)?.dial ?? '91';
  const nationalDigits = national.replace(/\D/g, '').replace(/^0+/, '');
  const numberOk = nationalDigits.length >= 6 && nationalDigits.length <= 14;
  const fullPhone = `${dial}${nationalDigits}`;

  const start = async (restart = false) => {
    setError(null);
    setRequesting(true);
    try {
      const r = await api('/api/whatsapp/connect', {
        method: 'POST',
        ...jsonBody({ phone: fullPhone, mode, restart, import_contacts: importContacts }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) {
        setError(typeof d?.detail === 'string' ? d.detail : 'Could not start. Try again.');
        return;
      }
      setState(d as WhatsAppState);
      setStarted(true);
    } finally {
      setRequesting(false);
    }
  };

  const status = state?.status ?? 'off';
  const showForm = !started || status === 'error' || status === 'off';
  const waiting =
    !showForm && (status === 'starting' || status === 'connecting' || (status === 'qr' && !state?.qr));

  // An error from before this window was opened says nothing about the number typed now.
  const problem = error || (started && status === 'error' ? state?.error : null);

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-end md:items-center justify-center p-1.5 md:p-4 bg-black/50 backdrop-blur-[3px] apple-backdrop"
      onMouseDown={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wa-connect-title"
        onMouseDown={(e) => e.stopPropagation()}
        className="apple-enter w-full max-w-[480px] max-h-[92dvh] flex flex-col rounded-[22px] bg-[#1c1c1f] border border-white/[0.08] shadow-2xl overflow-hidden"
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-4">
          <div>
            <h3 id="wa-connect-title" className="text-[17px] font-semibold tracking-[-0.01em] text-white">Connect WhatsApp Web</h3>
            <p className="text-xs text-zinc-500 mt-0.5">Link the phone that has this number in WhatsApp.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.08]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pb-1 space-y-4 overflow-y-auto no-scrollbar relative">
          <OverlayScrollbar topInset={0} />
          {!showForm && status === 'qr' && state?.qr ? (
            <>
              <div className="mx-auto w-[248px] h-[248px] rounded-2xl bg-white p-2.5">
                <img src={state.qr} alt="WhatsApp QR code" className="w-full h-full" />
              </div>
              {nationalDigits && (
                <p className="text-center text-xs text-zinc-400">
                  Scan with the phone for <span className="font-semibold text-zinc-200">{formatNumber(fullPhone)}</span>
                </p>
              )}
              <Steps>
                <li>Open WhatsApp on that phone.</li>
                <li>
                  Tap <b>Settings</b> (iPhone) or <b>⋮</b> (Android) → <b>Linked devices</b> → <b>Link a device</b>.
                </li>
                <li>Point the phone at this QR code. It refreshes by itself.</li>
              </Steps>
            </>
          ) : !showForm && status === 'code' && state?.pairing_code ? (
            <>
              <div className={`${panel} text-center`}>
                <div className="font-mono text-3xl font-semibold tracking-[0.2em] text-white">
                  {state.pairing_code.replace(/(.{4})(?=.)/, '$1-')}
                </div>
                <div className="text-xs text-zinc-500 mt-1">Your code</div>
              </div>
              <Steps>
                <li>
                  On the phone for <b>{formatNumber(fullPhone)}</b>, WhatsApp should show a notification: tap it. Or open WhatsApp →{' '}
                  <b>Linked devices</b> → <b>Link a device</b>.
                </li>
                <li>
                  Tap <b>Link with phone number instead</b> and type this code.
                </li>
              </Steps>
            </>
          ) : waiting ? (
            <div className="flex flex-col items-center gap-2.5 py-10 text-center text-[13px] text-zinc-300">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
              {status === 'connecting' ? state?.error || 'Linking your phone…' : 'Opening WhatsApp Web… (the first time can take up to 2 minutes)'}
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="wa-phone" className="block text-xs text-zinc-400 mb-1.5">
                  Phone number
                </label>
                <div className="flex gap-2">
                  <DarkSelect
                    size="md"
                    ariaLabel="Country"
                    value={country}
                    options={COUNTRY_OPTIONS}
                    onChange={setCountry}
                    className="w-[116px] shrink-0"
                    menuClassName="!max-h-48"
                  />
                  <div className="flex-1 min-w-0 flex items-center rounded-xl border border-white/[0.08] bg-black/20 focus-within:border-white/25 transition-colors">
                    <span className="pl-3 pr-1.5 text-base md:text-sm text-zinc-500">+{dial}</span>
                    <input
                      id="wa-phone"
                      autoFocus
                      inputMode="tel"
                      autoComplete="tel-national"
                      value={national}
                      onChange={(e) => setNational(e.target.value.replace(/[^\d\s-]/g, ''))}
                      placeholder="98765 43210"
                      className="flex-1 min-w-0 bg-transparent pr-3 py-2 text-base md:text-sm text-white placeholder-zinc-600 focus:outline-none"
                    />
                  </div>
                </div>
                {national && !numberOk && (
                  <p className="text-[11.5px] text-amber-400 mt-1.5">Enter the number without the country code.</p>
                )}
              </div>

              <div className={`${panel} flex items-center justify-between gap-4`}>
                <div className="min-w-0">
                  <div className="text-[13px] text-zinc-100">Import existing contacts</div>
                  <p className="text-[11.5px] text-zinc-500 leading-relaxed mt-0.5">
                    For a number you also use privately. People already in your WhatsApp still reach the Inbox, but the bot
                    never answers them.
                  </p>
                </div>
                <Switch checked={importContacts} onChange={setImportContacts} label="Import existing contacts" />
              </div>

              <ul className="px-1 space-y-1.5 text-[12px] text-zinc-500 leading-relaxed list-disc pl-5">
                <li>Any personal or business number works, if WhatsApp is on that phone.</li>
                <li>Scan with that same phone. Another phone is refused.</li>
                <li>New people get the bot straight away. Turn off "Bot answers first" if you're not ready.</li>
              </ul>
            </>
          )}

          {problem && (
            <p role="alert" className="flex items-start gap-1.5 text-xs text-rose-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
              {problem}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 pt-4 pb-5">
          {showForm ? (
            <button
              type="button"
              onClick={() => setMode(mode === 'qr' ? 'code' : 'qr')}
              className="text-[13px] font-medium text-emerald-400 hover:text-emerald-300"
            >
              {mode === 'qr' ? 'Use a code instead' : 'Scan a QR code instead'}
            </button>
          ) : (
            <button type="button" onClick={() => setStarted(false)} className="text-[13px] font-medium text-zinc-400 hover:text-white">
              Change number
            </button>
          )}
          <div className="flex items-center gap-2 ml-auto">
            <button type="button" onClick={onClose} className="text-[13px] font-medium px-3.5 py-2 rounded-full text-zinc-400 hover:text-white">
              {showForm ? 'Cancel' : 'Close'}
            </button>
            {showForm && (
              <button
                type="button"
                disabled={requesting || !numberOk}
                onClick={() => void start(status === 'error' || WORKING.has(status))}
                className="apple-press inline-flex items-center gap-1.5 text-[13px] font-semibold px-4 py-2 rounded-full bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {requesting ? <Loader2 className="w-4 h-4 animate-spin" /> : mode === 'qr' ? <QrCode className="w-4 h-4" /> : <Smartphone className="w-4 h-4" />}
                {mode === 'qr' ? 'Get QR code' : 'Get code'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className={`${panel} text-[12.5px] text-zinc-300 leading-relaxed space-y-1.5 list-decimal pl-8`}>{children}</ol>;
}
