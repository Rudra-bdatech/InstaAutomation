import { useEffect, useState } from 'react';
import { Activity, FileText, MessageSquareText, TrendingDown, TrendingUp } from 'lucide-react';
import { BonePage } from './Skeleton';
import { api } from '../api';
import { Meter, Rolling } from '../reportMotion';
import { SlidingPill } from './SlidingPill';

interface Health {
  days: number;
  total: number;
  answered: number;
  handed_off: number;
  answer_rate: number | null;
  previous_answer_rate: number | null;
  from_qa: number;
  from_ai: number;
  solved: number;
  not_solved: number;
  solved_rate: number | null;
  top_qas: { id: number; question: string; uses: number }[];
  top_docs: { id: number; name: string; uses: number }[];
  qa_count: number;
  unused_qas: number;
}

const PERIODS = [7, 30] as const;

function rateColor(rate: number): string {
  if (rate >= 80) return 'text-emerald-300';
  if (rate >= 50) return 'text-amber-300';
  return 'text-rose-300';
}

function TopList({
  title,
  icon,
  rows,
  empty,
}: {
  title: string;
  icon: React.ReactNode;
  rows: { id: number; label: string; uses: number }[];
  empty: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.uses));
  return (
    <div className="min-w-0 bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5 flex flex-col">
      <div className="flex items-center gap-1.5 text-[11.5px] font-medium tracking-[-0.01em] text-zinc-300 mb-2.5">
        {icon}
        <span>{title}</span>
      </div>
      {rows.length === 0 ? (
        <div className="flex-1 flex items-center text-[11.5px] text-zinc-500">{empty}</div>
      ) : (
        <ul className="space-y-2.5">
          {rows.map((r, i) => (
            <li key={r.id} className="text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-100 truncate font-medium" title={r.label}>
                  {r.label}
                </span>
                <span className="text-[11px] font-medium tabular-nums text-zinc-400 bg-white/[0.05] px-1.5 py-px rounded-full shrink-0">
                  {r.uses}×
                </span>
              </div>
              <div className="h-1.5 mt-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                <Meter percent={(r.uses / max) * 100} order={i} className="bg-gradient-to-r from-violet-400 to-fuchsia-400/80" />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function BotHealthCard({ projectId }: { projectId: number | null }) {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(7);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // Another project's numbers never stay; other dates replace the old numbers once they are here.
  useEffect(() => setHealth(null), [projectId]);

  useEffect(() => {
    let live = true;
    setError(false);
    api(`/api/knowledge/health?days=${days}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Failed'))))
      .then((data) => {
        if (live) setHealth(data);
      })
      .catch(() => {
        if (live) {
          setHealth(null);
          setError(true);
        }
      });
    return () => {
      live = false;
    };
  }, [days, projectId, reloadKey]);

  const period = (health?.days ?? days) === 7 ? 'this week' : 'in the last 30 days';
  const rate = health?.answer_rate;
  const prev = health?.previous_answer_rate;
  const delta = rate != null && prev != null ? rate - prev : null;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3 px-0.5">
        <div className="flex items-center gap-2.5 text-[14px] font-semibold tracking-[-0.015em] text-white">
          <span className="w-7 h-7 rounded-xl bg-violet-500/15 border border-violet-400/20 flex items-center justify-center">
            <Activity className="w-3.5 h-3.5 text-violet-300" />
          </span>
          <span>Bot health</span>
        </div>
        <div className="relative flex items-center rounded-full bg-white/[0.05] border border-white/[0.07] p-0.5 text-[11px]">
          <SlidingPill activeKey={days} className="bg-white/[0.14] shadow-sm" />
          {PERIODS.map((d) => (
            <button
              key={d}
              onClick={() => setDays(d)}
              data-active={d === days}
              className={`relative z-10 px-3 py-1 rounded-full font-medium transition-colors duration-200 ${
                d === days
                  ? 'text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {d === 7 ? '7 days' : '30 days'}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="bg-rose-500/10 border border-rose-500/20 rounded-[22px] p-4 flex items-center justify-between gap-3 text-xs text-rose-200">
          <span>Could not load bot health stats.</span>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="px-3 py-1 rounded-full bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 font-medium shrink-0"
          >
            Retry
          </button>
        </div>
      ) : !health ? (
        <BonePage tiles={0} title={false} label="Loading" />
      ) : health.total === 0 ? (
        <div className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5 text-xs text-zinc-400">
          No questions for the bot {period} yet. Once people chat, you’ll see how many it answered and
          which knowledge it used.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3">
          <div className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5 flex flex-col justify-between gap-3">
            <div className="space-y-2.5">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className={`text-3xl font-semibold tracking-[-0.03em] tabular-nums ${rateColor(rate ?? 0)}`}>
                  <Rolling value={rate ?? 0} />%
                </span>
                <span className="text-xs text-zinc-400">answered {period}</span>
                {delta != null && delta !== 0 && (
                  <span
                    className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium ${
                      delta > 0
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/20'
                        : 'bg-rose-500/15 text-rose-300 border border-rose-400/20'
                    }`}
                    title={`${prev}% the ${health.days} days before`}
                  >
                    {delta > 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                    {delta > 0 ? '+' : ''}
                    {delta} pts
                  </span>
                )}
              </div>
              <div className="h-2 rounded-full bg-amber-500/35 overflow-hidden" aria-hidden>
                <Meter percent={rate ?? 0} className="bg-gradient-to-r from-emerald-400 to-emerald-300" />
              </div>
              <div className="flex justify-between text-[11px] text-zinc-300">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.65)]" />
                  {health.answered} answered
                </span>
                <span className="inline-flex items-center gap-1.5 text-zinc-400">
                  <span className="w-2 h-2 rounded-full bg-amber-400/80" />
                  {health.handed_off} handed to team ({100 - (rate ?? 0)}%)
                </span>
              </div>
            </div>
            <div className="space-y-0.5 pt-2 border-t border-white/[0.05] text-[11px] text-zinc-500">
              {health.solved_rate != null && (
                <div title="Customers who pressed “Yes, that solved it” vs “No, I still need help” after a bot answer">
                  <span className="text-emerald-300 font-medium">{health.solved_rate}% solved by bot</span> ·{' '}
                  {health.solved} said yes, {health.not_solved} said no
                </div>
              )}
              <div>
                {health.from_qa} from your saved answers · {health.from_ai} written by AI from your knowledge
              </div>
              {health.qa_count > 0 && health.unused_qas > 0 && (
                <div>
                  {health.unused_qas} of {health.qa_count} Q&amp;As weren’t used {period}.
                </div>
              )}
            </div>
          </div>
          <TopList
            title="Most-used Q&As"
            icon={<MessageSquareText className="w-3.5 h-3.5 text-violet-300/90" />}
            rows={health.top_qas.map((q) => ({ id: q.id, label: q.question, uses: q.uses }))}
            empty="No Q&As used yet."
          />
          <TopList
            title="Most-used documents"
            icon={<FileText className="w-3.5 h-3.5 text-violet-300/90" />}
            rows={health.top_docs.map((d) => ({ id: d.id, label: d.name, uses: d.uses }))}
            empty="No documents used yet."
          />
        </div>
      )}
    </section>
  );
}
