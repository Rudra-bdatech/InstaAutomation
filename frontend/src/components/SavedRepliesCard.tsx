import { useEffect, useRef, useState } from 'react';
import { DarkSelect } from './DarkSelect';
import { Check, Pencil, Plus, Tag, Trash2, UserCheck, X, Zap } from 'lucide-react';
import { api, jsonBody } from '../api';
import { EmptyState } from './EmptyState';
import { useRevealScroll } from './revealScroll';

type MacroStatus = 'open' | 'closed' | 'snoozed_1h' | 'snoozed_24h';

interface SavedReply {
  id: number;
  title: string;
  text: string;
  add_tags: string[];
  assign_to: string | null;
  set_status: MacroStatus | null;
  auto_send: boolean;
}

interface ReplyFormState {
  title: string;
  text: string;
  tagsText: string;
  assign_to: string; // '__keep__' | '__me__' | '__unassign__' | username
  set_status: string; // '' | MacroStatus
  auto_send: boolean;
}

const EMPTY_FORM: ReplyFormState = {
  title: '',
  text: '',
  tagsText: '',
  assign_to: '__keep__',
  set_status: '',
  auto_send: false,
};

const STATUS_LABELS: Record<MacroStatus, string> = {
  open: 'Reopen',
  closed: 'Close',
  snoozed_1h: 'Snooze 1h',
  snoozed_24h: 'Snooze 24h',
};

const inputCls =
  'w-full bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';

