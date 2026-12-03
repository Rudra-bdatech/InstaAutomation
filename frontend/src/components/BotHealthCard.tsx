import { useEffect, useState } from 'react';
import { Activity, FileText, MessageSquareText, TrendingDown, TrendingUp } from 'lucide-react';
import { api } from '../api';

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
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400 mb-1.5">
        {icon} {title}
      </div>
      {rows.length === 0 ? (
        <div className="text-[11px] text-zinc-600">{empty}</div>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((r) => (
            <li key={r.id} className="text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-zinc-200 truncate" title={r.label}>
                  {r.label}
                </span>
                <span className="text-zinc-500 shrink-0">{r.uses}×</span>
              </div>
              <div className="h-1 mt-1 rounded bg-[#262629] overflow-hidden">
                <div className="h-full bg-violet-400/70 rounded" style={{ width: `${(r.uses / max) * 100}%` }} />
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

  useEffect(() => {
    let live = true;
    api(`/api/knowledge/health?days=${days}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => live && setHealth(data))
      .catch(() => live && setHealth(null));
    return () => {
      live = false;
    };
  }, [days, projectId]);

  const period = days === 7 ? 'this week' : 'in the last 30 days';
  const rate = health?.answer_rate;
  const prev = health?.previous_answer_rate;
  const delta = rate != null && prev != null ? rate - prev : null;

  return (
    <section className="bg-[#1c1c1f] border border-[#262629] rounded-xl p-4 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-medium text-white">
          <Activity className="w-4 h-4 text-violet-300" /> Bot health
        </div>
        <div className="flex rounded-lg border border-[#262629] overflow-hidden text-[11px]">
          {PERIODS.map((d) => (
            <button
              key={d}
              onClick={() => setDays(d)}
              className={`px-2.5 py-1 ${d === days ? 'bg-[#262629] text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              {d === 7 ? '7 days' : '30 days'}
            </button>
          ))}
        </div>
      </div>

      {!health ? (
        <div className="text-xs text-zinc-500">Loading…</div>
      ) : health.total === 0 ? (
        <div className="text-xs text-zinc-500">
          No questions for the bot {period} yet. Once people chat, you’ll see how many it answered and
          which knowledge it used.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-5">
          <div className="space-y-2">
            <div className="flex items-baseline gap-2 flex-wrap">
              <span className={`text-3xl font-bold ${rateColor(rate ?? 0)}`}>{rate}%</span>
              <span className="text-xs text-zinc-400">answered {period}</span>
              {delta != null && delta !== 0 && (
                <span
                  className={`inline-flex items-center gap-0.5 text-[11px] ${delta > 0 ? 'text-emerald-300' : 'text-rose-300'}`}
                  title={`${prev}% the ${days} days before`}
                >
                  {delta > 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                  {delta > 0 ? '+' : ''}
                  {delta} pts
                </span>
              )}
            </div>
            <div className="h-2 rounded-full bg-amber-500/60 overflow-hidden" aria-hidden>
              <div className="h-full bg-emerald-400" style={{ width: `${rate}%` }} />
            </div>
            <div className="flex justify-between text-[11px] text-zinc-400">
              <span>
                <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 mr-1" />
                {health.answered} answered
              </span>
              <span>
                <span className="inline-block w-2 h-2 rounded-full bg-amber-500/80 mr-1" />
                {health.handed_off} handed to team ({100 - (rate ?? 0)}%)
              </span>
            </div>
            {health.solved_rate != null && (
              <div
                className="text-[11px] text-zinc-500"
                title="Customers who pressed “Yes, that solved it” vs “No, I still need help” after a bot answer"
              >
                <span className="text-emerald-300 font-medium">{health.solved_rate}% solved by bot</span> ·{' '}
                {health.solved} said yes, {health.not_solved} said no
              </div>
            )}
            <div className="text-[11px] text-zinc-500">
              {health.from_qa} from your saved answers · {health.from_ai} written by AI from your knowledge
            </div>
            {health.qa_count > 0 && health.unused_qas > 0 && (
              <div className="text-[11px] text-zinc-500">
                {health.unused_qas} of {health.qa_count} Q&amp;As weren’t used {period}.
              </div>
            )}
          </div>
          <TopList
            title="Most-used Q&As"
            icon={<MessageSquareText className="w-3.5 h-3.5" />}
            rows={health.top_qas.map((q) => ({ id: q.id, label: q.question, uses: q.uses }))}
            empty="No Q&As used yet."
          />
          <TopList
            title="Most-used documents"
            icon={<FileText className="w-3.5 h-3.5" />}
            rows={health.top_docs.map((d) => ({ id: d.id, label: d.name, uses: d.uses }))}
            empty="No documents used yet."
          />
        </div>
      )}
    </section>
  );
}
