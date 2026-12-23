import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ChevronDown, Info, Loader2, QrCode, ShieldCheck, Smartphone, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { WhatsAppAppIcon, WhatsAppGlyph } from './brandIcons';
import { StatusPill, TileHeader, tile } from './channelUi';
import { Switch } from './SettingsUi';
import OverlayScrollbar from './OverlayScrollbar';
import { DailyLimit, RiskBox, RiskWarnings } from './WhatsAppSafety';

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
        <div className="flex items-center justify-between gap-4 pt-4 border-t border-white/[0.06]">
          <p className={`text-[12px] leading-relaxed ${status === 'error' && state?.error ? 'text-rose-300' : 'text-zinc-500'}`}>
            {(status === 'error' && state?.error) ||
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
              <div className="text-[11px] text-zinc-500">Replies from your Knowledge; your team takes over when it can't help.</div>
            </div>
            <Switch checked={state.bot_enabled} onChange={(v) => void patch({ bot_enabled: v })} label="Bot answers WhatsApp messages" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] text-zinc-100">Pause automatic replies</div>
              <div className="text-[11px] text-zinc-500">Stops every bot reply on WhatsApp at once. Chats still arrive.</div>
            </div>
            <Switch checked={state.paused} onChange={(v) => void patch({ paused: v })} label="Pause WhatsApp automatic replies" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] text-zinc-100">Automatic follow-ups</div>
              <div className="text-[11px] text-zinc-500">
                Automations may write to someone who has been quiet for a day: once, then not again until they answer.
              </div>
            </div>
            <Switch checked={state.followups} onChange={(v) => void patch({ followups: v })} label="Automatic WhatsApp follow-ups" />
          </div>
          <KeywordOnly key={state.keywords} state={state} onSave={patch} />
          <p className="flex items-start gap-1.5 text-[11px] text-zinc-500">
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
          <div className="text-[11px] text-zinc-500">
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

