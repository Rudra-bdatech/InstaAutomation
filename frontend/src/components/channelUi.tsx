import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { INBOX_MESSAGE_EVENT } from '../inboxNotify';

/** Building blocks of Settings → Channels: iOS-style tiles, pills, a segmented switch and live graphs. */

export type StatRange = '24h' | '7d' | '30d';
export type ChannelKey = 'instagram' | 'whatsapp' | 'telegram' | 'web' | 'email';

export interface ChannelSeries {
  received: number[];
  replied: number[];
  total_received: number;
  total_replied: number;
  /** Chats with a customer message in the range, and how many of them got a reply after it. */
  chats: number;
  chats_answered: number;
}

export interface ChannelStats {
  range: StatRange;
  step_ms: number;
  starts: number[];
  now_ms: number;
  channels: Record<ChannelKey, ChannelSeries>;
}

export const CHANNEL_COLORS: Record<ChannelKey, string> = {
  instagram: '#ff375f',
  whatsapp: '#30d158',
  telegram: '#2aabee',
  web: '#0a84ff',
  email: '#ff9f0a',
};

export const CHANNEL_NAMES: Record<ChannelKey, string> = {
  instagram: 'Instagram',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  web: 'Website',
  email: 'Email',
};

/** Card shell shared by every channel tile. */
export const tile =
  'rounded-[22px] border border-white/[0.06] bg-[#141416] p-5 max-md:p-4 shadow-[0_1px_0_rgba(255,255,255,0.03)_inset]';

/** Words and their button: side by side, and on phones the button below, as wide as the card. */
export const tileRow =
  'flex items-center justify-between gap-4 max-md:flex-col max-md:items-stretch max-md:gap-3 max-md:[&>button]:min-h-[42px] max-md:[&>a]:min-h-[42px]';

export const pillBtn =
  'apple-press inline-flex items-center justify-center gap-1.5 min-h-[34px] text-[13px] font-semibold px-4 py-1.5 rounded-full bg-white/[0.08] text-zinc-100 hover:bg-white/[0.12] disabled:opacity-50 disabled:cursor-not-allowed';

export const pillBtnBlue =
  'apple-press inline-flex items-center justify-center gap-1.5 min-h-[34px] text-[13px] font-semibold px-4 py-1.5 rounded-full bg-[#0a84ff] text-white hover:bg-[#2b95ff] disabled:opacity-50 disabled:cursor-not-allowed';

export type PillTone = 'on' | 'off' | 'loading' | 'warn' | 'error' | 'working';

/** Small capsule with a dot, like iOS status labels. */
export function StatusPill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  const styles: Record<PillTone, [string, string]> = {
    on: ['bg-emerald-500/15 text-emerald-300', 'bg-emerald-400'],
    off: ['bg-white/[0.06] text-zinc-400', 'bg-zinc-500'],
    loading: ['bg-white/[0.06] text-zinc-400', 'bg-zinc-500 animate-pulse'],
    warn: ['bg-amber-500/15 text-amber-300', 'bg-amber-400'],
    error: ['bg-rose-500/15 text-rose-300', 'bg-rose-400'],
    working: ['bg-sky-500/15 text-sky-300', 'bg-sky-400 animate-pulse'],
  };
  const [box, dot] = styles[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full whitespace-nowrap text-[11px] font-semibold ${box}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />
      {children}
    </span>
  );
}

/** Icon, title and subtitle on the left; a status pill (or anything) on the right. */
export function TileHeader({
  icon,
  title,
  subtitle,
  right,
}: {
  icon: ReactNode;
  title: string;
  subtitle: ReactNode;
  right?: ReactNode;
}) {
  return (
    // On phones the pill stands under the title and the words get the whole width.
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3.5">
      <span className="md:row-span-2 shrink-0 [&>svg]:w-11 [&>svg]:h-11 [&>svg]:rounded-[12px]">{icon}</span>
      <div className="min-w-0 flex items-center justify-between gap-3 max-md:flex-col max-md:items-start max-md:gap-1">
        <h3 className="max-w-full text-[16px] font-semibold tracking-[-0.015em] text-white truncate">{title}</h3>
        {right && <div className="shrink-0 flex">{right}</div>}
      </div>
      <div className="max-md:col-span-2 min-w-0 [overflow-wrap:anywhere] text-[12.5px] text-zinc-400 mt-0.5 max-md:mt-3 leading-relaxed">{subtitle}</div>
    </div>
  );
}

/** iOS segmented control with a sliding thumb. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="relative inline-grid max-md:grid max-md:w-full p-0.5 rounded-[10px] bg-white/[0.07]"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden="true"
        className="absolute top-0.5 bottom-0.5 left-0.5 rounded-[8px] bg-white/[0.16] shadow-[0_1px_3px_rgba(0,0,0,0.35)] transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]"
        style={{ width: `calc((100% - 4px) / ${options.length})`, transform: `translateX(${idx * 100}%)` }}
      />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={`relative z-10 px-3.5 h-7 max-md:h-8 text-[12px] font-semibold transition-colors ${
            o.value === value ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Loads the per-channel counts and reloads them the moment any inbox message arrives. */
