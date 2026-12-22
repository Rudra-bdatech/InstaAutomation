import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  KeyRound,
  Link2,
  MessageCircle,
} from 'lucide-react';
import {
  AndroidSmsAppIcon,
  InstagramAppIcon,
  InstagramGlyph,
  LineAppIcon,
  MailAppIcon,
  MessengerAppIcon,
  MessengerGlyph,
  SkoolAppIcon,
  TelegramAppIcon,
  TwilioAppIcon,
  ViberAppIcon,
  WebWidgetAppIcon,
  WhatsAppGlyph,
} from './brandIcons';
import { WhatsAppWebCard } from './WhatsAppWebCard';
import { api, type ProjectDetail } from '../api';
import { InfoTip } from './SettingsUi';
import { SettingsTabs, type SettingsSection } from './ProjectSettings';

type Status = 'connected' | 'off' | 'loading';

interface EmailStatus {
  connected: boolean;
  address: string;
}

interface IgStats {
  days: number;
  total_sent: number;
  total_received: number;
  daily: { date: string; label: string; sent: number; received: number }[];
}

function IgSparkline({
  daily,
  metric,
}: {
  daily: IgStats['daily'];
  metric: 'sent' | 'received';
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 640;
  const h = 68;
  const padX = 4;
  const padTop = 8;
  const padBottom = 4;
  const values = daily.map((d) => d[metric]);
  const max = Math.max(1, ...values);
  const stepX = values.length > 1 ? (w - padX * 2) / (values.length - 1) : 0;
  const pts = values.map((v, i) => ({
    x: padX + i * stepX,
    y: padTop + (1 - v / max) * (h - padTop - padBottom),
    label: daily[i].label,
    value: v,
  }));
  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaD = pts.length
    ? `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${h} L${pts[0].x.toFixed(1)},${h} Z`
    : '';
  const active = hoverIdx !== null ? pts[hoverIdx] : null;

  return (
    <div
      className="relative w-full h-[68px] select-none"
      onMouseLeave={() => setHoverIdx(null)}
    >
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full h-full overflow-visible">
        <defs>
          <linearGradient id="ig-spark-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e11d48" stopOpacity="0.26" />
            <stop offset="100%" stopColor="#e11d48" stopOpacity="0.0" />
          </linearGradient>
        </defs>
        <path d={areaD} fill="url(#ig-spark-fill)" />
        <path d={lineD} fill="none" stroke="#e11d48" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="absolute inset-0 flex">
        {pts.map((p, i) => (
          <div
            key={p.label}
            className="flex-1 h-full cursor-crosshair"
            onMouseEnter={() => setHoverIdx(i)}
          />
        ))}
      </div>
      {active && (
        <div
          className="pointer-events-none absolute -top-7 px-2 py-0.5 rounded-md bg-[#1f1f23] border border-white/[0.1] text-[10.5px] font-medium text-white shadow-lg whitespace-nowrap -translate-x-1/2"
          style={{ left: `${(active.x / w) * 100}%` }}
        >
          {active.label}: {active.value} {metric}
        </div>
      )}
    </div>
  );
}

const card = 'rounded-2xl border border-white/[0.06] bg-[#141416] p-5 space-y-3.5';

function StatusBadge({ status, beta }: { status: Status; beta?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {beta && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide bg-amber-500/15 text-amber-300">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
          Beta
        </span>
      )}
      <span
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide ${
          status === 'connected'
            ? 'bg-emerald-500/15 text-emerald-300'
            : 'bg-white/[0.06] text-zinc-400'
        }`}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full ${
            status === 'connected'
              ? 'bg-emerald-400'
              : status === 'loading'
                ? 'bg-zinc-500 animate-pulse'
                : 'bg-zinc-500'
          }`}
        />
        {status === 'connected' ? 'Connected' : status === 'loading' ? 'Checking' : 'Not connected'}
      </span>
    </span>
  );
}

