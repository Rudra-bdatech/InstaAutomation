import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Mail, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { DarkSelect } from './DarkSelect';
import { EmailConnectGuide, MicrosoftAppSetup } from './EmailConnectHelp';
import { InfoTip, Switch } from './SettingsUi';
import { MailAppIcon } from './brandIcons';
import { StatusPill, TileHeader, pillBtn, pillBtnBlue, tile, tileRow } from './channelUi';
import OverlayScrollbar from './OverlayScrollbar';

type EmailSettings = {
  connected: boolean;
  address: string;
  provider: string;
  username: string;
  imap_host: string;
  imap_port: number;
  smtp_host: string;
  smtp_port: number;
  folder: string;
  bot_enabled: boolean;
  track_opens: boolean;
  from_name: string;
  signature: string;
  status: string;
  error: string;
  auth: 'basic' | 'microsoft';
  microsoft_ready: boolean;
  providers: { id: string; label: string }[];
};

/** Microsoft's four-square logo, for the sign-in button. */
function MicrosoftLogo() {
  return (
    <svg viewBox="0 0 21 21" className="w-4 h-4 shrink-0" aria-hidden="true">
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';
const primaryBtn =
  'apple-press w-full sm:w-auto min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full transition-colors disabled:bg-white/[0.08] disabled:text-zinc-500 disabled:hover:bg-white/[0.08] disabled:cursor-not-allowed';

/** Settings → Channels → Email: the brand's support mailbox, connected in a dialog. */
export function EmailSettingsCard({
  projectId,
  activity,
  onConnectedChange,
}: {
  projectId: number;
  /** The live graph shown while a mailbox is connected. */
  activity?: ReactNode;
  onConnectedChange?: (connected: boolean) => void;
}) {
  const [s, setS] = useState<EmailSettings | null>(null);
  const [address, setAddress] = useState('');
  const [provider, setProvider] = useState('gmail');
  const [password, setPassword] = useState('');
  const [folder, setFolder] = useState('HelpAssist');
  const [fromName, setFromName] = useState('');
  const [signature, setSignature] = useState('');
  const [botEnabled, setBotEnabled] = useState(false);
  const [imapHost, setImapHost] = useState('');
  const [imapPort, setImapPort] = useState(993);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState(465);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [formMsg, setFormMsg] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);

  const apply = (d: EmailSettings) => {
    setS(d);
    setAddress(d.address);
    setProvider(d.provider || 'gmail');
    setFolder(d.folder || 'HelpAssist');
    setFromName(d.from_name);
    setSignature(d.signature || '');
    setBotEnabled(d.bot_enabled);
    setImapHost(d.imap_host);
    setImapPort(d.imap_port || 993);
    setSmtpHost(d.smtp_host);
    setSmtpPort(d.smtp_port || 465);
    setPassword('');
  };

  useEffect(() => {
    let alive = true;
    api('/api/email/settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: EmailSettings | null) => {
        if (alive && d) apply(d);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [projectId]);

  const connected = !!s?.connected;
  useEffect(() => {
    if (s) onConnectedChange?.(connected);
  }, [s, connected, onConnectedChange]);

  useEffect(() => {
    if (!dialogOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeDialog();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialogOpen]);

  const closeDialog = () => {
    if (s) apply(s);
    setFormMsg(null);
    setDialogOpen(false);
  };

  const save = async (patch: Partial<{ bot_enabled: boolean; quiet: boolean }> = {}) => {
    setBusy(true);
    setMsg(null);
    setFormMsg(null);
    try {
      const r = await api('/api/email/settings', {
        method: 'PUT',
        ...jsonBody({
          address,
          provider,
          password: password || undefined,
          folder,
          from_name: fromName,
          signature,
          bot_enabled: patch.bot_enabled ?? botEnabled,
          imap_host: imapHost,
          imap_port: imapPort,
          smtp_host: smtpHost,
          smtp_port: smtpPort,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        const text = String(d.detail || 'Could not connect the mailbox.');
        if (dialogOpen) setFormMsg(text);
        else setMsg({ ok: false, text });
        if (patch.bot_enabled !== undefined) setBotEnabled(!patch.bot_enabled);
        return;
      }
      apply(d as EmailSettings);
      setDialogOpen(false);
      setMsg({
        ok: true,
        text:
          patch.bot_enabled !== undefined || patch.quiet
            ? 'Saved.'
            : 'Mailbox connected. New emails will appear in the Inbox within a minute.',
      });
    } finally {
      setBusy(false);
    }
  };

  const saveTracking = async (on: boolean) => {
    setS((cur) => (cur ? { ...cur, track_opens: on } : cur));
    const r = await api('/api/email/settings/tracking', { method: 'PUT', ...jsonBody({ track_opens: on }) });
    if (!r.ok) {
      setS((cur) => (cur ? { ...cur, track_opens: !on } : cur));
      setMsg({ ok: false, text: 'Could not save. Try again.' });
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      const r = await api('/api/email/settings', { method: 'DELETE' });
      if (r.ok) apply((await r.json()) as EmailSettings);
      setConfirmOff(false);
      setMsg({
        ok: true,
        text:
          s?.auth === 'microsoft'
            ? 'Mailbox disconnected. Its Microsoft sign-in has been deleted.'
            : 'Mailbox disconnected. Its password has been deleted.',
      });
    } finally {
      setBusy(false);
    }
  };

  if (!s) {
    return (
      <div className={`${tile} space-y-4`} data-testid="email-card">
        <TileHeader
          icon={<MailAppIcon />}
          title="Email"
          subtitle="Connect a Gmail, Outlook or IMAP mailbox. Emails become chats and tickets."
          right={<StatusPill tone="loading">Checking</StatusPill>}
        />
      </div>
    );
  }

  const isGmail = provider === 'gmail';
  const isOutlook = provider === 'outlook';
  const usesNormalPassword = provider === 'hostinger' || provider === 'custom';
  const signedInWithMicrosoft = s.connected && s.auth === 'microsoft';
  const microsoftHref = `/auth/microsoft/start?${new URLSearchParams({
    project_id: String(projectId),
    folder: folder.trim() || 'HelpAssist',
    bot: botEnabled ? 'true' : 'false',
    from_name: fromName.trim(),
  }).toString()}`;
  const folderWord = s.auth === 'microsoft' || isOutlook ? 'folder' : 'label';
  const problem = s.connected && s.status === 'error';

  const form = (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {!isOutlook && (
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Support email address</label>
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="support@yourbrand.com"
              className={inputCls}
              autoComplete="off"
            />
          </div>
        )}
        <div>
          <label className="block text-xs text-zinc-400 mb-1">Email provider</label>
          <DarkSelect
            size="md"
            value={provider}
            onChange={setProvider}
            ariaLabel="Email provider"
            options={s.providers.map((p) => ({ value: p.id, label: p.label }))}
          />
        </div>
      </div>
      <EmailConnectGuide key={provider} provider={provider} defaultOpen={!s.connected} />
      {provider === 'custom' && (
        <div className="grid grid-cols-[1fr_5.5rem] gap-3">
          <input value={imapHost} onChange={(e) => setImapHost(e.target.value)} placeholder="IMAP server (e.g. imap.yourhost.com)" className={inputCls} />
          <input type="number" value={imapPort} onChange={(e) => setImapPort(Number(e.target.value))} className={inputCls} />
          <input value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="SMTP server (e.g. smtp.yourhost.com)" className={inputCls} />
          <input type="number" value={smtpPort} onChange={(e) => setSmtpPort(Number(e.target.value))} className={inputCls} />
        </div>
      )}
      {!isOutlook && (
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <label className="text-xs text-zinc-400">{usesNormalPassword ? 'Mailbox password' : 'App password'}</label>
            <InfoTip
              text={
                usesNormalPassword
                  ? "The mailbox's password (or an app password, if your host offers one). It is stored encrypted and never shown again."
                  : "A special password made in your email account's security settings, only for HelpAssist. Your normal password won't work. You can cancel it anytime."
              }
            />
          </div>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={
              s.connected
                ? 'Leave empty to keep the saved one'
                : isGmail
                  ? '16-character app password'
                  : usesNormalPassword
                    ? 'Mailbox password'
                    : 'App password'
            }
            className={inputCls}
            autoComplete="new-password"
          />
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <div className="flex items-center gap-1.5 h-5 mb-1">
            <label className="text-xs text-zinc-400">{isOutlook ? 'Folder to read' : 'Label to read'}</label>
            <InfoTip
              text={
                isOutlook
                  ? 'HelpAssist only reads this folder. In Outlook, create a folder with this name (at the top level, not inside Inbox) and a rule that moves support emails into it.'
                  : 'HelpAssist only reads this label (folder). In Gmail, create it and a filter that puts support emails in it.'
              }
            />
          </div>
          <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="HelpAssist" className={inputCls} />
        </div>
        <div>
          <label className="flex items-center h-5 mb-1 text-xs text-zinc-400">Sender name (optional)</label>
          <input value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="Your brand's name" maxLength={80} className={inputCls} />
        </div>
      </div>
      <div className="flex items-center justify-between gap-4 text-xs text-zinc-300">
        <span>Bot replies to emails</span>
        <Switch checked={botEnabled} onChange={setBotEnabled} label="Bot replies to emails" />
      </div>
      {isOutlook && (
        <MicrosoftAppSetup ready={Boolean(s?.microsoft_ready)} onChange={(ready) => setS((cur) => (cur ? { ...cur, microsoft_ready: ready } : cur))} />
      )}
      <p className="text-[11px] max-md:text-xs text-zinc-500">
        {isOutlook
          ? "Only emails that arrive after connecting are imported. You sign in on Microsoft's own page, so HelpAssist never sees your password. You can remove access anytime."
          : 'Only emails that arrive after connecting are imported. The password is stored encrypted and never shown again.'}
      </p>
      {formMsg && <p className="text-xs text-rose-300">{formMsg}</p>}
    </div>
  );

  const formActions = isOutlook ? (
    <>
      {s.microsoft_ready ? (
        <a
          href={microsoftHref}
          className="apple-press w-full sm:w-auto min-h-[44px] md:min-h-0 inline-flex items-center justify-center gap-2.5 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full transition-colors"
        >
          <MicrosoftLogo />
          {signedInWithMicrosoft ? 'Sign in with Microsoft again' : 'Sign in with Microsoft'}
        </a>
      ) : null}
      {signedInWithMicrosoft && (
        <button
          disabled={busy}
          onClick={() => void save()}
          className="apple-press min-h-[36px] text-xs font-medium px-3.5 py-1.5 rounded-full text-zinc-200 hover:bg-white/[0.06]"
        >
          {busy ? 'Checking…' : 'Save changes'}
        </button>
      )}
    </>
  ) : (
    <button
      disabled={busy || !address.trim() || (!s.connected && !password)}
      onClick={() => void save()}
      className={primaryBtn}
    >
      {busy ? 'Checking…' : s.connected ? 'Save' : 'Connect mailbox'}
    </button>
  );

  // Always listed, so people can find it; it only works once a mailbox is connected.
  const trackingRow = (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className={`text-[13px] ${s.connected ? 'text-zinc-100' : 'text-zinc-500'}`}>Track opens and clicks</span>
          <InfoTip text="Adds an invisible image and tracked links to email replies, and the image to website chat replies we email to people who left. The Inbox then shows two grey ticks when the email reaches their mailbox, and blue ticks when they open it or click a link. Apple Mail and company mail filters load images by themselves, so those count as delivered, not opened." />
        </div>
        <div className="text-[11px] max-md:text-xs text-zinc-500">
          {s.connected
            ? 'On: ticks show when replies are delivered, opened and clicked. Off: replies show one tick.'
            : 'Connect a mailbox to turn this on.'}
        </div>
      </div>
      <Switch
        checked={s.connected && s.track_opens}
        disabled={!s.connected}
        onChange={(v) => void saveTracking(v)}
        label="Track opens and clicks"
      />
    </div>
  );

  return (
    <div className={`${tile} space-y-4`} data-testid="email-card">
      <TileHeader
        icon={<MailAppIcon />}
        title="Email"
        subtitle={
          s.connected
            ? `${s.address}${s.auth === 'microsoft' ? ' · Signed in with Microsoft' : ''}`
            : 'Connect a Gmail, Outlook or IMAP mailbox. Emails become chats and tickets.'
        }
        right={
          <StatusPill tone={!s.connected ? 'off' : problem ? 'error' : 'on'}>
            {!s.connected ? 'Not connected' : problem ? 'Problem' : 'Connected'}
          </StatusPill>
        }
      />

      {problem && s.error && (
        <p className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 rounded-xl px-3 py-2">{s.error}</p>
      )}

      {!s.connected && (
        <div className={`${tileRow} pt-4 border-t border-white/[0.06]`}>
          <p className="text-[12px] text-zinc-500 leading-relaxed">
            Customer emails land in the Live Inbox and replies go out from your support address. Takes about two minutes.
          </p>
          <button type="button" onClick={() => setDialogOpen(true)} className={pillBtnBlue}>
            <Mail className="w-3.5 h-3.5" />
            Connect
          </button>
        </div>
      )}
      {!s.connected && trackingRow}

      {s.connected && activity}

      {s.connected && (
        <div className="space-y-3.5 pt-4 border-t border-white/[0.06]">
          <p className="text-[12px] text-zinc-500">
            HelpAssist only reads the <span className="text-zinc-200 font-medium">“{s.folder}”</span> {folderWord} of this
            mailbox. Nothing else in it is opened.
          </p>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] text-zinc-100">Bot replies to emails</div>
              <div className="text-[11px] max-md:text-xs text-zinc-500">
                Off: every email waits for your team. On: the bot answers from your Knowledge and hands over when unsure.
              </div>
            </div>
            <Switch
              checked={botEnabled}
              onChange={(v) => {
                setBotEnabled(v);
                void save({ bot_enabled: v });
              }}
              label="Bot replies to emails"
            />
          </div>
          {trackingRow}
          <div>
            <div className="flex items-center gap-1.5 mb-1">
              <label className="text-[13px] text-zinc-100">Email signature</label>
              <InfoTip text="Added under every email reply, from your team and the bot. {name} becomes the name of the teammate who replied (or the sender name for the bot)." />
            </div>
            <textarea
              value={signature}
              onChange={(e) => setSignature(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder={'Thanks,\n{name}\nYourBrand Support'}
              className={`${inputCls} resize-y min-h-[72px]`}
            />
            {signature.trim() !== (s.signature || '').trim() && (
              <div className="mt-2 flex items-center gap-3">
                <button disabled={busy} onClick={() => void save({ quiet: true })} className={primaryBtn}>
                  {busy ? 'Saving…' : 'Save signature'}
                </button>
                <button onClick={() => setSignature(s.signature || '')} className="text-xs text-zinc-400 hover:text-white">
                  Cancel
                </button>
              </div>
            )}
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            {!confirmOff ? (
              <>
                <button type="button" onClick={() => setDialogOpen(true)} className={pillBtn}>
                  {problem ? 'Reconnect' : 'Edit'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmOff(true)}
                  className="apple-press text-[13px] font-medium text-rose-400 hover:text-rose-300 px-2 py-1"
                >
                  Disconnect
                </button>
              </>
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

      {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-400' : 'text-rose-300'}`}>{msg.text}</p>}

      {dialogOpen &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-end md:items-center justify-center p-1.5 md:p-4 bg-black/60 backdrop-blur-sm" onMouseDown={closeDialog}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label={s.connected ? 'Edit email connection' : 'Connect email'}
              onMouseDown={(e) => e.stopPropagation()}
              className="w-full max-w-[600px] max-h-[92dvh] flex flex-col rounded-[22px] border border-white/[0.08] bg-[#18181b] shadow-2xl apple-enter"
            >
              <div className="flex items-center justify-between gap-3 px-6 max-md:px-4 py-5 max-md:py-4 border-b border-white/[0.06]">
                <div className="flex items-center gap-3">
                  <MailAppIcon className="w-10 h-10" />
                  <div>
                    <h3 className="text-base font-semibold text-white">{s.connected ? 'Email settings' : 'Connect email'}</h3>
                    <p className="text-[12px] text-zinc-500">Your support mailbox: emails become chats and tickets.</p>
                  </div>
                </div>
                <button type="button" onClick={closeDialog} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06]">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="px-6 max-md:px-4 py-5 max-md:py-4 overflow-y-auto no-scrollbar relative">{form}<OverlayScrollbar topInset={0} />
              </div>
              <div className="flex flex-wrap items-center justify-end gap-3 px-6 max-md:px-4 py-4 border-t border-white/[0.06]">
                <button type="button" onClick={closeDialog} className="text-[13px] font-medium px-3 py-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06]">
                  Cancel
                </button>
                {formActions}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
