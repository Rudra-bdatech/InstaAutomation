import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

/* Admins: who signed in and who changed or deleted what. */

interface Entry {
  id: number;
  at_ms: number;
  username: string;
  action: string;
  detail: string;
  project: string;
  ip: string;
}

const PAGE = 10;
const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function ActivityCard({ names }: { names: Record<string, string> }) {
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (before?: number) => {
    const size = before ? 50 : PAGE;
    const res = await api(`/api/audit?limit=${size}${before ? `&before=${before}` : ''}`).catch(() => null);
    setFailed(!res?.ok);
    if (!res?.ok) return;
    const got: Entry[] = await res.json();
    setMore(got.length === size);
    setRows((old) => (before ? [...(old ?? []), ...got] : got));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!rows && !failed) return null; // the team above is what they came for
  return (
    <section aria-label="Activity" className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5">
      <h3 className="text-[15px] font-semibold text-white">Activity</h3>
      <p className="mt-0.5 text-[13px] text-zinc-400">Sign-ins and important changes, kept for 180 days.</p>
      {failed && <p className="mt-3 text-[13px] text-rose-300" role="alert">Couldn’t load the activity. Try again in a moment.</p>}
      {rows?.length === 0 && <p className="mt-3 text-[13px] text-zinc-400">Nothing yet.</p>}
      <ul className="mt-2 divide-y divide-white/[0.06]">
        {rows?.map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5">
            <p className="min-w-0 text-[13.5px] leading-[19px] text-zinc-300 [overflow-wrap:anywhere]">
              <span className="font-medium text-white">{names[r.username] ?? r.username}</span> · {r.action}
              {r.detail && <span className="text-zinc-400">: {r.detail}</span>}
              {r.project && <span className="text-zinc-400"> in {r.project}</span>}
            </p>
            <p className="shrink-0 text-[12px] text-zinc-400" title={`Internet address ${r.ip}`}>{when(r.at_ms)}</p>
          </li>
        ))}
      </ul>
      {more && rows && (
        <button
          type="button"
          onClick={() => void load(rows[rows.length - 1].id)}
          className="apple-press mt-2 min-h-[36px] rounded-full bg-white/[0.06] px-4 text-[13px] text-zinc-200 hover:bg-white/[0.1]"
        >
          Show more
        </button>
      )}
    </section>
  );
}
