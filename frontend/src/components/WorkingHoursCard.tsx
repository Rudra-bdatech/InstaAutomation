import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import type { ProjectDetail, TicketSettings } from '../api';
import { DarkSelect } from './DarkSelect';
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

const REPLY_TARGETS = [0, 5, 10, 15, 30, 60, 120, 240];

const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-4 sm:p-5 space-y-4';
const inputCls =
  'bg-black/20 border border-white/[0.08] rounded-xl px-3 py-1.5 text-base md:text-sm text-white focus:outline-none focus:border-white/[0.2]';

/** Working hours: outside them the chatbot shows "Team away" and offers to raise a ticket. */
export function WorkingHoursCard({
  project,
  onSave,
  saved,
  onUnsaved,
}: {
  project: ProjectDetail;
  onSave: (data: Record<string, unknown>, label: string) => Promise<void>;
  saved: boolean;
  onUnsaved: (unsaved: boolean) => void;
}) {
  const [s, setS] = useState<TicketSettings>(project.ticket_settings);

  useEffect(() => setS(project.ticket_settings), [project.ticket_settings]);

  const toggleDay = (d: number) =>
    setS((cur) => ({
      ...cur,
      days: cur.days.includes(d) ? cur.days.filter((x) => x !== d) : [...cur.days, d].sort(),
    }));

  const dirty =
    s.hours_enabled !== project.ticket_settings.hours_enabled ||
    s.start !== project.ticket_settings.start ||
    s.end !== project.ticket_settings.end ||
    s.tz_offset_minutes !== project.ticket_settings.tz_offset_minutes ||
    s.reply_target_min !== project.ticket_settings.reply_target_min ||
    Boolean(s.auto_assign) !== Boolean(project.ticket_settings.auto_assign) ||
    Boolean(s.overdue_alert) !== Boolean(project.ticket_settings.overdue_alert) ||
    [...s.days].sort().join(',') !== [...project.ticket_settings.days].sort().join(',');
  useEffect(() => onUnsaved(dirty), [onUnsaved, dirty]);

  return (
    <>
      <SectionTitle
        icon={<Clock className="w-4 h-4 text-emerald-300" />}
        tint="bg-emerald-500/15"
        title="Team availability"
        info="When visitors see your team as online"
      />
      <div className={card}>
        <p className="text-xs text-zinc-400">
          The chatbot shows <span className="text-emerald-300">“Team online”</span> when someone has the Inbox open. When nobody
          does, it shows your away text and offers visitors to raise a ticket.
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
            <p className="text-xs text-zinc-500">
              Outside these hours visitors can see when you're back. Switch it on or off in Chat Editor, under Waiting & rating.
            </p>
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
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 text-xs text-zinc-400">
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
                <input
                  type="time"
                  value={s.start}
                  onChange={(e) => setS({ ...s, start: e.target.value })}
                  aria-label="Start time"
                  className={`${inputCls} w-full sm:w-auto min-w-0 px-2.5 sm:px-3`}
                />
                <span className="text-zinc-400">to</span>
                <input
                  type="time"
                  value={s.end}
                  onChange={(e) => setS({ ...s, end: e.target.value })}
                  aria-label="End time"
                  className={`${inputCls} w-full sm:w-auto min-w-0 px-2.5 sm:px-3`}
                />
              </div>
              <DarkSelect
                ariaLabel="Time zone"
                className="w-full sm:w-auto min-w-[180px]"
                value={String(s.tz_offset_minutes)}
                onChange={(val) => setS({ ...s, tz_offset_minutes: Number(val) })}
                options={ZONES.map((z) => ({ value: String(z.value), label: z.label }))}
              />
            </div>
          </div>
        )}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-white/[0.06]">
          <span className="text-sm text-zinc-200">
            Reply to chats within
            <span className="block text-xs text-zinc-500">
              Chats turn red in the Inbox when a customer waits longer.
            </span>
          </span>
          <DarkSelect
            ariaLabel="Reply target"
            className="w-full sm:w-auto min-w-[140px]"
            value={String(s.reply_target_min)}
            onChange={(val) => setS({ ...s, reply_target_min: Number(val) })}
            options={REPLY_TARGETS.map((m) => ({
              value: String(m),
              label: m === 0 ? 'Off' : m < 60 ? `${m} minutes` : `${m / 60} hour${m === 60 ? '' : 's'}`,
            }))}
          />
        </div>
        <div className="flex items-center justify-between gap-4 pt-3 border-t border-white/[0.06]">
          <span className="text-sm text-zinc-200">
            Auto-assign waiting chats
            <span className="block text-xs text-zinc-500">
              When a customer needs a person, give the chat to the next teammate with the Inbox open,
              in turn. Nobody online? It waits until someone is.
            </span>
          </span>
          <Switch
            checked={Boolean(s.auto_assign)}
            onChange={(v) => setS({ ...s, auto_assign: v })}
            label="Auto-assign waiting chats"
          />
        </div>
        <div className="flex items-center justify-between gap-4 pt-3 border-t border-white/[0.06]">
          <span className={`text-sm ${s.reply_target_min ? 'text-zinc-200' : 'text-zinc-500'}`}>
            Alert when a chat is overdue
            <span className="block text-xs text-zinc-500">
              {s.reply_target_min
                ? 'Bell and phone alert to the assigned teammate (or everyone, if no one is assigned) once a chat passes the reply target.'
                : 'Set a reply target above to use this.'}
            </span>
          </span>
          <Switch
            checked={Boolean(s.overdue_alert) && s.reply_target_min > 0}
            onChange={(v) => setS({ ...s, overdue_alert: v })}
            label="Alert when a chat is overdue"
            disabled={!s.reply_target_min}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            disabled={!dirty}
            onClick={() => void onSave({ ticket_settings: s }, 'hours')}
            className="apple-press w-full sm:w-auto min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full transition-colors disabled:bg-white/[0.08] disabled:text-zinc-500 disabled:hover:bg-white/[0.08] disabled:cursor-not-allowed"
          >
            Save
          </button>
          {saved && <span className="text-xs text-emerald-400">Saved</span>}
        </div>
      </div>
    </>
  );
}
