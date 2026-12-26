import { useEffect, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, ExternalLink, KeyRound } from 'lucide-react';
import { api, jsonBody } from '../api';

const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';
const primaryBtn =
  'apple-press w-full sm:w-auto min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full transition-colors disabled:bg-white/[0.08] disabled:text-zinc-500 disabled:hover:bg-white/[0.08] disabled:cursor-not-allowed';

function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-0.5 text-sky-300 hover:text-sky-200 underline underline-offset-2"
    >
      {children}
      <ExternalLink className="w-3 h-3" />
    </a>
  );
}

function B({ children }: { children: ReactNode }) {
  return <span className="text-zinc-100 font-medium">{children}</span>;
}

function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="space-y-1.5">
      {items.map((item, i) => (
        <li key={i} className="flex gap-2.5">
          <span className="w-5 h-5 shrink-0 rounded-full bg-white/[0.08] text-[11px] font-semibold text-zinc-200 flex items-center justify-center mt-px">
            {i + 1}
          </span>
          <span className="min-w-0">{item}</span>
        </li>
      ))}
    </ol>
  );
}

const folderStep = (app: string, where: ReactNode) => (
  <>
    In {app}, create a folder named <B>HelpAssist</B> and a rule that moves support emails into it ({where}).
    HelpAssist only ever opens this folder.
  </>
);

const hereStep = (password: string) => (
  <>
    Here: type the support address, paste the {password}, and click <B>Connect mailbox</B>.
  </>
);

