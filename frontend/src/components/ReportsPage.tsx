import { useCallback, useEffect, useRef, useState } from 'react';
import { useKeptState } from '../reloadMemory';
import { BarChart3, Bot, ChevronRight, Clock, Download, ListChecks, Loader2, MessageSquare, MessagesSquare, Star, Users, UsersRound } from 'lucide-react';
import { Bone } from './Skeleton';
import { api, downloadFile, TZ_OFFSET_MIN } from '../api';
import { useLiveReload } from '../live';
import { Meter, Rolling, useBars } from '../reportMotion';
import { BotHealthCard } from './BotHealthCard';
import { ChannelLogo, channelId, channelName } from './ChannelDot';
import { ChartPicker } from './ChartPicker';
import { DarkSelect } from './DarkSelect';
import { SlidingPill } from './SlidingPill';
import { usePhone } from './SwipeChatRow';
import OverlayScrollbar from './OverlayScrollbar';
import { smallPhoto } from '../smallPhoto';

interface ReportData {
  days: number;
  summary: {
    conversations: number;
    inbound_messages: number;
    bot_replies: number;
    human_replies: number;
    open_conversations: number;
    closed_conversations: number;
    median_first_reply_ms: number | null;
    median_human_reply_ms: number | null;
    median_close_ms: number | null;
    /** Closed chats only the bot answered, of the closed chats that got a reply. */
    bot_solved: number;
    closed_answered: number;
    bot_solved_pct: number | null;
  };
  /** How many chats came from each channel. */
  channels: Record<string, number>;
  daily_volume: {
    date: string;
    label: string;
    inbound: number;
    bot: number;
    human: number;
    conversations: number;
  }[];
  hourly_volume: { hour: number; label: string; count: number }[];
  team: {
    username: string;
    name: string;
    avatar_url: string | null;
    replies: number;
    conversations: number;
    closed: number;
    median_reply_ms: number | null;
  }[];
  /** One row per team, plus "No team" (team_id null). A chat counts for its current team. */
  teams?: {
    team_id: number | null;
    name: string;
    conversations: number;
    open: number;
    closed: number;
    human_replies: number;
    median_human_reply_ms: number | null;
    median_close_ms: number | null;
    csat_average: number | null;
    csat_count: number;
  }[];
  csat: {
    average: number | null;
    count: number;
    distribution: Record<string, number>;
    recent: {
      source: 'chat' | 'ticket';
      label: string;
      rating: number;
      comment: string | null;
      at_ms: number;
    }[];
  };
  /** Dropdown and yes/no custom fields: how often each answer was picked. */
  fields?: {
    id: string;
    label: string;
    applies_to: 'chat' | 'ticket';
    total: number;
    filled: number;
    values: { value: string; count: number }[];
  }[];
}

const RANGES = [7, 30, 90] as const;
const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5 max-md:p-4';

function formatDuration(ms: number | null): string {
  if (ms === null || ms < 0) return '—';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = (min / 60).toFixed(1).replace(/\.0$/, '');
  return `${hr}h`;
}

/** Counting up to a duration stays in the unit it ends in: 1h, 2h, 3h, not 40s, 12m, 3h. */
function durationOnTheWay(ms: number, to: number): string {
  if (ms === to) return formatDuration(to);
  if (to < 59_500) return `${Math.round(ms / 1000)}s`;
  if (Math.round(to / 60_000) < 60) return `${Math.round(ms / 60_000)}m`;
  return `${(ms / 3_600_000).toFixed(1).replace(/\.0$/, '')}h`;
}