export function SavedRepliesCard({ projectId }: { projectId: number }) {
  const [replies, setReplies] = useState<SavedReply[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [team, setTeam] = useState<{ username: string; display_name: string }[]>([]);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<ReplyFormState>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const addWrapRef = useRef<HTMLDivElement | null>(null);
  useRevealScroll(adding, null, rootRef, addWrapRef);

  const load = async () => {
    const res = await api(`/api/saved-replies?project_id=${projectId}`);
    if (!res.ok) return;
    setReplies(await res.json());
    setLoaded(true);
  };

  useEffect(() => {
    void load();
    void api('/api/inbox/team')
      .then((r) => (r.ok ? r.json() : []))
      .then((list: { username: string; display_name: string }[]) => setTeam(list))
      .catch(() => {});
  }, [projectId]);

  useEffect(() => {
    // preventScroll: the glide above brings the form into view smoothly, without a jump.
    if (adding || editingId !== null) titleRef.current?.focus({ preventScroll: true });
  }, [adding, editingId]);

  const startAdd = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
    setAdding(true);
  };

  const startEdit = (r: SavedReply) => {
    setForm({
      title: r.title,
      text: r.text,
      tagsText: (r.add_tags || []).join(', '),
      assign_to: r.assign_to === null ? '__keep__' : r.assign_to === '' ? '__unassign__' : r.assign_to,
      set_status: r.set_status || '',
      auto_send: Boolean(r.auto_send),
    });
    setEditingId(r.id);
    setAdding(false);
  };

  const cancel = () => { setAdding(false); setEditingId(null); };

  const save = async () => {
    if (!form.title.trim() || !form.text.trim()) return;
    setBusy(true);
    const parsedTags = form.tagsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const payload = {
      title: form.title.trim(),
      text: form.text.trim(),
      add_tags: parsedTags.length > 0 ? parsedTags : [],
      assign_to:
        form.assign_to === '__keep__'
          ? null
          : form.assign_to === '__unassign__'
            ? ''
            : form.assign_to,
      set_status: (form.set_status || null) as MacroStatus | null,
      auto_send: form.auto_send,
    };
    if (editingId !== null) {
      const res = await api(`/api/saved-replies/${editingId}?project_id=${projectId}`, {
        method: 'PATCH',
        ...jsonBody(payload),
      });
      if (res.ok) {
        const updated: SavedReply = await res.json();
        setReplies((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        setEditingId(null);
      }
    } else {
      const res = await api(`/api/saved-replies?project_id=${projectId}`, {
        method: 'POST',
        ...jsonBody(payload),
      });
      if (res.ok) {
        const created: SavedReply = await res.json();
        setReplies((prev) => [...prev, created].sort((a, b) => a.title.localeCompare(b.title)));
        setAdding(false);
      }
    }
    setBusy(false);
  };

  const remove = async (id: number) => {
    await api(`/api/saved-replies/${id}?project_id=${projectId}`, { method: 'DELETE' });
    setReplies((prev) => prev.filter((r) => r.id !== id));
    setConfirmDelete(null);
  };

  return (
    <div ref={rootRef} className="space-y-4">
      {/* Reply list */}
      {loaded && replies.length === 0 && (
        <div
          aria-hidden={adding}
          style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
          className={`grid transition-[grid-template-rows,opacity,margin] duration-300 motion-reduce:transition-none ${
            adding ? 'grid-rows-[0fr] opacity-0 invisible -mb-4' : 'grid-rows-[1fr] opacity-100'
          }`}
        >
          <div className="overflow-hidden min-h-0">
            <EmptyState
              small
              icon={Zap}
              title="No saved replies yet"
              text="Keep the answers you type often here, and send them in the Inbox with two clicks."
              action={{ label: 'Add reply', onClick: startAdd }}
            />
          </div>
        </div>
      )}

      {/* Add form */}
      <div
        ref={addWrapRef}
        aria-hidden={!adding}
        style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
        className={`!mt-0 grid transition-[grid-template-rows,opacity,padding-top] duration-300 motion-reduce:transition-none ${
          adding ? 'grid-rows-[1fr] opacity-100 pt-2' : 'grid-rows-[0fr] opacity-0 pt-0 pointer-events-none'
        }`}
      >
        <div className="overflow-hidden min-h-0">
          <ReplyForm
            form={form}
            team={team}
            onChange={setForm}
            onSave={save}
            onCancel={cancel}
            busy={busy}
            titleRef={titleRef}
            label="Add"
            flat
          />
        </div>
      </div>

      <div className="space-y-2">
        {replies.map((r) =>
          editingId === r.id ? (
            <ReplyForm
              key={r.id}
              form={form}
              team={team}
              onChange={setForm}
              onSave={save}
              onCancel={cancel}
              busy={busy}
              titleRef={titleRef}
              label="Save"
            />
          ) : (
            <div
              key={r.id}
              className="group flex items-start gap-3 rounded-xl px-3 py-2.5 bg-white/[0.03] border border-white/[0.05] hover:bg-white/[0.05] transition-colors"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-zinc-100 truncate">{r.title}</span>
                  {r.auto_send && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-emerald-500/15 border border-emerald-500/25 text-[10px] font-medium text-emerald-300">
                      <Zap className="w-2.5 h-2.5" /> 1-click
                    </span>
                  )}
                </div>
                <div className="text-xs text-zinc-400 mt-0.5 line-clamp-2 leading-relaxed">{r.text}</div>
                {((r.add_tags && r.add_tags.length > 0) || r.assign_to !== null || r.set_status) && (
                  <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
                    {r.add_tags?.map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-white/[0.05] border border-white/[0.08] text-[10px] text-zinc-300"
                      >
                        <Tag className="w-2.5 h-2.5 text-sky-400" /> {t}
                      </span>
                    ))}
                    {r.assign_to !== null && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-white/[0.05] border border-white/[0.08] text-[10px] text-zinc-300">
                        <UserCheck className="w-2.5 h-2.5 text-violet-400" />
                        {r.assign_to === ''
                          ? 'Unassign'
                          : r.assign_to === '__me__'
                            ? 'Assign to me'
                            : `@${r.assign_to}`}
                      </span>
                    )}
                    {r.set_status && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-white/[0.05] border border-white/[0.08] text-[10px] text-amber-300">
                        {STATUS_LABELS[r.set_status]}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                <button
                  type="button"
                  onClick={() => startEdit(r)}
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.08]"
                  title="Edit"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                {confirmDelete === r.id ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void remove(r.id)}
                      className="px-2 py-1 rounded-lg text-[11px] font-medium bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(null)}
                      className="w-6 h-6 rounded-lg flex items-center justify-center text-zinc-500 hover:text-zinc-300"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(r.id)}
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-400 hover:text-rose-300 hover:bg-white/[0.08]"
                    title="Delete"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )
        )}
      </div>

      {!adding && !(loaded && replies.length === 0) && (
        <button
          type="button"
          onClick={startAdd}
          className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 text-sm text-zinc-200 px-4 py-2 rounded-full border border-white/[0.1] hover:bg-white/[0.06]"
        >
          <Plus className="w-4 h-4" /> Add reply
        </button>
      )}
    </div>
  );
}

