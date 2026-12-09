import { useEffect, useState } from 'react';
import { Eye, Loader2, Search, SearchX, ThumbsDown, ThumbsUp } from 'lucide-react';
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
  helpful: number;
  not_helpful: number;
  helpful_pct: number | null;
}
interface Stats {
  days: number;
  searches: number;
  no_result_searches: number;
  views: number;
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
      <div className="flex items-center justify-end gap-1">
        {[7, 30, 90].map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => setDays(d)}
            className={`px-3 py-1 rounded-full text-xs ${days === d ? 'bg-white/[0.12] text-white' : 'text-zinc-400 hover:text-white'}`}
          >
            {d} days
          </button>
        ))}
      </div>
      {!stats ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500">
          <Loader2 size={16} className="animate-spin" /> Loading…
        </div>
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
            <Tile icon={<Eye size={13} />} label="Article views" value={stats.views.toLocaleString()} hint="All time" />
            <Tile
              icon={<ThumbsUp size={13} />}
              label="Found it helpful"
              value={rated ? `${Math.round((stats.helpful / rated) * 100)}%` : '—'}
              hint={rated ? `${rated} ratings, all time` : 'No ratings yet'}
            />
          </div>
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
            <Panel title="Most viewed articles">
              {stats.top_articles.length === 0
                ? empty
                : stats.top_articles.map((a) => (
                    <button key={a.id} type="button" onClick={() => onOpenArticle(a.id)} className="w-full flex items-center gap-3 py-2 border-t border-white/[0.04] first:border-0 text-left hover:text-white">
                      <span className="flex-1 min-w-0 truncate text-sm text-zinc-200">{a.title}</span>
                      <span className="text-xs text-zinc-500 tabular-nums">{a.views.toLocaleString()} views</span>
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