export function ReportsPage({ projectId }: { projectId: number }) {
  const [days, setDays] = useKeptState<number>('reports.days', 7);
  const [exporting, setExporting] = useState(false);
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // '' = every chat; a team id, or 'none' for chats without a team.
  const [team, setTeam] = useKeptState('reports.team', '');
  const [teamNames, setTeamNames] = useState<{ id: number; name: string }[]>([]);
  const reqIdRef = useRef(0);
  const phone = usePhone();
  const { box: volumeBox, note: noteVolume } = useBars(data);
  const { box: hoursBox, note: noteHours } = useBars(data);

  const exportChats = async () => {
    setExporting(true);
    const teamQuery = team ? `&team=${encodeURIComponent(team)}` : '';
    const err = await downloadFile(
      `/api/exports/chats.csv?days=${days}&tz_offset_min=${TZ_OFFSET_MIN}${teamQuery}`,
    );
    setExporting(false);
    if (err) window.alert(err);
  };

  useEffect(() => {
    setTeam('');
    setData(null);
    setTeamNames([]);
    setError(null);
  }, [projectId]);

  const load = useCallback(async (quiet = false) => {
    const reqId = ++reqIdRef.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const tzOffsetMin = -new Date().getTimezoneOffset();
      const teamQuery = team ? `&team=${encodeURIComponent(team)}` : '';
      const res = await api(`/api/reports?days=${days}&tz_offset_min=${tzOffsetMin}${teamQuery}`);
      if (reqId !== reqIdRef.current) return;
      if (!res.ok) {
        if (quiet) return;
        const body = await res.json().catch(() => null);
        setError(typeof body?.detail === 'string' ? body.detail : 'Could not load reports.');
        return;
      }
      const d: ReportData = await res.json();
      if (reqId !== reqIdRef.current) return;
      noteVolume();
      noteHours();
      setData(d);
      setTeamNames(
        (d.teams ?? [])
          .filter((t): t is NonNullable<ReportData['teams']>[number] & { team_id: number } => t.team_id !== null)
          .map((t) => ({ id: t.team_id, name: t.name })),
      );
    } catch {
      if (!quiet && reqId === reqIdRef.current) {
        setError('Could not load reports. Check your connection and try again.');
      }
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, [days, projectId, team, noteVolume, noteHours]);

  useEffect(() => {
    void load();
  }, [load]);
  // Not while the first load is still running: that one shows its own state.
  useLiveReload(() => load(true), { gap: 10_000, on: !loading });

  const s = data?.summary;
  const maxDaily = Math.max(
    1,
    ...(data?.daily_volume.map((d) => d.inbound + d.bot + d.human) ?? [1]),
  );
  const channels = Object.entries(
    Object.entries(data?.channels ?? {}).reduce<Record<string, number>>((all, [c, n]) => {
      const id = channelId(c);
      all[id] = (all[id] ?? 0) + n;
      return all;
    }, {}),
  ).sort((a, b) => b[1] - a[1]);
  const maxHourly = Math.max(1, ...(data?.hourly_volume.map((h) => h.count) ?? [1]));

  const exportButton = (
        <button
          type="button"
          onClick={() => void exportChats()}
          disabled={exporting}
          title="Download every chat from this period as a CSV file for Excel"
          className="apple-press inline-flex items-center justify-center gap-1.5 h-8 max-md:w-[34px] max-md:h-[34px] md:px-3.5 rounded-full text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 hover:text-white disabled:opacity-50 shrink-0"
        >
          {exporting ? <Loader2 className="w-3.5 h-3.5 max-md:w-4 max-md:h-4 animate-spin" /> : <Download className="w-3.5 h-3.5 max-md:w-4 max-md:h-4" />}
          <span className="max-md:sr-only">Export chats</span>
        </button>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="max-md:w-full flex items-center justify-between gap-3">
        <div>
          <h1 className="page-title text-white">Reports</h1>
        </div>
        {phone && exportButton}
        </div>
        <div className="flex flex-wrap items-center gap-2 max-md:w-full max-md:justify-between">
        {teamNames.length > 0 && (
          <DarkSelect
            className="filter-round"
            value={team || '__all__'}
            ariaLabel="Show the report for one team"
            icon={<UsersRound className="w-3.5 h-3.5" />}
            align="right"
            options={[
              { value: '__all__', label: 'All teams' },
              ...teamNames.map((t) => ({ value: String(t.id), label: t.name })),
              { value: 'none', label: 'No team' },
            ]}
            onChange={(v) => setTeam(v === '__all__' ? '' : v)}
          />
        )}
        {!phone && exportButton}
        <div className="relative inline-flex rounded-full bg-white/[0.05] border border-white/[0.08] p-0.5">
          <SlidingPill activeKey={days} className="bg-white/[0.14] shadow-sm" />
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setDays(r)}
              data-active={days === r}
              className={`relative z-10 px-2.5 md:px-3 py-1 rounded-full text-xs font-medium transition-colors duration-200 ${
                days === r ? 'text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              {r} days
            </button>
          ))}
        </div>
        </div>
      </div>

      {/* Top KPI Cards */}
      {error && (
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 px-4 py-3 text-xs text-rose-200">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="px-3 py-1 rounded-full bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 font-medium shrink-0"
          >
            Retry
          </button>
        </div>
      )}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5 md:gap-3.5 max-md:*:p-4">
        <div className={card}>
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Conversations</span>
            <MessageSquare className="w-4 h-4 text-sky-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white tabular-nums">
            {s ? <Rolling value={s.conversations} /> : loading ? '—' : 0}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {s ? `${s.open_conversations} open now · ${s.closed_conversations} closed in period` : <span className="bones block"><Bone className="h-2.5 w-28 my-1" /></span>}
          </div>
        </div>

        <div className={card}>
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Solved by bot</span>
            <Bot className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white tabular-nums">
            {s?.bot_solved_pct !== null && s?.bot_solved_pct !== undefined
              ? <Rolling value={s.bot_solved_pct} format={(v) => `${v === s.bot_solved_pct ? v : Math.round(v)}%`} />
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {s ? (s.closed_answered ? `${s.bot_solved} of ${s.closed_answered} closed ${s.closed_answered === 1 ? 'chat' : 'chats'}, without your team` : 'No closed chats yet') : <span className="bones block"><Bone className="h-2.5 w-28 my-1" /></span>}
          </div>
        </div>

        <div className={card}>
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Usual team reply</span>
            <Clock className="w-4 h-4 text-violet-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white tabular-nums">
            {s?.median_human_reply_ms != null && s.median_human_reply_ms >= 0
              ? <Rolling value={s.median_human_reply_ms} format={durationOnTheWay} />
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {s ? `Time to close: ${formatDuration(s.median_close_ms)}` : <span className="bones block"><Bone className="h-2.5 w-28 my-1" /></span>}
          </div>
        </div>

        <div className={card}>
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Customer rating</span>
            <Star className="w-4 h-4 text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white tabular-nums">
            {data?.csat.average !== null && data?.csat.average !== undefined
              ? <Rolling value={data.csat.average} format={(v, to) => `${v === to ? v : v.toFixed(1)} / 5`} />
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {data ? `${data.csat.count} rating${data.csat.count === 1 ? '' : 's'}` : <span className="bones block"><Bone className="h-2.5 w-28 my-1" /></span>}
          </div>
        </div>
      </div>

      {/* Volume & Peak Hours */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className={card}>
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <BarChart3 className="w-4 h-4 text-sky-400" />
              <span>Message volume</span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-zinc-400">
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-sky-400" /> Visitor
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-emerald-400" /> Bot
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-violet-400" /> Team
              </span>
            </div>
          </div>
          <div ref={volumeBox} className={`relative h-36 flex items-end ${(data?.daily_volume.length ?? 0) > 35 ? 'gap-0.5' : 'gap-1'}`}>
            {(data?.daily_volume ?? []).map((d) => {
              const total = d.inbound + d.bot + d.human;
              const hPct = total > 0 ? Math.max(6, Math.round((total / maxDaily) * 100)) : 2;
              const inPct = total > 0 ? (d.inbound / total) * 100 : 0;
              const botPct = total > 0 ? (d.bot / total) * 100 : 0;
              const humPct = total > 0 ? (d.human / total) * 100 : 0;
              return (
                <div
                  key={d.date}
                  className="flex-1 min-w-0 h-full flex flex-col justify-end group"
                >
                  <div
                    data-bar={d.date}
                    style={{ height: `${hPct}%` }}
                    className={`w-full rounded-t overflow-hidden flex flex-col justify-end ${
                      total === 0 ? 'bg-white/[0.05]' : ''
                    }`}
                  >
                    {total > 0 && (
                      <>
                        <div data-part="team" style={{ height: `${humPct}%` }} className="bg-violet-400/90" />
                        <div data-part="bot" style={{ height: `${botPct}%` }} className="bg-emerald-400/90" />
                        <div data-part="visitor" style={{ height: `${inPct}%` }} className="bg-sky-400/90" />
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <ChartPicker
            box={volumeBox}
            name="Message volume"
            texts={(data?.daily_volume ?? []).map(
              (d) => `${d.label} · ${d.inbound} visitor · ${d.bot} bot · ${d.human} team`,
            )}
          >
            <span>{data?.daily_volume[0]?.label ?? ''}</span>
            <span>{data?.daily_volume[data.daily_volume.length - 1]?.label ?? ''}</span>
          </ChartPicker>
        </div>

        <div className={card}>
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Clock className="w-4 h-4 text-amber-400" />
              <span>Busiest hours (visitor messages)</span>
            </div>
          </div>
          <div ref={hoursBox} className="relative h-36 flex items-end gap-1">
            {(data?.hourly_volume ?? []).map((h) => {
              const pct = h.count > 0 ? Math.max(8, Math.round((h.count / maxHourly) * 100)) : 3;
              return (
                <div
                  key={h.hour}
                  className="flex-1 min-w-0 h-full flex flex-col justify-end"
                >
                  <div
                    data-bar={h.hour}
                    style={{ height: `${pct}%` }}
                    className={`w-full rounded-t ${
                      h.count > 0 ? 'bg-amber-400/80' : 'bg-white/[0.05]'
                    }`}
                  />
                </div>
              );
            })}
          </div>
          <ChartPicker
            box={hoursBox}
            name="Busiest hours"
            texts={(data?.hourly_volume ?? []).map(
              (h) => `${h.label}:00 to ${h.label}:59 · ${h.count} ${h.count === 1 ? 'message' : 'messages'}`,
            )}
          >
            <span>00:00</span>
            <span>06:00</span>
            <span>12:00</span>
            <span>18:00</span>
            <span>23:00</span>
          </ChartPicker>
        </div>
      </div>

      {channels.length > 0 && (
        <div className={card}>
          <div className="flex items-center gap-2 text-sm font-semibold text-white mb-3">
            <MessagesSquare className="w-4 h-4 text-sky-400" />
            <span>Where chats came from</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-6 gap-y-3">
            {channels.map(([id, n], i) => (
              <div key={id} className="min-w-0 text-xs">
                <div className="flex items-center gap-2">
                  <ChannelLogo channel={channelId(id)} />
                  <span className="flex-1 min-w-0 truncate text-zinc-300">{channelName(channelId(id))}</span>
                  <span className="tabular-nums font-medium text-white"><Rolling value={n} /></span>
                </div>
                <div className="h-1.5 mt-2 rounded-full bg-white/[0.06] overflow-hidden">
                  <Meter percent={(n / channels[0][1]) * 100} order={i} className="bg-sky-400/80" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* By team: shown when the project has teams and no single team is picked */}
      {!team && data?.teams && data.teams.some((t) => t.team_id !== null) && (
        <div className={card}>
          <div className="flex items-center gap-2 text-sm font-semibold text-white mb-1">
            <UsersRound className="w-4 h-4 text-violet-300" />
            <span>By team</span>
          </div>
          <p className="text-[11px] text-zinc-500 mb-3">
            Each chat counts for the team it’s given to now. Click a team to see the whole report for it.
          </p>
          {/* Phones: one row per team, because eight columns don't fit. */}
          <div className="md:hidden divide-y divide-white/[0.05]">
            {data.teams.map((t) => (
              <button
                key={t.team_id ?? 'none'}
                type="button"
                onClick={() => setTeam(t.team_id === null ? 'none' : String(t.team_id))}
                className="w-full py-3 text-left flex items-center gap-2"
              >
                <span className="flex-1 min-w-0">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className={`truncate text-sm font-medium ${t.team_id === null ? 'text-zinc-400' : 'text-zinc-100'}`}>
                      {t.name}
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-zinc-200">
                      {t.conversations} {t.conversations === 1 ? 'chat' : 'chats'}
                    </span>
                  </span>
                  <span className="mt-1 block text-[11px] tabular-nums text-zinc-400">
                    {t.open} open · {t.closed} closed · {t.human_replies} {t.human_replies === 1 ? 'reply' : 'replies'}
                    {t.csat_average !== null && ` · ${t.csat_average.toFixed(1)} ★ (${t.csat_count})`}
                  </span>
                  {(t.median_human_reply_ms !== null || t.median_close_ms !== null) && (
                    <span className="mt-0.5 block text-[11px] tabular-nums text-zinc-500">
                      First reply {formatDuration(t.median_human_reply_ms)} · Time to close {formatDuration(t.median_close_ms)}
                    </span>
                  )}
                </span>
                <ChevronRight className="w-4 h-4 text-zinc-600 shrink-0" aria-hidden />
              </button>
            ))}
          </div>
          <div className="max-md:hidden overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[11px] text-zinc-500 border-b border-white/[0.06]">
                  <th className="pb-2 font-medium">Team</th>
                  <th className="pb-2 font-medium text-right">Chats</th>
                  <th className="pb-2 font-medium text-right">Open now</th>
                  <th className="pb-2 font-medium text-right">Closed</th>
                  <th className="pb-2 font-medium text-right">Team replies</th>
                  <th className="pb-2 font-medium text-right">First reply</th>
                  <th className="pb-2 font-medium text-right">Time to close</th>
                  <th className="pb-2 font-medium text-right">Rating</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {data.teams.map((t) => (
                  <tr
                    key={t.team_id ?? 'none'}
                    onClick={() => setTeam(t.team_id === null ? 'none' : String(t.team_id))}
                    className="cursor-pointer hover:bg-white/[0.03]"
                    title={`Show the report for ${t.name}`}
                  >
                    <td className={`py-2.5 pr-2 font-medium ${t.team_id === null ? 'text-zinc-400' : 'text-zinc-100'}`}>
                      {t.name}
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-zinc-200">{t.conversations}</td>
                    <td className="py-2.5 text-right tabular-nums text-zinc-300">{t.open}</td>
                    <td className="py-2.5 text-right tabular-nums text-zinc-300">{t.closed}</td>
                    <td className="py-2.5 text-right tabular-nums text-zinc-300">{t.human_replies}</td>
                    <td className="py-2.5 text-right tabular-nums text-zinc-400">
                      {formatDuration(t.median_human_reply_ms)}
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-zinc-400">{formatDuration(t.median_close_ms)}</td>
                    <td className="py-2.5 text-right tabular-nums text-zinc-300">
                      {t.csat_average !== null ? `${t.csat_average.toFixed(1)} ★` : '—'}
                      {t.csat_count > 0 && <span className="text-zinc-500"> ({t.csat_count})</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Team Leaderboard & CSAT */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className={card}>
          <div className="flex items-center gap-2 text-sm font-semibold text-white mb-3">
            <Users className="w-4 h-4 text-emerald-400" />
            <span>Team performance</span>
          </div>
          {!data || data.team.length === 0 ? (
            <p className="text-xs text-zinc-500 py-6 text-center">No teammate activity in this period.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full max-md:table-fixed text-left text-xs">
                <thead>
                  <tr className="text-[11px] text-zinc-500 border-b border-white/[0.06]">
                    <th className="pb-2 font-medium">Teammate</th>
                    <th className="max-md:w-[46px] pb-2 font-medium text-right">Replies</th>
                    <th className="max-md:w-[42px] pb-2 font-medium text-right">Chats</th>
                    <th className="max-md:w-[46px] pb-2 font-medium text-right">Closed</th>
                    <th className="max-md:w-[48px] pb-2 font-medium text-right"><span className="max-md:hidden">Reply speed</span><span className="md:hidden">Speed</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {data.team.map((m) => (
                    <tr key={m.username}>
                      <td className="py-2.5 pr-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {m.avatar_url ? (
                            <img
                              src={smallPhoto(m.avatar_url)}
                              alt=""
                              className="w-6 h-6 rounded-full object-cover shrink-0 border border-white/[0.1]"
                            />
                          ) : (
                            <span className="w-6 h-6 rounded-full bg-zinc-800 border border-white/[0.08] flex items-center justify-center text-[10px] font-semibold text-zinc-300 uppercase shrink-0">
                              {m.name.charAt(0)}
                            </span>
                          )}
                          <span className="text-zinc-100 font-medium md:truncate max-md:leading-tight">{m.name}</span>
                        </div>
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-zinc-200">{m.replies}</td>
                      <td className="py-2.5 text-right tabular-nums text-zinc-300">{m.conversations}</td>
                      <td className="py-2.5 text-right tabular-nums text-zinc-300">{m.closed}</td>
                      <td className="py-2.5 text-right tabular-nums text-zinc-400">
                        {formatDuration(m.median_reply_ms)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className={card}>
          <div className="flex items-center gap-2 text-sm font-semibold text-white mb-3">
            <Star className="w-4 h-4 text-amber-400" />
            <span>Customer satisfaction (CSAT)</span>
          </div>
          <div className="space-y-2 mb-4">
            {[5, 4, 3, 2, 1].map((star) => {
              const cnt = data?.csat.distribution[String(star)] ?? 0;
              const pct =
                data && data.csat.count > 0 ? Math.round((cnt / data.csat.count) * 100) : 0;
              return (
                <div key={star} className="flex items-center gap-2.5 text-xs">
                  <span className="w-8 text-zinc-300 tabular-nums">{star} ★</span>
                  <div className="flex-1 h-2 rounded-full bg-white/[0.06] overflow-hidden">
                    <Meter percent={pct} order={5 - star} className="bg-amber-400/90" />
                  </div>
                  <span className="w-8 text-right text-zinc-400 tabular-nums"><Rolling value={cnt} /></span>
                </div>
              );
            })}
          </div>
          {data && data.csat.recent.length > 0 && (
            <div className="border-t border-white/[0.06] pt-3 space-y-2 max-h-36 overflow-y-auto no-scrollbar relative">
              <OverlayScrollbar />
              {data.csat.recent.map((r, i) => (
                <div key={i} className="flex items-start justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="text-zinc-200 font-medium">{r.label}</span>
                    {r.comment && (
                      <p className="text-[11px] text-zinc-400 truncate">{r.comment}</p>
                    )}
                  </div>
                  <span className="shrink-0 text-amber-300 font-medium tabular-nums">
                    ★ {r.rating}/5
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {data && data.fields && data.fields.length > 0 && (
        <div className={card}>
          <div className="flex items-center gap-2 text-sm font-semibold text-white mb-1">
            <ListChecks className="w-4 h-4 text-sky-300" />
            <span>Custom fields</span>
          </div>
          <p className="text-xs text-zinc-500 mb-4">
            Answers your team picked, for chats active and tickets opened in this period.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
            {data.fields.map((f) => {
              const top = Math.max(1, ...f.values.map((v) => v.count));
              return (
                <div key={f.id} className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2 mb-2">
                    <span className="text-sm text-zinc-200 truncate">{f.label}</span>
                    <span className="shrink-0 text-[11px] text-zinc-500">
                      {f.filled} of {f.total} {f.applies_to === 'chat' ? 'chats' : 'tickets'} filled in
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {f.values.map((v, i) => (
                      <div key={v.value} className="flex items-center gap-2.5 text-xs">
                        <span className="w-28 truncate text-zinc-300" title={v.value}>
                          {v.value}
                        </span>
                        <div className="flex-1 h-2 rounded-full bg-white/[0.06] overflow-hidden">
                          <Meter percent={Math.round((v.count / top) * 100)} order={i} className="bg-sky-400/80" />
                        </div>
                        <span className="w-8 text-right text-zinc-400 tabular-nums"><Rolling value={v.count} /></span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Bot & Knowledge Health (moved from Knowledge page) */}
      <BotHealthCard projectId={projectId} />
    </div>
  );
}
