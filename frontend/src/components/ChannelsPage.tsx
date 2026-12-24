import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight, Globe } from 'lucide-react';
import {
  InstagramAppIcon,
  InstagramGlyph,
  MetaAppIcon,
  WebWidgetAppIcon,
} from './brandIcons';
// Coming soon section switched off for now:
// import { KeyRound, Link2, MessageCircle } from 'lucide-react';
// import { AndroidSmsAppIcon, LineAppIcon, SkoolAppIcon, TwilioAppIcon, ViberAppIcon, WhatsAppAppIcon } from './brandIcons';
import { ConfirmDialog } from './ConfirmDialog';
import { WhatsAppWebCard } from './WhatsAppWebCard';
// Telegram switched off for now: import { TelegramCard } from './TelegramCard';
import { EmailSettingsCard } from './EmailSettingsCard';
import { api, jsonBody, type ProjectDetail } from '../api';
import { InfoTip } from './SettingsUi';
import { SettingsTabs, type SettingsSection } from './ProjectSettings';
import {
  CHANNEL_COLORS,
  CHANNEL_NAMES,
  ChannelActivity,
  LiveGraph,
  Segmented,
  StatusPill,
  TileHeader,
  pillBtn,
  pillBtnBlue,
  tile,
  tileRow,
  sinceLabel,
  useChannelStats,
  type ChannelKey,
  type StatRange,
} from './channelUi';