/** Numbered "how to connect" steps for the chosen email provider. */
export function EmailConnectGuide({ provider, defaultOpen }: { provider: string; defaultOpen: boolean }) {
  const guides: Record<string, { title: string; steps: ReactNode[]; note?: ReactNode }> = {
    gmail: {
      title: 'Gmail / Google Workspace',
      steps: [
        <>
          Turn on <B>2-Step Verification</B>: <Link href="https://myaccount.google.com/security">Google Account → Security</Link>.
        </>,
        <>
          Make an app password: <Link href="https://myaccount.google.com/apppasswords">App passwords</Link>, name it{' '}
          <B>HelpAssist</B>, click Create and copy the 16 letters.
        </>,
        <>
          In Gmail, create a label named <B>HelpAssist</B> (left menu → Labels → +).
        </>,
        <>
          Gmail Settings → <B>Filters and Blocked Addresses</B> → Create a new filter → <B>To:</B> your support address →
          Create filter → tick <B>Apply the label: HelpAssist</B>. HelpAssist only ever opens this label.
        </>,
        hereStep('16-letter app password'),
      ],
      note: (
        <>
          Google Workspace: if App passwords says it isn&apos;t available, your Workspace admin needs to allow 2-Step
          Verification first.
        </>
      ),
    },
    zoho: {
      title: 'Zoho Mail',
      steps: [
        <>
          Turn on IMAP: Zoho Mail → Settings → <B>Mail Accounts</B> → IMAP → enable <B>IMAP Access</B>.
        </>,
        <>
          Make an app password: <Link href="https://accounts.zoho.com/home#security/app_password">Zoho Accounts → Security → App Passwords</Link>{' '}
          → Generate New Password, name it <B>HelpAssist</B>.
        </>,
        folderStep('Zoho Mail', 'Settings → Filters → New filter → To contains your support address → Move to folder'),
        hereStep('app password'),
      ],
    },
    zoho_in: {
      title: 'Zoho Mail (India)',
      steps: [
        <>
          Turn on IMAP: Zoho Mail → Settings → <B>Mail Accounts</B> → IMAP → enable <B>IMAP Access</B>.
        </>,
        <>
          Make an app password: <Link href="https://accounts.zoho.in/home#security/app_password">Zoho Accounts → Security → App Passwords</Link>{' '}
          → Generate New Password, name it <B>HelpAssist</B>.
        </>,
        folderStep('Zoho Mail', 'Settings → Filters → New filter → To contains your support address → Move to folder'),
        hereStep('app password'),
      ],
    },
    yahoo: {
      title: 'Yahoo Mail',
      steps: [
        <>
          Make an app password: <Link href="https://login.yahoo.com/account/security">Yahoo Account Security</Link> →{' '}
          <B>Generate app password</B>, name it <B>HelpAssist</B> (2-step verification must be on).
        </>,
        folderStep('Yahoo Mail', 'Settings → More Settings → Filters → Add new filters → To contains your support address'),
        hereStep('app password'),
      ],
    },
    hostinger: {
      title: 'Hostinger Email',
      steps: [
        <>
          Hostinger uses the mailbox&apos;s <B>normal password</B> (it has no app passwords). Forgot it? hPanel → Emails →
          your mailbox → Change password.
        </>,
        folderStep('Hostinger Webmail', 'Settings → Filters → move emails sent to your support address'),
        hereStep('mailbox password'),
      ],
    },
    outlook: {
      title: 'Outlook / Microsoft 365',
      steps: [
        <>
          In Outlook, create a folder named <B>HelpAssist</B> at the <B>top level</B> (right-click your account name →
          Create new folder, not inside Inbox).
        </>,
        <>
          Outlook Settings → Mail → <B>Rules</B> → Add new rule → condition <B>Sent to</B> your support address → action{' '}
          <B>Move to</B> HelpAssist. HelpAssist only ever opens this folder.
        </>,
        <>
          Click <B>Sign in with Microsoft</B>, pick the support mailbox and click <B>Accept</B>. You type your password
          on Microsoft&apos;s page, never here.
        </>,
      ],
      note: <>Company accounts: if Microsoft says admin approval is needed, your IT admin approves HelpAssist once.</>,
    },
    custom: {
      title: 'Other email host',
      steps: [
        <>
          Find your host&apos;s <B>IMAP</B> and <B>SMTP</B> server names in its help pages (usually IMAP port 993, SMTP
          465 or 587).
        </>,
        <>Use the mailbox password, or an app password if your host offers one.</>,
        folderStep('your webmail', 'usually under Settings → Filters or Rules'),
        <>
          Fill in the servers below, the address and password, and click <B>Connect mailbox</B>.
        </>,
      ],
    },
  };
  const guide = guides[provider] ?? guides.custom;
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-zinc-200"
      >
        <span>How to connect {guide.title}</span>
        <ChevronDown className={`w-3.5 h-3.5 text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="px-3.5 pb-3.5 text-xs text-zinc-400 leading-relaxed space-y-2.5">
          <Steps items={guide.steps} />
          {guide.note && <p className="text-[11px] text-zinc-500">{guide.note}</p>}
        </div>
      )}
    </div>
  );
}

type MicrosoftApp = {
  configured: boolean;
  source: 'helpassist' | 'server' | null;
  client_id: string;
  redirect_uri: string;
};

function CopyBox({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 bg-black/30 border border-white/[0.08] rounded-lg pl-3 pr-1 py-1">
      <code className="flex-1 min-w-0 truncate text-[11px] text-zinc-200">{value}</code>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
        className="apple-press shrink-0 inline-flex items-center gap-1 text-[11px] text-zinc-300 hover:text-white px-2 py-1 rounded-md hover:bg-white/[0.06]"
      >
        {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/**
 * One-time Outlook sign-in setup (admins): register a free Microsoft app and paste its ID and
 * secret. Shown in place of the Sign in with Microsoft button until it is done.
 */
export function MicrosoftAppSetup({ ready, onChange }: { ready: boolean; onChange: (ready: boolean) => void }) {
  const [app, setApp] = useState<MicrosoftApp | null>(null);
  const [notAdmin, setNotAdmin] = useState(false);
  const [editing, setEditing] = useState(false);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    api('/api/email/microsoft-app')
      .then((r) => {
        if (alive && r.status === 403) setNotAdmin(true);
        return r.ok ? r.json() : null;
      })
      .then((d: MicrosoftApp | null) => {
        if (alive && d) setApp(d);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // One app serves every project, so a project's manager can't set it up.
  if (notAdmin && !ready) {
    return <p className="text-[11px] max-md:text-xs text-amber-300/90">Outlook sign-in isn’t set up yet. Ask an admin to do it once.</p>;
  }
  if (!app) return null;

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api('/api/email/microsoft-app', {
        method: 'PUT',
        ...jsonBody({ client_id: clientId.trim(), client_secret: secret.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setMsg({ ok: false, text: String(d.detail || 'Could not save. Please check both values.') });
        return;
      }
      setApp(d as MicrosoftApp);
      setSecret('');
      setEditing(false);
      setMsg({ ok: true, text: 'Microsoft accepted the app. Outlook sign-in is ready.' });
      onChange(true);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      const r = await api('/api/email/microsoft-app', { method: 'DELETE' });
      if (r.ok) {
        const d = (await r.json()) as MicrosoftApp;
        setApp(d);
        onChange(d.configured);
        setMsg({ ok: true, text: 'The saved Microsoft app was removed.' });
      }
    } finally {
      setBusy(false);
    }
  };

  // Already set up: a quiet line with a way to change it.
  if (app.configured && !editing) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500">
        <span className="inline-flex items-center gap-1">
          <Check className="w-3 h-3 text-emerald-400" />
          Outlook sign-in is set up
          {app.source === 'server' ? ' (in the server settings)' : ''}.
        </span>
        <button type="button" onClick={() => setEditing(true)} className="text-zinc-400 hover:text-white underline underline-offset-2">
          Change Microsoft app
        </button>
        {app.source === 'helpassist' && (
          <button type="button" disabled={busy} onClick={() => void remove()} className="text-rose-300/80 hover:text-rose-300 underline underline-offset-2">
            Remove
          </button>
        )}
        {msg && <span className={msg.ok ? 'text-emerald-400' : 'text-rose-300'}>{msg.text}</span>}
      </div>
    );
  }

  return (
    <div className="w-full rounded-xl border border-amber-500/20 bg-amber-500/[0.04] p-3.5 space-y-3 text-xs text-zinc-400 leading-relaxed">
      <div className="flex items-center gap-2 text-sm font-medium text-amber-200">
        <KeyRound className="w-4 h-4" />
        {app.configured ? 'Change the Microsoft app' : 'One-time setup: Outlook sign-in'}
      </div>
      <p>
        Outlook needs HelpAssist to be registered with Microsoft once (free, about 10 minutes). After that, every project
        can use Sign in with Microsoft.
      </p>
      <Steps
        items={[
          <>
            Open <Link href="https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade">portal.azure.com → App registrations</Link>{' '}
            → <B>New registration</B>.
          </>,
          <>
            Name: <B>HelpAssist</B>. Supported account types: <B>Any Entra ID tenant + personal Microsoft accounts</B>.
          </>,
          <div className="space-y-1.5">
            <div>
              Redirect URI: choose <B>Web</B> and paste this exactly:
            </div>
            <CopyBox value={app.redirect_uri} />
          </div>,
          <>
            Click Register. Copy the <B>Application (client) ID</B> into the first box below.
          </>,
          <>
            Open <B>Certificates &amp; secrets</B> → New client secret (24 months) → copy the <B>Value</B> column (not the
            Secret ID) into the second box.
          </>,
        ]}
      />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        <div>
          <label className="block text-xs text-zinc-400 mb-1">Application (client) ID</label>
          <input
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="1a2b3c4d-1234-5678-9abc-1234567890ab"
            className={inputCls}
            autoComplete="off"
          />
        </div>
        <div>
          <label className="block text-xs text-zinc-400 mb-1">Client secret value</label>
          <input
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="Paste the Value"
            className={inputCls}
            autoComplete="new-password"
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button disabled={busy || !clientId.trim() || !secret.trim()} onClick={() => void save()} className={primaryBtn}>
          {busy ? 'Checking with Microsoft…' : 'Save and check'}
        </button>
        {app.configured && (
          <button onClick={() => { setEditing(false); setMsg(null); }} className="text-xs text-zinc-400 hover:text-white">
            Cancel
          </button>
        )}
      </div>
      {msg && <p className={msg.ok ? 'text-emerald-400' : 'text-rose-300'}>{msg.text}</p>}
      <p className="text-[11px] text-zinc-500">
        The secret is stored encrypted and never shown again. Microsoft secrets expire (24 months): when it does, paste a
        new one here.
      </p>
    </div>
  );
}
