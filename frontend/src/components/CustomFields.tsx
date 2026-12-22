import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Hash, List, Loader2, Pencil, Plus, ToggleLeft, Trash2, Type, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { DarkSelect } from './DarkSelect';

/* Custom fields: extra details the team records on chats and tickets (Order ID, Issue type…). */

export type FieldType = 'text' | 'number' | 'select' | 'yesno';
export type FieldValue = string | number | boolean;

export interface CustomField {
  id: string;
  label: string;
  type: FieldType;
  options: string[];
  applies_to: 'chat' | 'ticket';
}

/** The project's fields, loaded once per screen. */
export function useCustomFields(projectId?: number) {
  const [fields, setFields] = useState<CustomField[]>([]);
  const load = useCallback(async () => {
    const res = await api('/api/custom-fields');
    if (res.ok) setFields((await res.json()).fields ?? []);
  }, []);
  useEffect(() => {
    void load();
  }, [load, projectId]);
  return { fields, reload: load };
}

export function formatFieldValue(field: CustomField, value: FieldValue | undefined | null): string {
  if (value === undefined || value === null || value === '') return '';
  if (field.type === 'yesno') return value ? 'Yes' : 'No';
  return String(value);
}

/* ---------------------------------------------------------------------------------------------
   One field's editor, used in the Inbox details panel and on ticket cards. Saves on change
   (dropdowns) or when the box loses focus / Enter is pressed (text and numbers). */

export function FieldInput({
  field,
  value,
  onSave,
  compact = true,
}: {
  field: CustomField;
  value: FieldValue | undefined;
  /** Returns an error message, or null when saved. */
  onSave: (value: FieldValue | null) => Promise<string | null>;
  compact?: boolean;
}) {
  const [text, setText] = useState(value === undefined || value === null ? '' : String(value));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const savedTimer = useRef<number | null>(null);

  useEffect(() => {
    setText(value === undefined || value === null ? '' : String(value));
  }, [value]);

  const save = async (next: FieldValue | null) => {
    setBusy(true);
    setError(null);
    const err = await onSave(next);
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    setJustSaved(true);
    if (savedTimer.current) window.clearTimeout(savedTimer.current);
    savedTimer.current = window.setTimeout(() => setJustSaved(false), 1500);
  };

  const commitText = () => {
    const current = value === undefined || value === null ? '' : String(value);
    if (text.trim() === current.trim()) return;
    void save(text.trim() === '' ? null : text.trim());
  };

  const status = busy ? (
    <Loader2 className="w-3 h-3 animate-spin text-zinc-500" />
  ) : justSaved ? (
    <Check className="w-3 h-3 text-emerald-400" />
  ) : null;

  let control: React.ReactNode;
  if (field.type === 'select' || field.type === 'yesno') {
    const options =
      field.type === 'select'
        ? field.options.map((o) => ({ value: o, label: o }))
        : [
            { value: 'yes', label: 'Yes' },
            { value: 'no', label: 'No' },
          ];
    const current =
      value === undefined || value === null ? '' : field.type === 'yesno' ? (value ? 'yes' : 'no') : String(value);
    control = (
      <DarkSelect
        ariaLabel={field.label}
        align="right"
        className={compact ? 'min-w-[120px] max-w-[160px]' : 'w-full'}
        value={current}
        placeholder="Not set"
        onChange={(v) => void save(v === '' ? null : field.type === 'yesno' ? v === 'yes' : v)}
        options={[{ value: '', label: 'Not set' }, ...options]}
      />
    );
  } else {
    control = (
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setText(value === undefined || value === null ? '' : String(value));
            (e.target as HTMLInputElement).blur();
          }
        }}
        inputMode={field.type === 'number' ? 'decimal' : undefined}
        placeholder={field.type === 'number' ? '0' : 'Add…'}
        maxLength={300}
        aria-label={field.label}
        className={`${compact ? 'w-[150px]' : 'w-full'} text-right bg-transparent border border-transparent hover:border-white/[0.08] focus:border-white/[0.2] focus:bg-black/20 rounded-lg px-2 py-1 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none`}
      />
    );
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-zinc-400 flex items-center gap-1.5 min-w-0">
          <span className="truncate">{field.label}</span>
          {status}
        </span>
        {control}
      </div>
      {error && <div className="text-[11px] text-rose-300 text-right">{error}</div>}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
   Settings card: admins create, edit, reorder and delete the project's fields. */

