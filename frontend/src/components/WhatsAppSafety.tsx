import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ChevronDown, ShieldAlert, TrendingUp, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import type { WhatsAppState } from './WhatsAppWebCard';

/** What keeps a linked WhatsApp number from being restricted: warnings, the daily limit, why. */

const DAY_MS = 86_400_000;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function RiskWarnings({ list }: { list: WhatsAppState['warnings'] }) {
  return (
    <>
      {list.map((w) => (
        <div
          key={w.title}
          role="alert"
          className={`arrive flex items-start gap-2.5 px-3.5 py-3 rounded-2xl border ${
            w.level === 'high' ? 'bg-rose-500/[0.08] border-rose-500/25' : 'bg-amber-500/[0.08] border-amber-500/25'
          }`}
        >
          <ShieldAlert className={`w-4 h-4 shrink-0 mt-px ${w.level === 'high' ? 'text-rose-400' : 'text-amber-400'}`} />
          <div className="min-w-0">
            <div className={`text-[12.5px] font-semibold ${w.level === 'high' ? 'text-rose-300' : 'text-amber-300'}`}>{w.title}</div>
            <p className="text-[12px] text-zinc-400 leading-relaxed mt-0.5">{w.text}</p>
          </div>
        </div>
      ))}
    </>
  );
}

/** A tick box someone has to press before anything risky. */
export function RiskBox({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: string }) {
  return (
    <label className="flex items-start gap-2.5 cursor-pointer text-[12.5px] text-zinc-300 leading-relaxed">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 w-4 h-4 shrink-0 accent-emerald-500"
      />
      <span>{children}</span>
    </label>
  );
}