const fieldLabel = 'text-[11px] font-semibold uppercase tracking-wider text-zinc-400';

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
  const [accepted, setAccepted] = useState(false);
  const [state, setState] = useState<WhatsAppState | null>(initial);
  const [started, setStarted] = useState(Boolean(initial && WORKING.has(initial.status)));
  const [error, setError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const linkedRef = useRef(false);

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
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Connect WhatsApp Web"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-[520px] max-h-[92vh] flex flex-col rounded-2xl border border-white/[0.08] bg-[#18181b] shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 px-6 py-5 border-b border-white/[0.06]">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center">
              <QrCode className="w-5 h-5 text-emerald-400" />
            </span>
            <h3 className="text-base font-semibold text-white">Connect WhatsApp Web</h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-5 overflow-y-auto no-scrollbar relative">
          <OverlayScrollbar topInset={0} />
          {!showForm && status === 'qr' && state?.qr ? (
            <div className="space-y-3">
              <div className="mx-auto w-[248px] h-[248px] rounded-xl bg-white p-2.5">
                <img src={state.qr} alt="WhatsApp QR code" className="w-full h-full" />
              </div>
              {nationalDigits && (
                <p className="text-center text-xs text-zinc-400">
                  Scan with the phone for <span className="font-semibold text-zinc-200">{formatNumber(fullPhone)}</span>
                </p>
              )}
              <ol className="text-xs text-zinc-300 space-y-1 list-decimal pl-4">
                <li>Open WhatsApp on that phone.</li>
                <li>
                  Tap <b>Settings</b> (iPhone) or <b>⋮</b> (Android) → <b>Linked devices</b> → <b>Link a device</b>.
                </li>
                <li>Point the phone at this QR code. It refreshes by itself.</li>
              </ol>
            </div>
          ) : !showForm && status === 'code' && state?.pairing_code ? (
            <div className="space-y-3 text-center">
              <div className={fieldLabel}>Your code</div>
              <div className="font-mono text-3xl font-semibold tracking-[0.25em] text-white">
                {state.pairing_code.replace(/(.{4})(?=.)/, '$1-')}
              </div>
              <ol className="text-xs text-zinc-300 space-y-1 list-decimal pl-4 text-left">
                <li>
                  On the phone for <b>{formatNumber(fullPhone)}</b>, WhatsApp should show a notification: tap it. Or open WhatsApp →{' '}
                  <b>Linked devices</b> → <b>Link a device</b>.
                </li>
                <li>
                  Tap <b>Link with phone number instead</b> and type this code.
                </li>
              </ol>
            </div>
          ) : waiting ? (
            <div className="flex flex-col items-center gap-2.5 py-10 text-sm text-zinc-300">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
              {status === 'connecting' ? 'Linking your phone…' : 'Opening WhatsApp Web… (the first time can take up to 2 minutes)'}
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <label htmlFor="wa-phone" className={fieldLabel}>
                  Phone number
                </label>
                <div className="flex items-stretch rounded-xl border border-white/[0.1] bg-white/[0.03] focus-within:border-emerald-500/60 overflow-hidden">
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
                    id="wa-phone"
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

              <div className="flex items-start gap-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] px-4 py-3.5 text-[12.5px] text-zinc-400 leading-relaxed">
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-zinc-500" />
                <span>
                  Any personal or business number works here, as long as WhatsApp is installed on that phone. Link it with
                  that same phone: a scan from another phone is refused. To keep the bot away from friends and family,
                  switch on "Import existing contacts": people already in your WhatsApp chats still reach the inbox, but
                  the bot never answers them. Anyone new who messages you after you connect gets the bot, so turn off "Bot
                  answers first" until you're ready.
                </span>
              </div>

              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className={fieldLabel}>Import existing contacts</div>
                  <p className="text-[12px] text-zinc-500 mt-1">
                    Mark everyone already in your WhatsApp chats so the bot never replies to them.
                  </p>
                </div>
                <Switch checked={importContacts} onChange={setImportContacts} label="Import existing contacts" />
              </div>

              <div className="space-y-3 rounded-2xl bg-amber-500/[0.08] border border-amber-500/25 px-4 py-3.5">
                <p className="flex items-start gap-2 text-[12.5px] text-amber-300 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    This is free, but not WhatsApp's official way for businesses. WhatsApp can restrict or block a number
                    linked like this. Don't use a number you can't afford to lose.
                  </span>
                </p>
                <RiskBox checked={accepted} onChange={setAccepted}>
                  I understand, and I want to link this number.
                </RiskBox>
              </div>

              <div className="space-y-3 pt-1">
                <button
                  type="button"
                  disabled={requesting || !numberOk || !accepted}
                  onClick={() => void start(status === 'error' || WORKING.has(status))}
                  className={`${greenBtn} min-h-[40px] px-5 text-[13px]`}
                >
                  {requesting ? <Loader2 className="w-4 h-4 animate-spin" /> : mode === 'qr' ? <QrCode className="w-4 h-4" /> : <Smartphone className="w-4 h-4" />}
                  {mode === 'qr' ? 'Get QR code' : 'Get pairing code'}
                </button>
                <div>
                  <button
                    type="button"
                    onClick={() => setMode(mode === 'qr' ? 'code' : 'qr')}
                    className="text-[13px] font-medium text-emerald-500 hover:text-emerald-400"
                  >
                    {mode === 'qr' ? 'Link with phone number instead' : 'Scan a QR code instead'}
                  </button>
                </div>
              </div>
            </>
          )}

          {(error || (status === 'error' && state?.error)) && (
            <p className="flex items-start gap-1.5 text-xs text-rose-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
              {error || state?.error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-white/[0.06]">
          {!showForm ? (
            <button type="button" onClick={() => setStarted(false)} className="text-xs font-medium text-zinc-400 hover:text-white">
              Change number
            </button>
          ) : (
            <span />
          )}
          <button type="button" onClick={onClose} className="text-[13px] font-medium px-3 py-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06]">
            {started && !showForm ? 'Close' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