const TYPE_INFO: Record<FieldType, { label: string; hint: string; icon: React.ReactNode }> = {
  text: { label: 'Text', hint: 'Any short text, e.g. an order ID', icon: <Type className="w-3.5 h-3.5" /> },
  number: { label: 'Number', hint: 'e.g. order amount', icon: <Hash className="w-3.5 h-3.5" /> },
  select: { label: 'Dropdown', hint: 'Pick one of your choices', icon: <List className="w-3.5 h-3.5" /> },
  yesno: { label: 'Yes / No', hint: 'e.g. priority customer', icon: <ToggleLeft className="w-3.5 h-3.5" /> },
};

interface Draft {
  index: number | null; // null: a new field
  label: string;
  type: FieldType;
  optionsText: string;
  applies_to: 'chat' | 'ticket';
}

const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';
const chip = (on: boolean) =>
  `inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border transition-colors ${
    on
      ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
      : 'bg-transparent border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
  }`;

export function CustomFieldsCard() {
  const [fields, setFields] = useState<CustomField[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const lastDraftRef = useRef<Draft | null>(null);
  if (draft) lastDraftRef.current = draft;
  const activeDraft = draft ?? lastDraftRef.current;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const formWrapRef = useRef<HTMLDivElement | null>(null);
  const formOpen = draft !== null;
  const formIndex = draft?.index ?? null;

  // The form opens below the fold near the bottom of Settings: once it has slid open,
  // scroll just enough that all of it (with Cancel / Add field) is on screen.
  useEffect(() => {
    if (!formOpen) return;
    const t = window.setTimeout(() => {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      formWrapRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
    }, 320);
    return () => window.clearTimeout(t);
  }, [formOpen, formIndex]);

  useEffect(() => {
    void (async () => {
      const res = await api('/api/custom-fields');
      setFields(res.ok ? (await res.json()).fields ?? [] : []);
    })();
  }, []);

  const save = async (next: CustomField[]): Promise<boolean> => {
    setSaving(true);
    setError(null);
    const res = await api('/api/custom-fields', { method: 'PUT', ...jsonBody({ fields: next }) });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Couldn’t save the fields. Try again.');
      return false;
    }
    setFields((await res.json()).fields);
    return true;
  };

  const saveDraft = async () => {
    if (!draft || !fields) return;
    const options = draft.optionsText
      .split('\n')
      .map((o) => o.trim())
      .filter(Boolean);
    const field: CustomField = {
      id: draft.index === null ? '' : fields[draft.index].id,
      label: draft.label.trim(),
      type: draft.type,
      options: draft.type === 'select' ? options : [],
      applies_to: draft.applies_to,
    };
    const next = draft.index === null ? [...fields, field] : fields.map((f, i) => (i === draft.index ? field : f));
    if (await save(next)) setDraft(null);
  };

  const move = (i: number, by: -1 | 1) => {
    if (!fields) return;
    // Swap with the nearest field in the same group (chats or tickets).
    let j = i + by;
    while (j >= 0 && j < fields.length && fields[j].applies_to !== fields[i].applies_to) j += by;
    if (j < 0 || j >= fields.length) return;
    const next = [...fields];
    [next[i], next[j]] = [next[j], next[i]];
    void save(next);
  };

  const remove = async (i: number) => {
    if (!fields) return;
    if (await save(fields.filter((_, k) => k !== i))) setConfirmDelete(null);
  };

  const typeChanged = draft && draft.index !== null && fields && fields[draft.index].type !== draft.type;

  const group = (applies: 'chat' | 'ticket') =>
    (fields ?? []).map((f, i) => ({ f, i })).filter(({ f }) => f.applies_to === applies);

  if (fields === null) {
    return (
      <div className="flex justify-center py-6">
        <Loader2 className="w-4 h-4 animate-spin text-zinc-500" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg flex justify-between gap-3">
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {fields.length === 0 && !draft && (
        <p className="text-xs text-zinc-400 leading-relaxed">
          Optional: track structured details like <span className="text-zinc-200">Order ID</span>,{' '}
          <span className="text-zinc-200">Issue type</span>, or <span className="text-zinc-200">Priority customer</span>{' '}
          so your team has context at a glance. Once added, fill them in from the Inbox{' '}
          <span className="text-zinc-200">Details → Information</span> panel (or on tickets) to filter Inbox views,
          spot trends in Reports, and include them in CSV exports.
        </p>
      )}

      {(['chat', 'ticket'] as const).map((applies) => {
        const rows = group(applies);
        if (!rows.length) return null;
        return (
          <div key={applies} className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              {applies === 'chat' ? 'On chats' : 'On tickets'}
            </div>
            <ul className="space-y-1.5">
              {rows.map(({ f, i }) => (
                <li key={f.id} className="flex items-center gap-2 rounded-xl bg-black/20 border border-white/[0.06] px-3 py-2">
                  <span className="text-zinc-500 shrink-0">{TYPE_INFO[f.type].icon}</span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm text-zinc-100 truncate">{f.label}</span>
                    <span className="block text-[11px] text-zinc-500 truncate">
                      {TYPE_INFO[f.type].label}
                      {f.type === 'select' && ` · ${f.options.join(', ')}`}
                    </span>
                  </span>
                  {confirmDelete === i ? (
                    <span className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void remove(i)}
                        disabled={saving}
                        className="text-xs px-3 py-1.5 rounded-full bg-rose-500 hover:bg-rose-600 text-white disabled:opacity-50"
                      >
                        Delete
                      </button>
                      <button type="button" onClick={() => setConfirmDelete(null)} className="text-xs text-zinc-400 hover:text-white px-1">
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <span className="flex items-center shrink-0">
                      <button type="button" aria-label="Move up" onClick={() => move(i, -1)} disabled={saving} className="p-1.5 rounded-full text-zinc-500 hover:text-white hover:bg-white/[0.07]">
                        <ChevronUp className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" aria-label="Move down" onClick={() => move(i, 1)} disabled={saving} className="p-1.5 rounded-full text-zinc-500 hover:text-white hover:bg-white/[0.07]">
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Edit ${f.label}`}
                        onClick={() =>
                          setDraft({ index: i, label: f.label, type: f.type, optionsText: f.options.join('\n'), applies_to: f.applies_to })
                        }
                        className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${f.label}`}
                        onClick={() => setConfirmDelete(i)}
                        className="p-1.5 rounded-full text-zinc-400 hover:text-rose-300 hover:bg-white/[0.07]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {confirmDelete !== null && (
        <p className="text-[11px] text-zinc-500">Deleting a field hides it and its saved answers everywhere.</p>
      )}

      <div
        ref={formWrapRef}
        aria-hidden={!draft}
        style={{ scrollMarginBottom: 24, transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
        className={`!mt-0 grid transition-[grid-template-rows,opacity,padding-top] duration-300 motion-reduce:transition-none ${
          draft ? 'grid-rows-[1fr] opacity-100 pt-4' : 'grid-rows-[0fr] opacity-0 pt-0 pointer-events-none'
        }`}
      >
        <div className="overflow-hidden min-h-0">
          {activeDraft && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void saveDraft();
              }}
              className="space-y-4 border-t border-white/[0.06] pt-4 first:border-t-0 first:pt-0"
            >
              <div className="text-sm font-medium text-white">{activeDraft.index === null ? 'New field' : 'Edit field'}</div>
              <div className="space-y-1.5">
                <label className="text-[11px] font-medium uppercase tracking-wider text-zinc-500" htmlFor="cf-label">
                  Name
                </label>
                <input
                  id="cf-label"
                  value={activeDraft.label}
                  onChange={(e) => draft && setDraft({ ...draft, label: e.target.value })}
                  maxLength={40}
                  placeholder="e.g. Order ID"
                  className={inputCls}
                />
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Used on</div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => draft && setDraft({ ...draft, applies_to: 'chat' })} className={chip(activeDraft.applies_to === 'chat')}>
                    Chats
                  </button>
                  <button type="button" onClick={() => draft && setDraft({ ...draft, applies_to: 'ticket' })} className={chip(activeDraft.applies_to === 'ticket')}>
                    Tickets
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Type</div>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(TYPE_INFO) as FieldType[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => draft && setDraft({ ...draft, type: t })}
                      className={`text-left rounded-xl border px-3 py-2 transition-colors ${
                        activeDraft.type === t ? 'bg-sky-500/10 border-sky-400/40' : 'border-white/[0.08] hover:bg-white/[0.04]'
                      }`}
                    >
                      <span className={`flex items-center gap-1.5 text-sm ${activeDraft.type === t ? 'text-sky-200' : 'text-zinc-200'}`}>
                        {TYPE_INFO[t].icon}
                        {TYPE_INFO[t].label}
                      </span>
                      <span className="block text-[11px] text-zinc-500 mt-0.5">{TYPE_INFO[t].hint}</span>
                    </button>
                  ))}
                </div>
                {typeChanged && (
                  <p className="text-[11px] text-amber-300/90">Changing the type clears this field’s saved answers.</p>
                )}
              </div>
              <div
                aria-hidden={activeDraft.type !== 'select'}
                style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
                className={`!mt-0 grid transition-[grid-template-rows,opacity,padding-top] duration-300 motion-reduce:transition-none ${
                  activeDraft.type === 'select' ? 'grid-rows-[1fr] opacity-100 pt-4' : 'grid-rows-[0fr] opacity-0 pt-0 pointer-events-none'
                }`}
              >
                <div className="overflow-hidden min-h-0 space-y-1.5">
                  <label className="text-[11px] font-medium uppercase tracking-wider text-zinc-500" htmlFor="cf-options">
                    Choices, one per line
                  </label>
                  <textarea
                    id="cf-options"
                    value={activeDraft.optionsText}
                    onChange={(e) => draft && setDraft({ ...draft, optionsText: e.target.value })}
                    rows={4}
                    placeholder={'Delivery\nRefund\nDamaged item'}
                    className={`${inputCls} resize-y leading-relaxed`}
                  />
                </div>
              </div>
              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  className="min-h-[44px] md:min-h-0 text-sm text-zinc-300 hover:text-white px-4 py-2 rounded-full border border-white/[0.1] hover:bg-white/[0.06]"
                >
                  Cancel
                </button>
                <button
                  disabled={saving || !activeDraft.label.trim()}
                  className="apple-press min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full disabled:opacity-50"
                >
                  {saving ? 'Saving…' : activeDraft.index === null ? 'Add field' : 'Save'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
      {!draft && fields.length < 20 && (
        <button
          type="button"
          onClick={() => setDraft({ index: null, label: '', type: 'text', optionsText: '', applies_to: 'chat' })}
          className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 text-sm text-zinc-200 px-4 py-2 rounded-full border border-white/[0.1] hover:bg-white/[0.06]"
        >
          <Plus className="w-4 h-4" /> Add field
        </button>
      )}
    </div>
  );
}
