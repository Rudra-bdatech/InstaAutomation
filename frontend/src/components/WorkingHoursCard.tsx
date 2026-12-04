import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import type { ProjectDetail, TicketSettings } from '../api';
import { SectionTitle, Switch } from './SettingsUi';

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

const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5 space-y-4';
const inputCls =
  'bg-black/20 border border-white/[0.08] rounded-xl px-3 py-1.5 text-base md:text-sm text-white focus:outline-none focus:border-white/[0.2]';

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
      <SectionTitle
        icon={<Clock className="w-4 h-4 text-emerald-300" />}
        tint="bg-emerald-500/15"
        title="Team availability"
        subtitle="When visitors see your team as online"
      />
      <div className={card}>
        <p className="text-xs text-zinc-400">
          The chatbot shows <span className="text-emerald-300">“Team online”</span> when someone has the Inbox open. When nobody
          does, it shows “Team away” and offers visitors to raise a ticket (reply within 24 hours).
        </p>
        <div className="flex items-center justify-between gap-4 pt-1 border-t border-white/[0.06]">
          <span className="text-sm text-zinc-200 pt-3">Only show “Team online” during working hours</span>
          <span className="pt-3">
            <Switch
              checked={s.hours_enabled}
              onChange={(v) => setS({ ...s, hours_enabled: v })}
              label="Only show Team online during working hours"
            />
          </span>
        </div>
        {s.hours_enabled && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((label, i) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => toggleDay(i)}
                  aria-pressed={s.days.includes(i)}
                  className={`apple-press w-11 text-xs py-1.5 rounded-full border transition-colors ${
                    s.days.includes(i)
                      ? 'bg-white/[0.14] text-white border-white/[0.2] font-medium'
                      : 'text-zinc-500 border-white/[0.08] hover:text-zinc-300'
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
            className="apple-press bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full"
          >
            Save
          </button>
          {saved && <span className="text-xs text-emerald-400">Saved</span>}
        </div>
      </div>
    </>
  );
}