function StackedChannelCard({
  title,
  description,
  action,
  betaNotice,
  privateNotice,
  rowIcon,
  rowTint,
  rowLabel,
  status,
  statusDetail,
  betaTag,
  footerNote,
}: {
  title: string;
  description: string;
  action: ReactNode;
  betaNotice?: boolean;
  privateNotice?: string;
  rowIcon?: ReactNode;
  rowTint?: string;
  rowLabel?: string;
  status?: Status;
  statusDetail?: string;
  betaTag?: boolean;
  footerNote?: string;
}) {
  return (
    <div className={card}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-white">{title}</h3>
          <p className="text-xs text-zinc-400 mt-0.5 leading-relaxed">{description}</p>
        </div>
        <div className="shrink-0">{action}</div>
      </div>

      {betaNotice && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-500/[0.08] border border-amber-500/20 text-[11.5px] text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>Beta: this channel is new, expect occasional issues.</span>
        </div>
      )}

      {privateNotice && (
        <div className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.06] text-[11.5px] text-zinc-400">
          {privateNotice}
        </div>
      )}

      {rowLabel && status ? (
        <div className="flex items-center gap-3 pt-3 border-t border-white/[0.06]">
          {rowTint ? (
            <span className={`w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0 ${rowTint}`}>
              {rowIcon}
            </span>
          ) : (
            <span className="shrink-0">{rowIcon}</span>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold text-white">{rowLabel}</span>
              <StatusBadge status={status} beta={betaTag} />
            </div>
            {statusDetail && <p className="text-xs text-zinc-500 mt-0.5 truncate">{statusDetail}</p>}
          </div>
        </div>
      ) : (
        statusDetail && (
          <p className="text-xs text-zinc-500 pt-2.5 border-t border-white/[0.06]">{statusDetail}</p>
        )
      )}

      {footerNote && <p className="text-[11.5px] text-zinc-500">{footerNote}</p>}
    </div>
  );
}

const manageBtn =
  'apple-press inline-flex items-center gap-1.5 min-h-[32px] text-xs font-medium px-3.5 py-1.5 rounded-xl border border-white/[0.08] bg-white/[0.06] text-zinc-100 hover:bg-white/[0.1]';

const disabledBtn =
  'inline-flex items-center gap-1.5 min-h-[32px] text-xs font-medium px-3.5 py-1.5 rounded-xl border border-white/[0.06] bg-white/[0.04] text-zinc-400 opacity-65 cursor-not-allowed';