export function useChannelStats(projectId: number, range: StatRange) {
  const [stats, setStats] = useState<ChannelStats | null>(null);
  const [pulse, setPulse] = useState(0);
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    const tz = -new Date().getTimezoneOffset();
    const r = await api(`/api/projects/${projectId}/channel-stats?range=${range}&tz_offset_min=${tz}`).catch(
      () => null,
    );
    if (r?.ok) setStats((await r.json()) as ChannelStats);
  }, [projectId, range]);

  useEffect(() => {
    setStats(null);
    void load();
    const onMessage = () => {
      setPulse((n) => n + 1);
      if (timer.current) window.clearTimeout(timer.current);
      // The message row is saved just before the event: a short wait catches it.
      timer.current = window.setTimeout(() => void load(), 600);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener(INBOX_MESSAGE_EVENT, onMessage);
    document.addEventListener('visibilitychange', onVisible);
    // A slow safety net, and it moves the hourly window along.
    const every = window.setInterval(() => void load(), 60_000);
    return () => {
      window.removeEventListener(INBOX_MESSAGE_EVENT, onMessage);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(every);
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [load]);

  return { stats, pulse };
}

export function bucketLabel(startMs: number, range: StatRange): string {
  const d = new Date(startMs);
  if (range === '24h') return d.toLocaleTimeString([], { hour: 'numeric' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** Exactly where the graph starts: "since 5 PM yesterday", "since Tue, Dec 16". */
export function sinceLabel(stats: ChannelStats): string {
  const start = new Date(stats.starts[0]);
  if (stats.range === '24h') {
    const sameDay = start.toDateString() === new Date(stats.now_ms).toDateString();
    return `since ${start.toLocaleTimeString([], { hour: 'numeric' })} ${sameDay ? 'today' : 'yesterday'}`;
  }
  return `since ${start.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`;
}

/** Smooth path through the points that never dips below the baseline (monotone cubic). */
function smoothPath(pts: { x: number; y: number }[]): string {
  if (!pts.length) return '';
  if (pts.length === 1) return `M${pts[0].x},${pts[0].y}`;
  const n = pts.length;
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1].x - pts[i].x);
    slope.push((pts[i + 1].y - pts[i].y) / (dx[i] || 1));
  }
  const t: number[] = [slope[0]];
  for (let i = 1; i < n - 1; i++) {
    t.push(slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2);
  }
  t.push(slope[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / slope[i];
    const b = t[i + 1] / slope[i];
    const h = a * a + b * b;
    if (h > 9) {
      const k = 3 / Math.sqrt(h);
      t[i] = k * a * slope[i];
      t[i + 1] = k * b * slope[i];
    }
  }
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += ` C${(pts[i].x + h).toFixed(1)},${(pts[i].y + t[i] * h).toFixed(1)} ${(pts[i + 1].x - h).toFixed(1)},${(
      pts[i + 1].y -
      t[i + 1] * h
    ).toFixed(1)} ${pts[i + 1].x.toFixed(1)},${pts[i + 1].y.toFixed(1)}`;
  }
  return d;
}

/**
 * Smooth area graph with a hover readout and a pulsing "now" dot.
 * `values` is what's drawn; `detail` gives the tooltip line for a bucket.
 */
export function LiveGraph({
  values,
  starts,
  range,
  color,
  height = 120,
  detail,
  axis = true,
  pulse = 0,
  testId,
}: {
  values: number[];
  starts: number[];
  range: StatRange;
  color: string;
  height?: number;
  detail: (i: number) => string;
  axis?: boolean;
  pulse?: number;
  testId?: string;
}) {
  const id = `g${useId().replace(/:/g, '')}`;
  const [hover, setHover] = useState<number | null>(null);
  const w = 600;
  const padTop = 10;
  const padBottom = 4;
  const max = Math.max(1, ...values);
  const pts = useMemo(() => {
    const stepX = values.length > 1 ? w / (values.length - 1) : 0;
    return values.map((v, i) => ({ x: i * stepX, y: padTop + (1 - v / max) * (height - padTop - padBottom) }));
  }, [values, max, height]);
  const line = smoothPath(pts);
  const area = pts.length ? `${line} L${w},${height} L0,${height} Z` : '';
  const last = pts[pts.length - 1];
  const active = hover !== null ? pts[hover] : null;
  const ticks = starts.length ? [0, Math.floor((starts.length - 1) / 2), starts.length - 1] : [];

  return (
    <div className="select-none" data-testid={testId}>
      <div className="relative w-full" style={{ height }} onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="w-full h-full overflow-visible">
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.32" />
              <stop offset="100%" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((f) => (
            <line
              key={f}
              x1="0"
              x2={w}
              y1={padTop + f * (height - padTop - padBottom)}
              y2={padTop + f * (height - padTop - padBottom)}
              stroke="currentColor"
              className="text-white/[0.05]"
              strokeDasharray="2 4"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path d={area} fill={`url(#${id})`} className="live-graph-path" />
          <path
            d={line}
            fill="none"
            stroke={color}
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className="live-graph-path"
          />
          {active && (
            <line
              x1={active.x}
              x2={active.x}
              y1="0"
              y2={height}
              stroke="currentColor"
              className="text-white/25"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {last && (
          <span
            key={pulse}
            className="live-dot absolute w-2.5 h-2.5 -ml-[5px] -mt-[5px] rounded-full"
            style={{ left: `${(last.x / w) * 100}%`, top: last.y, background: color, color }}
          />
        )}
        {active && (
          <span
            className="pointer-events-none absolute w-2.5 h-2.5 -ml-[5px] -mt-[5px] rounded-full ring-2 ring-[#141416]"
            style={{ left: `${(active.x / w) * 100}%`, top: active.y, background: color }}
          />
        )}
        <div className="absolute inset-0 flex">
          {values.map((_, i) => (
            <div key={i} className="flex-1 h-full cursor-crosshair" onMouseEnter={() => setHover(i)} />
          ))}
        </div>
        {active && hover !== null && (
          <div
            className="pointer-events-none absolute -top-9 z-10 px-2.5 py-1 rounded-[10px] bg-[#2c2c2e]/95 backdrop-blur border border-white/[0.08] text-[11px] font-medium text-white shadow-xl whitespace-nowrap"
            style={{
              left: `${(active.x / w) * 100}%`,
              transform: `translateX(${hover < 3 ? '-10%' : hover > values.length - 4 ? '-90%' : '-50%'})`,
            }}
          >
            <span className="text-zinc-400">{bucketLabel(starts[hover], range)} · </span>
            {detail(hover)}
          </div>
        )}
      </div>
      {axis && (
        <div className="flex justify-between mt-2 text-[10.5px] text-zinc-500 tabular-nums">
          {ticks.map((t, i) => (
            <span key={i}>{i === ticks.length - 1 ? (range === '24h' ? 'Now' : 'Today') : bucketLabel(starts[t], range)}</span>
          ))}
        </div>
      )}
    </div>
  );
}

/** A connected channel's own live graph with its counts, shown inside its tile. */
export function ChannelActivity({
  channel,
  stats,
  pulse,
}: {
  channel: ChannelKey;
  stats: ChannelStats | null;
  pulse: number;
}) {
  if (!stats) return <div className="h-[92px] rounded-2xl bg-white/[0.03] animate-pulse" />;
  const s = stats.channels[channel];
  const values = s.received.map((v, i) => v + s.replied[i]);
  return (
    <div className="rounded-2xl bg-white/[0.025] border border-white/[0.04] px-3.5 pt-3 pb-2.5">
      <div className="flex items-end justify-between gap-3 mb-2">
        <div className="flex items-baseline gap-4">
          <div>
            <div className="text-[20px] font-semibold tracking-[-0.02em] text-white tabular-nums leading-none">
              {s.total_received}
            </div>
            <div className="text-[10.5px] text-zinc-500 mt-1">received</div>
          </div>
          <div>
            <div className="text-[20px] font-semibold tracking-[-0.02em] text-white tabular-nums leading-none">
              {s.total_replied}
            </div>
            <div className="text-[10.5px] text-zinc-500 mt-1">replied</div>
          </div>
          {s.chats > 0 && (
            <div>
              <div className="text-[20px] font-semibold tracking-[-0.02em] text-white tabular-nums leading-none">
                {s.chats_answered}
                <span className="text-zinc-500 text-[14px] font-medium">/{s.chats}</span>
              </div>
              <div className="text-[10.5px] text-zinc-500 mt-1 whitespace-nowrap"><span className="max-md:hidden">chats </span>answered</div>
            </div>
          )}
        </div>
        <span className="flex items-center gap-1.5 text-[10.5px] text-zinc-500">
          <span className="relative flex w-1.5 h-1.5">
            <span className="absolute inset-0 rounded-full animate-ping opacity-60" style={{ background: CHANNEL_COLORS[channel] }} />
            <span className="relative w-1.5 h-1.5 rounded-full" style={{ background: CHANNEL_COLORS[channel] }} />
          </span>
          Live<span className="max-md:hidden"> · {sinceLabel(stats)}</span>
        </span>
      </div>
      <LiveGraph
        values={values}
        starts={stats.starts}
        range={stats.range}
        color={CHANNEL_COLORS[channel]}
        height={56}
        axis={false}
        pulse={pulse}
        testId={`channel-graph-${channel}`}
        detail={(i) => `${s.received[i]} received · ${s.replied[i]} replied`}
      />
    </div>
  );
}
