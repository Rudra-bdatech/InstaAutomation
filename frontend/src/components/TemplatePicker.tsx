import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, X } from 'lucide-react';
import { api } from '../api';
import { STEPS, StepIcon, type StepType } from './FlowSteps';
import OverlayScrollbar from './OverlayScrollbar';

interface FlowTemplate {
  id: string;
  name: string;
  about: string;
  icon: StepType;
  channels: string[];
  /** What this project still has to set up for it to be useful. */
  needs: ('hours' | 'knowledge')[];
}

const NEEDS = {
  hours: 'Turn on working hours in Settings first.',
  knowledge: 'Add some answers in Knowledge first.',
};

const row =
  'w-full flex items-start gap-3 p-3 rounded-2xl text-left border border-white/[0.06] bg-white/[0.04] hover:bg-white/[0.08] disabled:opacity-50';
const tile = 'w-9 h-9 shrink-0 rounded-xl inline-flex items-center justify-center bg-white/[0.06]';

/** "New automation": start empty, or from a ready-made one that fits the open channel tab. */
export function TemplatePicker({
  channel, onPick, onClose,
}: {
  channel: string | null;
  /** Creates it. Resolves to false when that failed. */
  onPick: (template: { id: string; name: string } | null) => Promise<boolean>;
  onClose: () => void;
}) {
  const [templates, setTemplates] = useState<FlowTemplate[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let live = true;
    api('/api/flows/templates')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('templates'))))
      .then((d: FlowTemplate[]) => live && setTemplates(d))
      .catch(() => live && setError("Couldn't load the templates. You can still start empty."));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pick = async (template: FlowTemplate | null) => {
    setBusy(true);
    setError('');
    if (await onPick(template)) return; // the editor opens in place of this page
    setError("Couldn't create it. Try again.");
    setBusy(false);
  };

  const shown = (templates ?? []).filter((t) => !channel || t.channels.includes(channel));
  return createPortal(
    <div
      onClick={onClose}
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-[3px] flex items-end md:items-center justify-center p-1.5 md:p-4 apple-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="template-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[88dvh] flex flex-col rounded-[22px] bg-[#1c1c1f] border border-white/[0.08] shadow-2xl apple-enter"
      >
        <div className="flex items-start gap-2 px-5 pt-4 pb-3 shrink-0">
          <div className="flex-1 min-w-0">
            <h2 id="template-title" className="text-[17px] font-semibold tracking-[-0.01em] text-white">New automation</h2>
            <p className="text-xs text-zinc-500 mt-0.5">Start from a ready-made one and change what you like. Nothing runs until you publish.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 shrink-0 inline-flex items-center justify-center rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.08]">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto no-scrollbar px-3 md:px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <OverlayScrollbar />
          {error && <p className="pb-2 px-1 text-xs text-rose-400" role="alert">{error}</p>}
          <div className="grid md:grid-cols-2 gap-2">
            <button ref={firstRef} type="button" disabled={busy} onClick={() => void pick(null)} className={row}>
              <span className={`${tile} text-zinc-300`}><Plus className="w-[18px] h-[18px]" /></span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-white">Start empty</span>
                <span className="block text-xs text-zinc-500 mt-0.5">A trigger and one message. Build the rest yourself.</span>
              </span>
            </button>
            {shown.map((t) => (
              <button key={t.id} type="button" disabled={busy} onClick={() => void pick(t)} className={row}>
                <span className={tile}>{t.icon in STEPS && <StepIcon type={t.icon} />}</span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-white">{t.name}</span>
                  <span className="block text-xs text-zinc-500 mt-0.5">{t.about}</span>
                  {t.needs.map((n) => (
                    <span key={n} className="block text-[11px] text-amber-400 mt-1">{NEEDS[n]}</span>
                  ))}
                </span>
              </button>
            ))}
          </div>
          {!templates && !error && <p className="pt-3 px-1 text-xs text-zinc-500" role="status">Loading templates…</p>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