/** Settings → Channels: every place customers can reach this project, and whether it's set up. */
export function ChannelsPage({
  projectId,
  onSectionChange,
  showBanners,
}: {
  projectId: number;
  onSectionChange: (s: SettingsSection) => void;
  showBanners: boolean;
}) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [email, setEmail] = useState<EmailStatus | null>(null);
  const [igStats, setIgStats] = useState<IgStats | null>(null);
  const [igMetric, setIgMetric] = useState<'sent' | 'received'>('sent');
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [waLinked, setWaLinked] = useState(false);

  useEffect(() => {
    setProject(null);
    setEmail(null);
    setIgStats(null);
    setError(null);
    api(`/api/projects/${projectId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('load'))))
      .then((d: ProjectDetail) => setProject(d))
      .catch(() => setError('Could not load channels. Refresh the page to try again.'));
    api(`/api/projects/${projectId}/instagram-stats?days=30`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: IgStats | null) => setIgStats(d))
      .catch(() => setIgStats(null));
    api('/api/email/settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: EmailStatus | null) => setEmail(d ?? { connected: false, address: '' }))
      .catch(() => setEmail({ connected: false, address: '' }));
  }, [projectId]);

  const disconnectIg = async () => {
    if (!project || disconnecting) return;
    if (!window.confirm('Disconnect Instagram from this project?')) return;
    setDisconnecting(true);
    try {
      const r = await api(`/api/projects/${projectId}/disconnect-instagram`, { method: 'POST' });
      if (r.ok) {
        const d = (await r.json()) as ProjectDetail;
        setProject(d);
      } else {
        setError('Could not disconnect Instagram. Please try again.');
      }
    } finally {
      setDisconnecting(false);
    }
  };

  const origins = project?.widget_origins ?? [];
  const websiteStatus: Status = !project ? 'loading' : origins.length ? 'connected' : 'off';
  const igStatus: Status = !project ? 'loading' : project.ig_connected ? 'connected' : 'off';
  const emailStatus: Status = !email ? 'loading' : email.connected ? 'connected' : 'off';
  const connected =
    [websiteStatus, igStatus, emailStatus].filter((s) => s === 'connected').length + (waLinked ? 1 : 0);

  const manage = (
    <button type="button" onClick={() => onSectionChange('general')} className={manageBtn}>
      Manage <ChevronRight className="w-3.5 h-3.5" />
    </button>
  );

  const soonBtn = (label: string, icon: ReactNode, name: string, primaryGreen = false) => (
    <button
      type="button"
      disabled
      title={`${name} integration is coming soon`}
      className={
        primaryGreen
          ? 'inline-flex items-center gap-1.5 min-h-[32px] text-xs font-semibold px-3.5 py-1.5 rounded-xl bg-emerald-600/25 text-emerald-300 border border-emerald-500/25 opacity-75 cursor-not-allowed'
          : disabledBtn
      }
    >
      {icon}
      <span>{label}</span>
    </button>
  );

  return (
    <div className="w-full space-y-5">
      <SettingsTabs section="channels" onChange={onSectionChange} showBanners={showBanners} />
      <header>
        <h2 className="flex items-center gap-1.5 text-xl font-semibold tracking-[-0.02em] text-white">
          Channels
          <InfoTip text="The places your customers can message you. Every connected channel's chats land in the same Live Inbox, and the chatbot answers on each of them from your Knowledge." />
        </h2>
        <p className="text-xs text-zinc-500 mt-1">
          WhatsApp, SMS, Instagram, Messenger, and the website widget
          {project && email ? ` · ${connected} of 4 live channels connected.` : '.'}
        </p>
      </header>

      {error && (
        <p className="text-sm text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-xl px-4 py-3">{error}</p>
      )}

      <div className="space-y-4">
        <StackedChannelCard
          title="Connect link"
          description="One link you send to someone so they connect their own accounts here, with no login."
          action={soonBtn('Get link', <Link2 className="w-3.5 h-3.5" />, 'Connect link')}
        />

        <div className={card}>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-white">Instagram & Messenger</h3>
              <p className="text-xs text-zinc-400 mt-0.5 leading-relaxed">
                The official Meta connection, through Facebook. For Instagram business or creator accounts linked to a Facebook Page: DMs, comment-to-DM and Story replies. This is the one most accounts need.
              </p>
            </div>
            <div className="shrink-0">
              {/* Starts Meta's login for this project (Facebook Login with a Page). */}
              <a href={`/auth/meta/start?project_id=${projectId}`} className={manageBtn}>
                <InstagramGlyph className="w-3.5 h-3.5" />
                <MessengerGlyph className="w-3.5 h-3.5" />
                <span>{project?.ig_connected ? 'Reconnect' : 'Connect'}</span>
              </a>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-3 border-t border-white/[0.06]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex items-center gap-1.5 shrink-0">
                <InstagramAppIcon className="w-8 h-8" />
                <MessengerAppIcon className="w-8 h-8" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-semibold text-white">Meta</span>
                  <StatusBadge status={igStatus} />
                </div>
                <p className="text-xs text-zinc-500 mt-0.5 truncate">
                  {igStatus === 'loading'
                    ? 'Checking…'
                    : project?.ig_connected
                      ? `${project.ig_handle ? `@${project.ig_handle} · ` : ''}Instagram + Messenger`
                      : 'Instagram + Messenger · Not connected yet.'}
                </p>
              </div>
            </div>
            {project?.ig_connected && (
              <button
                type="button"
                disabled={disconnecting}
                onClick={() => void disconnectIg()}
                className="text-xs font-medium text-rose-400 hover:text-rose-300 disabled:opacity-50 shrink-0"
              >
                {disconnecting ? 'Disconnecting…' : 'Disconnect'}
              </button>
            )}
          </div>

          {project && !project.ig_connected && (
            <div className="space-y-2.5 pt-3 border-t border-white/[0.06]">
              <p className="text-xs text-zinc-400 leading-relaxed">
                No Facebook Page? Connect your Instagram account directly. Only for Instagram accounts without a
                Facebook Page: if yours is linked to a Page, use Connect above and pick that Page, or messages arrive
                late or not at all.
              </p>
              <div className="flex items-center gap-1.5">
                <a
                  href={`/auth/meta/start?project_id=${projectId}&via=instagram`}
                  className={manageBtn}
                  data-testid="connect-with-instagram"
                >
                  <InstagramGlyph className="w-3.5 h-3.5" />
                  <span>Connect with Instagram</span>
                </a>
                <InfoTip text="For an Instagram professional account that is not linked to a Facebook Page. If your Instagram account is linked to a Page, use Connect above instead and pick that Page, otherwise its messages arrive late or not at all." />
              </div>
            </div>
          )}

          <div className="space-y-3 pt-3 border-t border-white/[0.06]">
            {project?.ig_connected && (
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-2">
                  Select Facebook / Instagram Page
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-700/80 text-white text-xs font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{project.name}</span>
                  {project.ig_handle && (
                    <>
                      <InstagramGlyph className="w-3 h-3 ml-0.5" />
                      <span className="opacity-90">@{project.ig_handle}</span>
                    </>
                  )}
                </span>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                <span>Instagram · Last 30 days</span>
                <select
                  aria-label="Instagram metric"
                  value={igMetric}
                  onChange={(e) => setIgMetric(e.target.value === 'received' ? 'received' : 'sent')}
                  className="bg-transparent text-zinc-300 text-[11px] font-medium normal-case tracking-normal cursor-pointer focus:outline-none"
                >
                  <option value="sent" className="bg-[#18181b] text-white">
                    {igStats ? igStats.total_sent : 0} sent
                  </option>
                  <option value="received" className="bg-[#18181b] text-white">
                    {igStats ? igStats.total_received : 0} received
                  </option>
                </select>
              </div>
              {igStats ? (
                <IgSparkline daily={igStats.daily} metric={igMetric} />
              ) : (
                <div className="h-[68px] rounded-xl bg-white/[0.02] animate-pulse" />
              )}
            </div>

            <div className="space-y-1 text-xs text-zinc-400">
              <p>
                Instagram: New chats answered by{' '}
                <span className="text-zinc-200 font-medium">{project?.name ?? 'this workspace'}</span>.{' '}
                <button
                  type="button"
                  onClick={() => onSectionChange('general')}
                  className="underline underline-offset-2 text-zinc-300 hover:text-white"
                >
                  Change
                </button>
              </p>
              <p className="text-zinc-500">Messenger: Not connected yet.</p>
            </div>
          </div>
        </div>

        <StackedChannelCard
          title="WhatsApp Business API"
          description="Official WhatsApp numbers — use one you own or get one from us, connected the way you choose."
          action={soonBtn('Connect WhatsApp', <WhatsAppGlyph className="w-3.5 h-3.5" />, 'WhatsApp Business API', true)}
          statusDetail="No WhatsApp Business numbers yet. Buy a managed number, or connect your own Meta Cloud API."
        />

        <WhatsAppWebCard onLinkedChange={setWaLinked} />

        <StackedChannelCard
          title="Telegram"
          description="Connect a personal Telegram account to reply to DMs from your own number."
          action={soonBtn('Connect', <TelegramAppIcon className="w-4 h-4 rounded-[4px]" />, 'Telegram')}
          betaNotice
          rowIcon={<TelegramAppIcon className="w-8 h-8" />}
          rowLabel="Telegram"
          status="off"
          statusDetail="Not connected yet."
        />

        <StackedChannelCard
          title="Instagram (Personal)"
          description="Sign in with your Instagram username and password instead of Meta, so it also works on a personal account. Sees your follower list and can welcome new followers."
          action={soonBtn('Connect', <InstagramGlyph className="w-3.5 h-3.5" />, 'Instagram (Personal)')}
          privateNotice="Instagram (Personal) is in private beta and isn't enabled on your account yet."
          rowIcon={<InstagramAppIcon className="w-8 h-8" />}
          rowLabel="Instagram"
          status="off"
          statusDetail="Not connected yet."
        />

        <StackedChannelCard
          title="Skool"
          description="Answer your Skool direct messages and the comments on your community posts from your inbox."
          action={soonBtn('Connect', <SkoolAppIcon className="w-4 h-4 rounded-[4px]" />, 'Skool')}
          betaNotice
          rowIcon={<SkoolAppIcon className="w-8 h-8" />}
          rowLabel="Skool"
          betaTag
          status="off"
          statusDetail="Not connected yet."
          footerNote="50 credits every 30 days while connected. AI replies use credits as usual."
        />

        <StackedChannelCard
          title="LINE"
          description="Connect a LINE Official Account with your own channel credentials."
          action={soonBtn('Connect', <LineAppIcon className="w-4 h-4 rounded-[4px]" />, 'LINE')}
          rowIcon={<LineAppIcon className="w-8 h-8" />}
          rowLabel="LINE"
          status="off"
          statusDetail="Not connected yet."
        />

        <StackedChannelCard
          title="Viber"
          description="Connect your own Viber bot to reply to Viber messages automatically."
          action={soonBtn('Connect', <ViberAppIcon className="w-4 h-4 rounded-[4px]" />, 'Viber')}
          rowIcon={<ViberAppIcon className="w-8 h-8" />}
          rowLabel="Viber"
          status="off"
          statusDetail="Not connected yet."
        />

        <StackedChannelCard
          title="Email"
          description="Connect an email mailbox (Gmail, Outlook, IMAP) or use a managed system inbox."
          action={manage}
          betaNotice
          rowIcon={<MailAppIcon className="w-8 h-8" />}
          rowLabel="Email"
          status={emailStatus}
          statusDetail={
            emailStatus === 'loading'
              ? 'Checking…'
              : email?.connected
                ? `Connected · ${email.address}`
                : 'Not connected yet.'
          }
        />

        <StackedChannelCard
          title="Android SMS Gateway"
          description="Send and receive SMS through an Android phone running the SMS gateway app."
          action={soonBtn('Connect', <AndroidSmsAppIcon className="w-4 h-4 rounded-[4px]" />, 'Android SMS Gateway')}
          betaNotice
          rowIcon={<AndroidSmsAppIcon className="w-8 h-8" />}
          rowLabel="Android SMS"
          status="off"
          statusDetail="Not connected yet."
        />

        <StackedChannelCard
          title="SMS via Twilio"
          description="Connect your own Twilio account to send and receive SMS from your own number."
          action={soonBtn('Connect', <TwilioAppIcon className="w-4 h-4 rounded-[4px]" />, 'SMS via Twilio')}
          rowIcon={<TwilioAppIcon className="w-8 h-8" />}
          rowLabel="SMS"
          status="off"
          statusDetail="Not connected yet."
        />

        <StackedChannelCard
          title="iMessage"
          description="Link a Mac signed into Messages to send and receive iMessages from your inbox. Each Mac and Apple ID is its own line."
          action={soonBtn('Connect', <MessageCircle className="w-3.5 h-3.5 text-blue-400" />, 'iMessage')}
          statusDetail="No Mac connected yet. Connect one to start sending and receiving iMessages."
        />

        <StackedChannelCard
          title="Website chat widget"
          description="Embed an AI chat bubble on your website."
          action={manage}
          rowIcon={<WebWidgetAppIcon className="w-8 h-8" />}
          rowLabel="Web widget"
          status={websiteStatus}
          statusDetail={
            websiteStatus === 'loading'
              ? 'Checking…'
              : origins.length
                ? `Live on ${origins.length === 1 ? origins[0].replace(/^https?:\/\//, '') : `${origins.length} websites`}`
                : 'Not connected yet.'
          }
        />

        <StackedChannelCard
          title="Twilio Account"
          description="The Twilio account your WhatsApp senders run under, managed by us or your own. SMS connects separately, with your own Twilio number."
          action={soonBtn('Manage', <KeyRound className="w-3.5 h-3.5 text-amber-300" />, 'Twilio Account')}
        />
      </div>
    </div>
  );
}