export function DailyLimit({ state, onChange }: { state: WhatsAppState; onChange: (s: WhatsAppState) => void }) {
  const [why, setWhy] = useState(false);
  const [open, setOpen] = useState(false);
  const { warmup, sent_today: sent, daily_limit: limit } = state;
  const last = warmup.limits.length;
  const done = warmup.day >= last;
  const pct = Math.min(100, Math.round((sent / Math.max(1, limit)) * 100));
  const linkedDays = state.linked_at_ms ? Math.floor((Date.now() - state.linked_at_ms) / DAY_MS) : 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3 text-[11px] text-zinc-500">
        <span>{linkedDays === 0 ? 'Connected today' : `Connected ${plural(linkedDays, 'day')} ago`}</span>
        <span
          className={`px-2 py-0.5 rounded-full font-medium ${done ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}
        >
          {done ? 'Fully warmed up' : `Warm-up day ${warmup.day} of ${last}`}
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-3 text-[13px] text-zinc-100">
        <span>Messages sent today</span>
        <span className="font-semibold tabular-nums">
          {sent} / {limit}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
        <div
          className={`h-full rounded-full transition-[width] duration-500 ${pct >= 100 ? 'bg-rose-500' : pct >= 80 ? 'bg-amber-400' : 'bg-emerald-500'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {!done && (
        <p className="text-[11px] text-zinc-500">
          Next limit: {warmup.limits[warmup.day]} a day, after a day with at least one message sent. Full limit of{' '}
          {warmup.limits[last - 1]} in {plural(last - warmup.day, 'active day')}.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-1.5 min-h-8 text-[12.5px] font-medium text-emerald-400 hover:text-emerald-300"
        >
          <TrendingUp className="w-3.5 h-3.5" /> Change daily limit
        </button>
        <button
          type="button"
          onClick={() => setWhy((v) => !v)}
          aria-expanded={why}
          className="inline-flex items-center gap-1.5 min-h-8 text-[12.5px] font-medium text-zinc-400 hover:text-white"
        >
          Why is there a limit?
          <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${why ? 'rotate-180' : ''}`} />
        </button>
      </div>
      <div className={`grid transition-[grid-template-rows,opacity] duration-300 ${why ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
        <div className="overflow-hidden" aria-hidden={!why}>
          <div className="space-y-2 rounded-2xl bg-white/[0.04] px-3.5 py-3 text-[12px] text-zinc-400 leading-relaxed">
            <p>
              Linking a phone like this is not WhatsApp's official way for businesses, and a number that suddenly sends a
              lot looks like spam. So a new number starts small and may send a little more after each day it is used.
            </p>
            <p>Bot answers, automations and Inbox replies all count. Messages you type on the phone don't use up the limit.</p>
            <p>Days without any message don't move the warm-up forward.</p>
            <p className="text-zinc-300">
              This lowers the risk, but nobody can promise a number is never restricted. For an important business number,
              WhatsApp's official Business API is the safe choice.
            </p>
          </div>
        </div>
      </div>
      {open && <LimitDialog state={state} onClose={() => setOpen(false)} onSaved={onChange} />}
    </div>
  );
}

function LimitDialog({
  state,
  onClose,
  onSaved,
}: {
  state: WhatsAppState;
  onClose: () => void;
  onSaved: (s: WhatsAppState) => void;
}) {
  const { warmup } = state;
  const last = warmup.limits.length;
  // Once the number has finished warming up by itself, the slider goes on above the usual limit.
  const beyond = warmup.earned_day >= last ? Math.round((warmup.own_risk_max - warmup.limits[last - 1]) / 50) : 0;
  const now = warmup.day >= last ? last + (beyond ? Math.round((state.daily_limit - warmup.limits[last - 1]) / 50) : 0) : warmup.day;
  const [step, setStep] = useState(now);
  const [accepted, setAccepted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const limitAt = (s: number) => (s <= last ? warmup.limits[s - 1] : warmup.limits[last - 1] + (s - last) * 50);
  const raising = step > now;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const r = await api('/api/whatsapp/limit', {
        method: 'POST',
        ...jsonBody({
          day: Math.min(step, last),
          ...(beyond ? { max_per_day: Math.max(limitAt(step), limitAt(last)) } : {}),
          accept_risk: accepted,
        }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) {
        setError(typeof d?.detail === 'string' ? d.detail : 'Could not save. Try again.');
        return;
      }
      onSaved(d as WhatsAppState);
      onClose();
    } catch {
      setError("Couldn't reach the server. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-end md:items-center justify-center p-1.5 md:p-4 bg-black/50 backdrop-blur-[3px] apple-backdrop"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="wa-limit-title"
        onMouseDown={(e) => e.stopPropagation()}
        className="apple-enter w-full max-w-[480px] rounded-[22px] bg-[#1c1c1f] border border-white/[0.08] shadow-2xl p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="wa-limit-title" className="text-[17px] font-semibold tracking-[-0.01em] text-white">Daily limit</h3>
            <p className="text-xs text-zinc-500 mt-0.5">Move it forward to send more sooner, or back to be more careful.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.08]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-2xl bg-white/[0.04] px-4 py-4 space-y-3">
          <div className="text-center">
            <div className="text-3xl font-semibold tracking-[-0.035em] tabular-nums text-white">{limitAt(step)}</div>
            <div className="text-xs text-zinc-500 mt-0.5">messages a day</div>
          </div>
          <input
            type="range"
            min={1}
            max={last + beyond}
            value={step}
            onChange={(e) => {
              setStep(Number(e.target.value));
              setAccepted(false);
            }}
            aria-label="Daily limit"
            aria-valuetext={`${limitAt(step)} messages a day`}
            className="w-full h-6 accent-emerald-500 cursor-pointer"
          />
          <div className="flex justify-between text-[11px] text-zinc-500">
            <span>{limitAt(1)}</span>
            <span className="text-zinc-300">{step <= last ? `Warm-up day ${step} of ${last}` : 'Above the usual limit'}</span>
            <span>{limitAt(last + beyond)}</span>
          </div>
        </div>

        {raising && (
          <div className="space-y-3 rounded-2xl bg-amber-500/[0.08] border border-amber-500/25 px-4 py-3.5">
            <p className="flex items-start gap-2 text-[12.5px] text-amber-300 leading-relaxed">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              Sending faster than the safe schedule makes it more likely that WhatsApp restricts or blocks this number.
            </p>
            <RiskBox checked={accepted} onChange={setAccepted}>
              I understand the risk to my WhatsApp number, and I accept it.
            </RiskBox>
          </div>
        )}
        {!beyond && (
          <p className="text-[11.5px] text-zinc-500">
            Up to {warmup.own_risk_max} a day opens here once the number has finished its warm-up by itself.
          </p>
        )}
        {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="text-[13px] font-medium px-3.5 py-2 rounded-full text-zinc-400 hover:text-white">
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || step === now || (raising && !accepted)}
            onClick={() => void save()}
            className="apple-press text-[13px] font-semibold px-4 py-2 rounded-full bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {saving ? 'Saving…' : raising ? 'Raise the limit' : step < now ? 'Lower the limit' : 'Save'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
