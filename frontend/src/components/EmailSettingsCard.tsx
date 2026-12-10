import { useEffect, useState } from 'react';
import { Mail } from 'lucide-react';
import { api, jsonBody } from '../api';
import { DarkSelect } from './DarkSelect';
import { EmailConnectGuide, MicrosoftAppSetup } from './EmailConnectHelp';
import { InfoTip, SectionTitle, Switch } from './SettingsUi';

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
const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-4 sm:p-5 space-y-4';

/** Project settings → Email: connect the brand's support mailbox. */
export function EmailSettingsCard({ projectId }: { projectId: number }) {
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
  const [editing, setEditing] = useState(false);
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

  const save = async (patch: Partial<{ bot_enabled: boolean; quiet: boolean }> = {}) => {
    setBusy(true);
    setMsg(null);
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
        setMsg({ ok: false, text: String(d.detail || 'Could not connect the mailbox.') });
        if (patch.bot_enabled !== undefined) setBotEnabled(!patch.bot_enabled);
        return;
      }
      apply(d as EmailSettings);
      setEditing(false);
      setMsg({ ok: true, text: patch.bot_enabled !== undefined || patch.quiet ? 'Saved.' : 'Mailbox connected. New emails will appear in the Inbox within a minute.' });
    } finally {
      setBusy(false);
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

  if (!s) return null;
  const showForm = !s.connected || editing;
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

  return (
    <>
      <SectionTitle
        icon={<Mail className="w-4 h-4 text-sky-300" />}
        tint="bg-sky-500/15"
        title="Email"
        info="Customer emails to your support mailbox land in the Inbox, and replies go out from that address"
      />
      <div className={card}>
        <div className="flex flex-wrap justify-between items-center gap-3">
          <span className="inline-flex items-center gap-2 text-sm text-white min-w-0">
            <span
              className={`w-2 h-2 shrink-0 rounded-full ${
                !s.connected ? 'bg-zinc-500' : s.status === 'error' ? 'bg-rose-400' : 'bg-emerald-400'
              }`}
            />
            <span className="truncate">
              {!s.connected ? 'Not connected' : s.status === 'error' ? `Problem · ${s.address}` : `Connected · ${s.address}`}
            </span>
          </span>
          {s.connected && !editing && (
            <div className="flex gap-2">
              <button
                onClick={() => setEditing(true)}
                className="apple-press inline-flex items-center min-h-[36px] text-xs font-medium px-3.5 py-1.5 rounded-full text-zinc-200 hover:bg-white/[0.06]"
              >
                {s.status === 'error' ? 'Reconnect' : 'Edit'}
              </button>
              {!confirmOff ? (
                <button
                  onClick={() => setConfirmOff(true)}
                  className="apple-press inline-flex items-center min-h-[36px] text-xs font-medium px-3.5 py-1.5 rounded-full text-rose-300 hover:bg-rose-500/10"
                >
                  Disconnect
                </button>
              ) : (
                <span className="flex items-center gap-2">
                  <button
                    disabled={busy}
                    onClick={() => void disconnect()}
                    className="apple-press min-h-[36px] text-xs font-medium px-3.5 py-1.5 rounded-full bg-rose-500/90 text-white hover:bg-rose-500"
                  >
                    Yes, disconnect
                  </button>
                  <button onClick={() => setConfirmOff(false)} className="text-xs text-zinc-400 hover:text-white px-2">
                    Cancel
                  </button>
                </span>
              )}
            </div>
          )}
        </div>

        {s.connected && s.status === 'error' && s.error && (
          <p className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 rounded-xl px-3 py-2">{s.error}</p>
        )}

        {s.connected && !editing && (
          <>
            <p className="text-xs text-zinc-400">
              HelpAssist only reads the <span className="text-zinc-200 font-medium">“{s.folder}”</span> {folderWord} of this
              mailbox. Nothing else in it is opened.
              {s.auth === 'microsoft' && ' Signed in with Microsoft.'}
            </p>
            <div className="flex items-center justify-between gap-4 text-xs text-zinc-300">
              <span className="flex items-center gap-1.5">
                <span>Bot replies to emails</span>
                <InfoTip text="Off: every email waits for your team. On: the bot answers from your knowledge and hands over when it isn't sure." />
              </span>
              <Switch
                checked={botEnabled}
                onChange={(v) => {
                  setBotEnabled(v);
                  void save({ bot_enabled: v });
                }}
                label="Bot replies to emails"
              />
            </div>
            <div>
              <div className="flex items-center gap-1.5 mb-1">
                <label className="text-xs text-zinc-400">Email signature</label>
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
          </>
        )}

        {showForm && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {!isOutlook && (
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Support email address</label>
                  <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="support@yourbrand.com" className={inputCls} autoComplete="off" />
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
            <div className="flex flex-wrap items-center gap-3">
              {isOutlook ? (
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
                    <button disabled={busy} onClick={() => void save()} className="apple-press min-h-[36px] text-xs font-medium px-3.5 py-1.5 rounded-full text-zinc-200 hover:bg-white/[0.06]">
                      {busy ? 'Checking…' : 'Save changes'}
                    </button>
                  )}
                </>
              ) : (
                <button disabled={busy || !address.trim() || (!s.connected && !password)} onClick={() => void save()} className={primaryBtn}>
                  {busy ? 'Checking…' : s.connected ? 'Save' : 'Connect mailbox'}
                </button>
              )}
              {editing && (
                <button onClick={() => { apply(s); setEditing(false); }} className="text-xs text-zinc-400 hover:text-white">
                  Cancel
                </button>
              )}
            </div>
            {isOutlook && (
              <MicrosoftAppSetup onChange={(ready) => setS((cur) => (cur ? { ...cur, microsoft_ready: ready } : cur))} />
            )}
            <p className="text-[11px] text-zinc-500">
              {isOutlook
                ? "Only emails that arrive after connecting are imported. You sign in on Microsoft's own page, so HelpAssist never sees your password. You can remove access anytime."
                : 'Only emails that arrive after connecting are imported. The password is stored encrypted and never shown again.'}
            </p>
          </div>
        )}

        {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-400' : 'text-rose-300'}`}>{msg.text}</p>}
      </div>
    </>
  );
}
