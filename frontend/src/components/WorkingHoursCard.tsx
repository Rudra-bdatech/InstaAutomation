import { useEffect, useState } from 'react';
import type { ProjectDetail, TicketSettings } from '../api';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ZONES = [
  { label: 'India (IST, UTC+5:30)', value: 330 },
  { label: 'UTC', value: 0 },
  { label: 'UAE (UTC+4)', value: 240 },
  { label: 'UK (UTC+0/+1)', value: 60 },
  { label: 'Singapore (UTC+8)', value: 480 },
  { label: 'US Eastern (UTC−5)', value: -300 },
  { label: 'US Pacific (UTC−8)', value: -480 },
];

const card = 'bg-[#1c1c1f] border border-[#262629] rounded-xl p-4 space-y-3';
const inputCls = 'bg-[#141416] border border-[#262629] rounded-lg px-2.5 py-1.5 text-base md:text-sm text-white';

/** Working hours: outside them the chatbot shows "Team away" and offers to raise a ticket. */
export function WorkingHoursCard({
  project,
  onSave,
  saved,
}: {
  project: ProjectDetail;
  onSave: (data: Record<string, unknown>, label: string) => Promise<void>;
  saved: boolean;
}) {
  const [s, setS] = useState<TicketSettings>(project.ticket_settings);

  useEffect(() => setS(project.ticket_settings), [project.ticket_settings]);

  const toggleDay = (d: number) =>
    setS((cur) => ({
      ...cur,
      days: cur.days.includes(d) ? cur.days.filter((x) => x !== d) : [...cur.days, d].sort(),
    }));

  return (
    <>
      <h2 className="text-lg md:text-xl font-bold text-white pt-4">Team availability</h2>
      <div className={card}>
        <p className="text-xs text-zinc-400">
          The chatbot shows <span className="text-emerald-300">“Team online”</span> when someone has the Inbox open. When nobody
          does, it shows “Team away” and offers visitors to raise a ticket (reply within 24 hours).
        </p>
        <label className="flex items-center gap-2 text-sm text-zinc-200">
          <input
            type="checkbox"
            checked={s.hours_enabled}
            onChange={(e) => setS({ ...s, hours_enabled: e.target.checked })}
            className="accent-white"
          />
          Only show “Team online” during working hours
        </label>
        {s.hours_enabled && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((label, i) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => toggleDay(i)}
                  aria-pressed={s.days.includes(i)}
                  className={`text-xs px-2.5 py-1 rounded-lg border ${
                    s.days.includes(i) ? 'bg-white text-[#0a0a0a] border-white font-semibold' : 'text-zinc-400 border-[#262629]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
              <input
                type="time"
                value={s.start}
                onChange={(e) => setS({ ...s, start: e.target.value })}
                aria-label="Start time"
                className={inputCls}
              />
              to
              <input
                type="time"
                value={s.end}
                onChange={(e) => setS({ ...s, end: e.target.value })}
                aria-label="End time"
                className={inputCls}
              />
              <select
                value={s.tz_offset_minutes}
                onChange={(e) => setS({ ...s, tz_offset_minutes: Number(e.target.value) })}
                aria-label="Time zone"
                className={inputCls}
              >
                {ZONES.map((z) => (
                  <option key={z.value} value={z.value}>
                    {z.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        <div className="flex items-center gap-3">
          <button
            onClick={() => void onSave({ ticket_settings: s }, 'hours')}
            className="bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg"
          >
            Save availability
          </button>
          {saved && <span className="text-xs text-emerald-400">Saved!</span>}
        </div>
      </div>
    </>
  );
}
