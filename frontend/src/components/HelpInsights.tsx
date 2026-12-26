import { useEffect, useState } from 'react';
import { Eye, Loader2, Search, SearchX, ThumbsDown, ThumbsUp } from 'lucide-react';
import { BonePage } from './Skeleton';
import { SlidingPill } from './SlidingPill';
import { api } from '../api';

interface Group {
  query: string;
  count: number;
  results: number;
}
interface ArticleStat {
  id: number;
  title: string;
  views: number;
  period_views: number;
  helpful: number;
  not_helpful: number;
  helpful_pct: number | null;
}
interface Week {
  week_start_ms: number;
  views: number;
}
interface Stats {
  days: number;
  searches: number;
  no_result_searches: number;
  views: number;
  period_views: number;
  weekly_views: Week[];
  helpful: number;
  not_helpful: number;
  top_searches: Group[];
  missing: Group[];
  top_articles: ArticleStat[];
  needs_work: ArticleStat[];
}

function Tile({ icon, label, value, hint }: { icon: React.ReactNode; label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl bg-white/[0.04] border border-white/[0.03] p-4">
      <div className="flex items-center gap-2 text-xs text-zinc-400">{icon} {label}</div>
      <p className="mt-2 text-2xl font-semibold text-white tabular-nums">{value}</p>
      {hint && <p className="text-[11px] text-zinc-500 mt-0.5">{hint}</p>}
    </div>
  );
}

function Panel({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-[22px] bg-white/[0.04] border border-white/[0.03] p-5">
      <p className="text-sm font-semibold text-white">{title}</p>
      {hint && <p className="text-xs text-zinc-500 mt-0.5">{hint}</p>}
      <div className="mt-3">{children}</div>
    </div>
  );
}

const shortDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Article views per week for the last 12 weeks; hover a bar for its exact number. */
function WeeklyViews({ weeks }: { weeks: Week[] }) {
  const max = Math.max(1, ...weeks.map((w) => w.views));
  const total = weeks.reduce((n, w) => n + w.views, 0);
  const last = weeks[weeks.length - 1]?.views ?? 0;
  const prev = weeks[weeks.length - 2]?.views ?? 0;
  const change = prev ? Math.round(((last - prev) / prev) * 100) : null;
  return (
    <Panel title="Article views per week" hint="The last 12 weeks. The last bar is the current week so far.">
      {total === 0 ? (
        <p className="text-sm text-zinc-500 py-2">No views counted yet. Views are counted per week from today on.</p>
      ) : (
        <>
          <div className="flex items-baseline gap-2">
            <p className="text-2xl font-semibold text-white tabular-nums">{last.toLocaleString()}</p>
            <p className="text-xs text-zinc-500">this week</p>
            {change !== null && (
              <span className={`text-xs tabular-nums ${change >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                {change >= 0 ? '+' : ''}
                {change}% vs last week
              </span>
            )}
          </div>
          <div className="mt-4 flex items-end gap-1.5 h-32" role="img" aria-label="Article views per week">
            {weeks.map((w, i) => (
              <div key={w.week_start_ms} className="group relative flex-1 h-full flex flex-col justify-end">
                <div
                  className={`w-full rounded-t-[4px] ${i === weeks.length - 1 ? 'bg-[#0a84ff]' : 'bg-[#0a84ff]/45 group-hover:bg-[#0a84ff]/70'}`}
                  style={{ height: `${Math.max(w.views ? 3 : 1, (w.views / max) * 100)}%` }}
                />
                <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 hidden group-hover:block whitespace-nowrap rounded-lg bg-zinc-900 border border-white/[0.08] px-2 py-1 text-[11px] text-zinc-200 shadow-lg z-10">
                  {shortDate(w.week_start_ms)}–{shortDate(w.week_start_ms + 6 * 86_400_000)}: <b className="text-white">{w.views.toLocaleString()}</b> views
                </div>
              </div>
            ))}
          </div>
          <div className="mt-1.5 flex justify-between text-[10px] text-zinc-500">
            <span>{shortDate(weeks[0].week_start_ms)}</span>
            <span>This week</span>
          </div>
        </>
      )}
    </Panel>
  );
}

/** Help Center stats: what people search for, what they can't find, and how articles do. */
export function HelpInsights({
  projectId,
  onOpenArticle,
  onWrite,
}: {
  projectId: number;
  onOpenArticle: (id: number) => void;
  onWrite: (title: string) => void;
}) {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<Stats | null>(null);

  useEffect(() => {
    let alive = true;
    setStats(null);
    void api(`/api/help/stats?days=${days}`).then(async (r) => {
      if (alive && r.ok) setStats(await r.json());
    });
    return () => {
      alive = false;
    };
  }, [days, projectId]);

  const rated = stats ? stats.helpful + stats.not_helpful : 0;
  const empty = <p className="text-sm text-zinc-500 py-2">Nothing yet.</p>;

  return (
    <div className="space-y-4">
      <div className="relative flex w-fit ml-auto rounded-full bg-white/[0.05] border border-white/[0.08] p-0.5">
        <SlidingPill activeKey={days} className="bg-white/[0.14] shadow-sm" />
        {[7, 30, 90].map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => setDays(d)}
            data-active={days === d}
            className={`relative z-10 px-3 py-1 rounded-full text-xs font-medium transition-colors duration-200 ${days === d ? 'text-white' : 'text-zinc-400 hover:text-white'}`}
          >
            {d} days
          </button>
        ))}
      </div>
      {!stats ? (
        <BonePage label="Loading insights" />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tile icon={<Search size={13} />} label="Searches" value={stats.searches.toLocaleString()} hint={`Last ${stats.days} days`} />
            <Tile
              icon={<SearchX size={13} />}
              label="Found nothing"
              value={stats.searches ? `${Math.round((stats.no_result_searches / stats.searches) * 100)}%` : '—'}
              hint={`${stats.no_result_searches} searches`}
            />
            <Tile
              icon={<Eye size={13} />}
              label="Article views"
              value={stats.period_views.toLocaleString()}
              hint={`Last ${stats.days} days · ${stats.views.toLocaleString()} all time`}
            />
            <Tile
              icon={<ThumbsUp size={13} />}
              label="Found it helpful"
              value={rated ? `${Math.round((stats.helpful / rated) * 100)}%` : '—'}
              hint={rated ? `${rated} ratings, all time` : 'No ratings yet'}
            />
          </div>
          <WeeklyViews weeks={stats.weekly_views} />
          <div className="grid lg:grid-cols-2 gap-4">
            <Panel title="Searches that found nothing" hint="Write an article for these, and the bot learns the answer too.">
              {stats.missing.length === 0
                ? empty
                : stats.missing.map((g) => (
                    <div key={g.query} className="flex items-center gap-3 py-2 border-t border-white/[0.04] first:border-0">
                      <span className="flex-1 min-w-0 truncate text-sm text-zinc-200">“{g.query}”</span>
                      <span className="text-xs text-zinc-500 tabular-nums">{g.count}×</span>
                      <button type="button" onClick={() => onWrite(g.query)} className="text-xs font-medium text-[#0a84ff] hover:text-[#409cff]">
                        Write article
                      </button>
                    </div>
                  ))}
            </Panel>
            <Panel title="Top searches">
              {stats.top_searches.length === 0
                ? empty
                : stats.top_searches.map((g) => (
                    <div key={g.query} className="flex items-center gap-3 py-2 border-t border-white/[0.04] first:border-0">
                      <span className="flex-1 min-w-0 truncate text-sm text-zinc-200">{g.query}</span>
                      {g.results === 0 && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-rose-500/15 text-rose-300">no results</span>}
                      <span className="text-xs text-zinc-500 tabular-nums">{g.count}×</span>
                    </div>
                  ))}
            </Panel>
            <Panel title="Most viewed articles" hint={`Last ${stats.days} days`}>
              {stats.top_articles.length === 0
                ? empty
                : stats.top_articles.map((a) => (
                    <button key={a.id} type="button" onClick={() => onOpenArticle(a.id)} className="w-full flex items-center gap-3 py-2 border-t border-white/[0.04] first:border-0 text-left hover:text-white">
                      <span className="flex-1 min-w-0 truncate text-sm text-zinc-200">{a.title}</span>
                      <span className="text-xs text-zinc-500 tabular-nums" title={`${a.views.toLocaleString()} all time`}>{a.period_views.toLocaleString()} views</span>
                    </button>
                  ))}
            </Panel>
            <Panel title="Articles that need work" hint="Readers said these didn't answer their question.">
              {stats.needs_work.length === 0
                ? empty
                : stats.needs_work.map((a) => (
                    <button key={a.id} type="button" onClick={() => onOpenArticle(a.id)} className="w-full flex items-center gap-3 py-2 border-t border-white/[0.04] first:border-0 text-left">
                      <span className="flex-1 min-w-0 truncate text-sm text-zinc-200">{a.title}</span>
                      <span className="inline-flex items-center gap-1 text-xs text-rose-300 tabular-nums"><ThumbsDown size={12} /> {a.not_helpful}</span>
                      <span className="text-xs text-zinc-500 tabular-nums w-10 text-right">{a.helpful_pct}%</span>
                    </button>
                  ))}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