const RANGES: { value: StatRange; label: string }[] = [
  { value: '24h', label: '24H' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
];

/* Coming soon section switched off for now:
const COMING_SOON: { name: string; detail: string; icon: ReactNode }[] = [
  { name: 'WhatsApp Business API', detail: 'Official WhatsApp numbers through Meta Cloud API.', icon: <WhatsAppAppIcon /> },
  { name: 'Instagram (Personal)', detail: 'Sign in with Instagram directly, for personal accounts.', icon: <InstagramAppIcon /> },
  { name: 'SMS via Twilio', detail: 'Send and receive SMS from your own Twilio number.', icon: <TwilioAppIcon /> },
  { name: 'Android SMS Gateway', detail: 'SMS through an Android phone running the gateway app.', icon: <AndroidSmsAppIcon /> },
  {
    name: 'iMessage',
    detail: 'Link a Mac signed into Messages.',
    icon: (
      <span className="w-8 h-8 rounded-[9px] flex items-center justify-center bg-gradient-to-b from-[#5ac8fa] to-[#0a84ff]">
        <MessageCircle className="w-[18px] h-[18px] text-white" fill="white" />
      </span>
    ),
  },
  { name: 'LINE', detail: 'A LINE Official Account with your own credentials.', icon: <LineAppIcon /> },
  { name: 'Viber', detail: 'Your own Viber bot, answered automatically.', icon: <ViberAppIcon /> },
  { name: 'Skool', detail: 'Skool DMs and community post comments.', icon: <SkoolAppIcon /> },
  {
    name: 'Connect link',
    detail: 'One link someone opens to connect their accounts, with no login.',
    icon: (
      <span className="w-8 h-8 rounded-[9px] flex items-center justify-center bg-gradient-to-b from-[#8e8e93] to-[#636366]">
        <Link2 className="w-4 h-4 text-white" />
      </span>
    ),
  },
  {
    name: 'Twilio Account',
    detail: 'The Twilio account your WhatsApp senders run under.',
    icon: (
      <span className="w-8 h-8 rounded-[9px] flex items-center justify-center bg-gradient-to-b from-[#ffd60a] to-[#ff9f0a]">
        <KeyRound className="w-4 h-4 text-white" />
      </span>
    ),
  },
];
*/

/** Coming back from Meta's login (Instagram) or Microsoft's sign-in (Email → Outlook). */
function readNotice(): { ok: boolean; text: string } | null {
  const params = new URLSearchParams(window.location.search);
  if (params.get('connected')) return { ok: true, text: 'Instagram connected.' };
  const mailbox = params.get('email_connected');
  if (mailbox) {
    return {
      ok: true,
      text: `Signed in with Microsoft: ${mailbox} is connected. New emails in its folder will appear in the Inbox within a minute.`,
    };
  }
  const err = params.get('meta_error') || params.get('email_error');
  return err ? { ok: false, text: err } : null;
}

const igInput =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';

/** Settings → Channels: every place customers can reach this project, with live activity. */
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
  const [emailConnected, setEmailConnected] = useState<boolean | null>(null);
  const [notice, setNotice] = useState(readNotice);
  // Instagram details typed by hand (when Meta's login can't be used).
  const [igHandle, setIgHandle] = useState('');
  const [igUserId, setIgUserId] = useState('');
  const [igToken, setIgToken] = useState('');
  const [igSaving, setIgSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [waLinked, setWaLinked] = useState(false);
  const [range, setRange] = useState<StatRange>('24h');
  const [focus, setFocus] = useState<ChannelKey | 'all'>('all');
  const { stats: allStats, pulse } = useChannelStats(projectId, range);
  // Telegram switched off for now: leave its numbers out of the graph and legend.
  const stats = useMemo(() => {
    if (!allStats) return allStats;
    const channels = { ...allStats.channels };
    delete (channels as Partial<typeof channels>).telegram;
    return { ...allStats, channels };
  }, [allStats]);

  // The ?connected / ?meta_error notice is shown once: drop it from the address.
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  useEffect(() => {
    setProject(null);
    setError(null);
    api(`/api/projects/${projectId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('load'))))
      .then((d: ProjectDetail) => {
        setProject(d);
        setIgHandle(d.ig_handle ?? '');
        setIgUserId(d.ig_user_id ?? '');
        setIgToken('');
      })
      .catch(() => setError('Could not load channels. Refresh the page to try again.'));
  }, [projectId]);

  const saveIgByHand = async () => {
    if (igSaving) return;
    setIgSaving(true);
    setError(null);
    try {
      const r = await api(`/api/projects/${projectId}`, {
        method: 'PATCH',
        ...jsonBody({ ig_handle: igHandle.trim().replace(/^@/, ''), ig_user_id: igUserId.trim(), ...(igToken ? { ig_token: igToken.trim() } : {}) }),
      });
      if (!r.ok) {
        setError((await r.json().catch(() => null))?.detail ?? 'Could not save the Instagram details.');
        return;
      }
      setProject((await r.json()) as ProjectDetail);
      setIgToken('');
      setNotice({ ok: true, text: 'Instagram details saved.' });
    } finally {
      setIgSaving(false);
    }
  };

  const [askDisconnect, setAskDisconnect] = useState(false);
  const disconnectIg = async () => {
    setAskDisconnect(false);
    if (!project || disconnecting) return;
    setDisconnecting(true);
    try {
      const r = await api(`/api/projects/${projectId}/disconnect-instagram`, { method: 'POST' });
      if (r.ok) setProject((await r.json()) as ProjectDetail);
      else setError('Could not disconnect Instagram. Please try again.');
    } finally {
      setDisconnecting(false);
    }
  };

  const origins = project?.widget_origins ?? [];
  const live: Record<ChannelKey, boolean> = {
    instagram: !!project?.ig_connected,
    whatsapp: waLinked,
    web: origins.length > 0,
    email: !!emailConnected,
    telegram: false, // Telegram switched off for now
  };
  const connectedCount = Object.values(live).filter(Boolean).length;

  // The big graph: every channel added up, or just the one picked in the legend.
  const hero = useMemo(() => {
    if (!stats) return null;
    const keys = (focus === 'all' ? (Object.keys(stats.channels) as ChannelKey[]) : [focus]).filter(
      (k) => stats.channels[k],
    );
    const n = stats.starts.length;
    const received = Array.from({ length: n }, (_, i) => keys.reduce((a, k) => a + stats.channels[k].received[i], 0));
    const replied = Array.from({ length: n }, (_, i) => keys.reduce((a, k) => a + stats.channels[k].replied[i], 0));
    const totalReceived = received.reduce((a, b) => a + b, 0);
    const totalReplied = replied.reduce((a, b) => a + b, 0);
    const chats = keys.reduce((a, k) => a + stats.channels[k].chats, 0);
    const answered = keys.reduce((a, k) => a + stats.channels[k].chats_answered, 0);
    return {
      received,
      replied,
      values: received.map((v, i) => v + replied[i]),
      totalReceived,
      totalReplied,
      chats,
      answered,
      total: totalReceived + totalReplied,
    };
  }, [stats, focus]);

  const heroColor = focus === 'all' ? '#0a84ff' : CHANNEL_COLORS[focus];

  const manage = (
    <button type="button" onClick={() => onSectionChange('general')} className={pillBtn}>
      Manage <ChevronRight className="w-3.5 h-3.5 -mr-1" />
    </button>
  );

  return (
    <div className="w-full space-y-6 max-md:space-y-5">
      <ConfirmDialog
        open={askDisconnect}
        title="Disconnect Instagram?"
        message="Instagram messages stop arriving in this project. You can connect it again any time."
        confirmLabel="Disconnect"
        onConfirm={() => void disconnectIg()}
        onCancel={() => setAskDisconnect(false)}
      />
      <SettingsTabs section="channels" onChange={onSectionChange} showBanners={showBanners} />

      <header className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <h2 className="page-title flex items-center gap-1.5 text-white">
            Channels
            <InfoTip text="The places your customers can message you. Every connected channel's chats land in the same Live Inbox, and the chatbot answers on each of them from your Knowledge." />
          </h2>
          <p className="text-[13px] text-zinc-400 mt-1">
            {project && emailConnected !== null
              ? `${connectedCount} of 4 channels connected`
              : '\u00a0' /* keeps the line's height while loading */}
          </p>
        </div>
      </header>

      {notice && (
        <div
          className={`text-[13px] px-4 py-3 rounded-2xl border flex justify-between gap-3 ${
            notice.ok ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20' : 'text-rose-300 bg-rose-500/10 border-rose-500/20'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {error && (
        <p className="text-sm text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-2xl px-4 py-3">{error}</p>
      )}

      {/* Live activity across every channel */}
      <section className={`${tile} space-y-4`} data-testid="channels-activity">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="flex items-center gap-2 text-[12px] font-semibold text-zinc-400">
              <span className="relative flex w-2 h-2">
                <span className="absolute inset-0 rounded-full bg-emerald-400 animate-ping opacity-60" />
                <span className="relative w-2 h-2 rounded-full bg-emerald-400" />
              </span>
              Live activity
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span
                key={hero?.total}
                className="text-[34px] font-bold tracking-[-0.035em] text-white tabular-nums leading-none apple-number-in"
                data-testid="channels-activity-total"
              >
                {hero ? hero.total : '–'}
              </span>
              <span className="text-[13px] text-zinc-400">messages {stats ? sinceLabel(stats) : ''}</span>
            </div>
            {hero && (
              <div className="mt-1.5 text-[12px] text-zinc-500">
                <span className="text-zinc-300 font-medium tabular-nums">{hero.totalReceived}</span> received ·{' '}
                <span className="text-zinc-300 font-medium tabular-nums">{hero.totalReplied}</span> replied
                {hero.chats > 0 && (
                  <>
                    {' '}
                    ·{' '}
                    <span className="text-zinc-300 font-medium tabular-nums" data-testid="chats-answered">
                      {hero.answered} of {hero.chats}
                    </span>{' '}
                    {hero.chats === 1 ? 'chat' : 'chats'} answered
                  </>
                )}
              </div>
            )}
          </div>
          <div className="max-md:w-full">
            <Segmented label="Time range" value={range} options={RANGES} onChange={setRange} />
          </div>
        </div>

        {hero && stats ? (
          <LiveGraph
            values={hero.values}
            starts={stats.starts}
            range={range}
            color={heroColor}
            height={150}
            pulse={pulse}
            testId="channels-activity-graph"
            detail={(i) => `${hero.received[i]} received · ${hero.replied[i]} replied`}
          />
        ) : (
          <div className="h-[172px] rounded-2xl bg-white/[0.03] animate-pulse" />
        )}

        <div className="flex flex-wrap gap-2 max-md:gap-1.5">
          <LegendChip
            active={focus === 'all'}
            color="#0a84ff"
            label={<span>All<span className="max-md:hidden"> channels</span></span>}
            count={stats ? Object.values(stats.channels).reduce((a, c) => a + c.total_received + c.total_replied, 0) : null}
            onClick={() => setFocus('all')}
          />
          {(Object.keys(CHANNEL_NAMES) as ChannelKey[]).filter((k) => k !== 'telegram').map((k) => (
            <LegendChip
              key={k}
              active={focus === k}
              color={CHANNEL_COLORS[k]}
              label={CHANNEL_NAMES[k]}
              dim={!live[k]}
              count={stats ? stats.channels[k].total_received + stats.channels[k].total_replied : null}
              onClick={() => setFocus(focus === k ? 'all' : k)}
            />
          ))}
        </div>
      </section>

      {/* Working channels */}
      <section className="space-y-3">
        <SectionLabel>Your channels</SectionLabel>
        <div className="grid gap-4 max-md:gap-3 grid-cols-1 xl:grid-cols-2 items-start">
          {/* Instagram & Messenger */}
          <div className={`${tile} space-y-4`} data-testid="instagram-card">
            <TileHeader
              icon={<InstagramAppIcon />}
              title="Instagram & Messenger"
              subtitle={
                project?.ig_connected
                  ? `${project.ig_handle ? `@${project.ig_handle} · ` : ''}DMs, comment replies and Story replies`
                  : 'The official Meta connection, for business or creator accounts linked to a Facebook Page.'
              }
              right={
                <StatusPill tone={!project ? 'loading' : project.ig_connected ? 'on' : 'off'}>
                  {!project ? 'Checking' : project.ig_connected ? 'Connected' : 'Not connected'}
                </StatusPill>
              }
            />

            {project?.ig_connected ? (
              <>
                <ChannelActivity channel="instagram" stats={stats} pulse={pulse} />
                <div className={`${tileRow} pt-4 border-t border-white/[0.06]`}>
                  <p className="text-[12px] text-zinc-500 min-w-0">
                    New chats answered by <span className="text-zinc-200 font-medium">{project.name}</span>.{' '}
                    <button type="button" onClick={() => onSectionChange('general')} className="apple-blue-text hover:underline">
                      Change
                    </button>
                  </p>
                  <div className="flex items-center justify-end gap-2 shrink-0">
                    <a href={`/auth/meta/start?project_id=${projectId}`} className={pillBtn}>
                      Reconnect
                    </a>
                    <button
                      type="button"
                      disabled={disconnecting}
                      onClick={() => setAskDisconnect(true)}
                      className="apple-press text-[13px] font-medium text-rose-400 hover:text-rose-300 disabled:opacity-50 px-2 py-1"
                    >
                      {disconnecting ? 'Disconnecting…' : 'Disconnect'}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              project && (
                <div className="space-y-3 pt-4 border-t border-white/[0.06]">
                  <div className={tileRow}>
                    <div className="flex items-center gap-2 min-w-0">
                      <MetaAppIcon className="w-7 h-7" />
                      <p className="text-[12px] text-zinc-500">Log in with your Facebook account and pick your Page.</p>
                    </div>
                    {/* Starts Meta's login for this project (Facebook Login with a Page). */}
                    <a href={`/auth/meta/start?project_id=${projectId}`} className={pillBtnBlue}>
                      Log in with Meta
                    </a>
                  </div>
                  <div className={`${tileRow} rounded-2xl bg-white/[0.03] border border-white/[0.05] px-3.5 py-3`}>
                    <p className="text-[12px] text-zinc-400 leading-relaxed min-w-0">
                      <span className="text-zinc-200 font-medium">No Facebook Page?</span> Connect your Instagram account
                      directly. If yours is linked to a Page, use Log in with Meta above instead, or messages arrive
                      late or not at all.
                    </p>
                    <div className="flex items-center gap-1 shrink-0 max-md:[&>:not(a)]:hidden">
                      <a
                        href={`/auth/meta/start?project_id=${projectId}&via=instagram`}
                        className={`${pillBtn} max-md:flex-1 max-md:min-h-[42px]`}
                        data-testid="connect-with-instagram"
                      >
                        <InstagramGlyph className="w-3.5 h-3.5" />
                        Connect with Instagram
                      </a>
                      <InfoTip text="For an Instagram professional account that is not linked to a Facebook Page. If your Instagram account is linked to a Page, use Log in with Meta above instead and pick that Page, otherwise its messages arrive late or not at all." />
                    </div>
                  </div>
                  <details className="group text-[12px] text-zinc-500" data-testid="instagram-by-hand">
                    <summary className="cursor-pointer select-none list-none inline-flex items-center gap-1 hover:text-zinc-300">
                      <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" />
                      Enter the account details by hand instead
                    </summary>
                    <div className="space-y-2.5 pt-3">
                      <input value={igHandle} onChange={(e) => setIgHandle(e.target.value)} placeholder="Instagram @username" className={igInput} />
                      <input value={igUserId} onChange={(e) => setIgUserId(e.target.value)} placeholder="Instagram Business Account ID" className={igInput} />
                      <input type="password" value={igToken} onChange={(e) => setIgToken(e.target.value)} placeholder="Long-Lived Access Token" autoComplete="off" className={igInput} />
                      <button
                        type="button"
                        disabled={igSaving || !igUserId.trim() || !igToken.trim()}
                        onClick={() => void saveIgByHand()}
                        className={`${pillBtn} disabled:opacity-40 disabled:cursor-not-allowed`}
                      >
                        {igSaving ? 'Saving…' : 'Save details'}
                      </button>
                    </div>
                  </details>
                </div>
              )
            )}
          </div>

          <WhatsAppWebCard
            onLinkedChange={setWaLinked}
            activity={<ChannelActivity channel="whatsapp" stats={stats} pulse={pulse} />}
          />

          {/* Telegram switched off for now.
          <TelegramCard
            onLinkedChange={setTgLinked}
            activity={<ChannelActivity channel="telegram" stats={stats} pulse={pulse} />}
          />
          */}

          {/* Website chat widget */}
          <div className={`${tile} space-y-4`} data-testid="website-card">
            <TileHeader
              icon={<WebWidgetAppIcon />}
              title="Website chat"
              subtitle={
                origins.length
                  ? `Live on ${origins.length === 1 ? origins[0].replace(/^https?:\/\//, '') : `${origins.length} websites`}`
                  : 'An AI chat bubble on your website, answered from your Knowledge.'
              }
              right={
                <StatusPill tone={!project ? 'loading' : origins.length ? 'on' : 'off'}>
                  {!project ? 'Checking' : origins.length ? 'Connected' : 'Not connected'}
                </StatusPill>
              }
            />
            {origins.length > 0 && <ChannelActivity channel="web" stats={stats} pulse={pulse} />}
            <div className="flex items-center justify-between gap-3 pt-4 border-t border-white/[0.06]">
              <p className="flex items-center gap-1.5 text-[12px] text-zinc-500 min-w-0 md:truncate">
                <Globe className="w-3.5 h-3.5 shrink-0" />
                {origins.length ? 'Domains, look and code' : 'Add your website and paste one line of code'}
              </p>
              <span className="shrink-0">{manage}</span>
            </div>
          </div>

          <EmailSettingsCard
            projectId={projectId}
            onConnectedChange={setEmailConnected}
            activity={<ChannelActivity channel="email" stats={stats} pulse={pulse} />}
          />
        </div>
      </section>

      {/* Not built yet (switched off for now)
      <section className="space-y-3">
        <SectionLabel>Coming soon</SectionLabel>
        <div className="rounded-[22px] border border-white/[0.06] bg-[#141416] overflow-hidden" data-testid="coming-soon-list">
          {COMING_SOON.map((c, i) => (
            <div key={c.name} className="relative flex items-center gap-3.5 px-4 py-3">
              {i > 0 && <span className="absolute top-0 right-0 left-[62px] h-px bg-white/[0.06]" />}
              <span className="shrink-0 [&>svg]:w-8 [&>svg]:h-8">{c.icon}</span>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium text-zinc-100">{c.name}</div>
                <div className="text-[12px] text-zinc-500 truncate">{c.detail}</div>
              </div>
              <span className="shrink-0 h-6 px-2.5 inline-flex items-center rounded-full bg-white/[0.06] text-[11px] font-semibold text-zinc-400">
                Soon
              </span>
            </div>
          ))}
        </div>
      </section>
      */}
    </div>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="px-1 text-[13px] font-semibold text-zinc-400">{children}</h3>;
}

function LegendChip({
  active,
  color,
  label,
  count,
  dim,
  onClick,
}: {
  active: boolean;
  color: string;
  label: ReactNode;
  count: number | null;
  dim?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`apple-press inline-flex items-center gap-2 max-md:gap-[5px] h-8 pl-2.5 pr-3 max-md:px-[9px] rounded-full text-[12px] font-medium border transition-colors ${
        active
          ? 'bg-white/[0.1] border-white/[0.14] text-white'
          : 'bg-transparent border-white/[0.07] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
      } ${dim && !active ? 'opacity-60' : ''}`}
    >
      <span className="w-2 h-2 rounded-full" style={{ background: color }} />
      {label}
      {count !== null && <span className="tabular-nums text-zinc-500">{count}</span>}
    </button>
  );
}
