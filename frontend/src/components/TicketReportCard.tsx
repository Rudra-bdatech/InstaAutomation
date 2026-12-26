import { useEffect, useState } from 'react';
import { Gauge, Inbox, Star, TrendingDown, TrendingUp } from 'lucide-react';
import { ChannelLogo, channelName } from './ChannelDot';
import { BonePage } from './Skeleton';
import { api } from '../api';
import { Meter, Rolling } from '../reportMotion';
import { duration, type TicketReport } from './tickets';
import { SlidingPill } from './SlidingPill';

const CHANNELS = ['web', 'instagram', 'email', 'whatsapp', 'telegram'] as const;

const PERIODS = [7, 30] as const;

const card =
  'min-w-0 bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5';

/** "▲ from 3" against the period before; hidden when there's nothing to compare with. */
function Change({
  now,
  before,
  lowerIsBetter = false,
  format,
}: {
  now: number | null;
  before: number | null;
  lowerIsBetter?: boolean;
  format: (v: number) => string;
}) {
  if (now == null || before == null || before === 0 || now === before) return null;
  const up = now > before;
  const good = lowerIsBetter ? !up : up;
  return (
    <span className={`inline-flex items-center gap-0.5 text-[10.5px] ${good ? 'text-emerald-300/90' : 'text-rose-300/90'}`}>
      {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
      from {format(before)}
    </span>
  );
}

function Row({
  label,
  value,
  hint,
  change,
  tone = 'text-white',
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  change?: React.ReactNode;
  tone?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2 border-t border-white/[0.05] first:border-t-0 first:pt-0" title={hint}>
      <span className="text-xs text-zinc-400">{label}</span>
      <span className="flex items-baseline gap-2 shrink-0">
        {change}
        {value == null ? (
          <span className="text-xs text-zinc-600">No data yet</span>
        ) : (
          <span className={`text-sm font-semibold tabular-nums ${tone}`}>{value}</span>
        )}
      </span>
    </div>
  );
}

function CardTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-300 mb-3">
      {icon}
      {children}
    </div>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const count = (v: number) => String(v);

/** Ticket numbers for the last 7 or 30 days, compared with the period before. */
export function TicketReportCard({ projectId }: { projectId: number }) {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(7);
  const [report, setReport] = useState<TicketReport | null>(null);

  useEffect(() => {
    let live = true;
    api(`/api/tickets/report?days=${days}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => live && setReport(data))
      .catch(() => live && setReport(null));
    return () => {
      live = false;
    };
  }, [days, projectId]);

  const prev = report?.previous;
  const categories = Object.entries(report?.by_category ?? {});
  const maxCategory = Math.max(1, ...categories.map(([, n]) => n));
  const onTime = report?.on_time_rate ?? null;
  const empty = report && report.opened === 0 && report.resolved === 0 && report.open_now === 0;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-zinc-500">
          Last {days} days, compared with the {days} days before
        </span>
        <div className="relative shrink-0 flex items-center rounded-full bg-white/[0.05] border border-white/[0.07] p-0.5 text-[11px]">
          <SlidingPill activeKey={days} className="bg-white/[0.14] shadow-sm" />
          {PERIODS.map((d) => (
            <button
              key={d}
              onClick={() => setDays(d)}
              data-active={d === days}
              className={`relative z-10 px-3 py-1 rounded-full font-medium whitespace-nowrap transition-colors duration-200 ${
                d === days ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {d === 7 ? '7 days' : '30 days'}
            </button>
          ))}
        </div>
      </div>

      {!report ? (
        <BonePage tiles={0} title={false} label="Loading" />
      ) : empty ? (
        <div className={`${card} text-xs text-zinc-400`}>
          No tickets in the last {days} days. Reports appear here once customers raise tickets.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className={card}>
              <CardTitle icon={<Inbox className="w-3.5 h-3.5 text-sky-300" />}>Volume</CardTitle>
              <Row
                label="Opened"
                value={<Rolling value={report.opened} />}
                change={<Change now={report.opened} before={prev?.opened ?? null} lowerIsBetter format={count} />}
              />
              <Row
                label="Resolved"
                value={<Rolling value={report.resolved} />}
                change={<Change now={report.resolved} before={prev?.resolved ?? null} format={count} />}
              />
              <Row
                label="Open right now"
                value={report.overdue_now ? `${report.open_now} · ${report.overdue_now} overdue` : <Rolling value={report.open_now} />}
                tone={report.overdue_now ? 'text-rose-300' : 'text-white'}
              />
            </div>

            <div className={card}>
              <CardTitle icon={<Gauge className="w-3.5 h-3.5 text-violet-300" />}>Speed</CardTitle>
              <Row
                label="First reply"
                hint="Average time from the ticket opening to your team's first reply"
                value={report.avg_first_reply_ms == null ? null : duration(report.avg_first_reply_ms)}
                change={
                  <Change
                    now={report.avg_first_reply_ms}
                    before={prev?.avg_first_reply_ms ?? null}
                    lowerIsBetter
                    format={(v) => duration(v)}
                  />
                }
              />
              <Row
                label="Replied within 24h"
                hint="Tickets that got their first reply before the 24-hour promise ran out"
                value={onTime == null ? null : <Rolling value={onTime} format={pct} />}
                tone={onTime == null || onTime >= 0.9 ? 'text-emerald-300' : onTime >= 0.7 ? 'text-amber-300' : 'text-rose-300'}
                change={<Change now={onTime} before={prev?.on_time_rate ?? null} format={pct} />}
              />
              <Row
                label="Time to resolve"
                hint="Average time from the ticket opening to Resolved"
                value={report.avg_resolve_ms == null ? null : duration(report.avg_resolve_ms)}
                change={
                  <Change
                    now={report.avg_resolve_ms}
                    before={prev?.avg_resolve_ms ?? null}
                    lowerIsBetter
                    format={(v) => duration(v)}
                  />
                }
              />
            </div>

            <div className={`${card} flex flex-col`}>
              <CardTitle icon={<Star className="w-3.5 h-3.5 text-amber-300" />}>Customer rating</CardTitle>
              {report.avg_rating == null ? (
                <div className="flex-1 flex items-center text-xs text-zinc-500">
                  No ratings yet. Customers rate a ticket after it's resolved.
                </div>
              ) : (
                <div className="flex-1 flex flex-col justify-center gap-1">
                  <div className="flex items-baseline gap-2">
                    <span className="text-3xl font-semibold tracking-[-0.03em] text-amber-300 tabular-nums">
                      <Rolling value={report.avg_rating} format={(v) => v.toFixed(1)} />
                    </span>
                    <span className="text-amber-300/80 text-sm">
                      {'★'.repeat(Math.round(report.avg_rating))}
                      <span className="text-zinc-700">{'★'.repeat(5 - Math.round(report.avg_rating))}</span>
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                    from {report.ratings} rating{report.ratings === 1 ? '' : 's'}
                    <Change now={report.avg_rating} before={prev?.avg_rating ?? null} format={(v) => v.toFixed(1)} />
                  </div>
                </div>
              )}
            </div>
          </div>

          {categories.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-3">
              <div className={card}>
                <CardTitle icon={null}>What tickets were about</CardTitle>
                <ul className="space-y-2.5">
                  {categories.map(([name, n], i) => (
                    <li key={name} className="grid grid-cols-[7rem_minmax(0,1fr)_2rem] items-center gap-3 text-xs">
                      <span className="text-zinc-300 capitalize truncate">{name}</span>
                      <span className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                        <Meter percent={(n / maxCategory) * 100} order={i} className="bg-gradient-to-r from-violet-400 to-fuchsia-400/80" />
                      </span>
                      <span className="text-right tabular-nums text-zinc-400"><Rolling value={n} /></span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className={card}>
                <CardTitle icon={null}>Where they came from</CardTitle>
                {CHANNELS.filter((c) => c === 'web' || report.by_channel[c]).map((c) => (
                  <Row
                    key={c}
                    label={channelName(c)}
                    value={<Rolling value={report.by_channel[c] ?? 0} />}
                    change={<ChannelLogo channel={c} className="self-center" />}
                  />
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