function ReplyForm({
  form,
  team,
  onChange,
  onSave,
  onCancel,
  busy,
  titleRef,
  label,
  flat = false,
}: {
  form: ReplyFormState;
  team: { username: string; display_name: string }[];
  onChange: (f: ReplyFormState) => void;
  onSave: () => void;
  onCancel: () => void;
  busy: boolean;
  titleRef: React.RefObject<HTMLInputElement>;
  label: string;
  /** The add form sits straight in the card; editing a reply keeps the boxed look of the list. */
  flat?: boolean;
}) {
  return (
    <div className={flat ? 'space-y-2.5' : 'space-y-2.5 rounded-xl p-3 bg-white/[0.02] border border-white/[0.07]'}>
      <input
        ref={titleRef}
        type="text"
        placeholder="Title (e.g. Refund approved)"
        maxLength={128}
        value={form.title}
        onChange={(e) => onChange({ ...form, title: e.target.value })}
        className={inputCls}
      />
      <textarea
        placeholder="Reply text… (supports {{first_name}}, {{name}}, {{email}})"
        maxLength={4000}
        rows={3}
        value={form.text}
        onChange={(e) => onChange({ ...form, text: e.target.value })}
        className={`${inputCls} resize-none`}
      />
      <div className="pt-1 border-t border-white/[0.06] space-y-2">
        <div className="text-[11px] font-medium text-zinc-400">Macro actions (optional)</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input
            type="text"
            placeholder="Add tags (comma-separated)"
            value={form.tagsText}
            onChange={(e) => onChange({ ...form, tagsText: e.target.value })}
            className={inputCls}
          />
          <DarkSelect
            size="md"
            ariaLabel="Assign"
            value={form.assign_to}
            onChange={(v) => onChange({ ...form, assign_to: v })}
            options={[
              { value: '__keep__', label: "Assign: Don't change" },
              { value: '__me__', label: 'Assign to me' },
              { value: '__unassign__', label: 'Unassign' },
              ...team.map((m) => ({
                value: m.username,
                label: `Assign: ${m.display_name} (@${m.username})`,
              })),
            ]}
          />
          <DarkSelect
            size="md"
            ariaLabel="Status"
            value={form.set_status}
            onChange={(v) => onChange({ ...form, set_status: v })}
            options={[
              { value: '', label: "Status: Don't change" },
              { value: 'closed', label: 'Close conversation' },
              { value: 'snoozed_1h', label: 'Snooze 1 hour' },
              { value: 'snoozed_24h', label: 'Snooze 24 hours' },
              { value: 'open', label: 'Reopen conversation' },
            ]}
          />
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none pt-0.5">
          <input
            type="checkbox"
            checked={form.auto_send}
            onChange={(e) => onChange({ ...form, auto_send: e.target.checked })}
            className="accent-emerald-400"
          />
          <span>Send reply and run actions immediately (1-click macro)</span>
        </label>
      </div>
      <div className="flex gap-2 justify-end">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 rounded-xl text-xs text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06]"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={!form.title.trim() || !form.text.trim() || busy}
          className="apple-press flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-50"
        >
          <Check className="w-3.5 h-3.5" />
          {label}
        </button>
      </div>
    </div>
  );
}
