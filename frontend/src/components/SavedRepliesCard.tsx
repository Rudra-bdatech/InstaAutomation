import { useEffect, useRef, useState } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api, jsonBody } from '../api';

interface SavedReply {
  id: number;
  title: string;
  text: string;
}

const inputCls =
  'w-full bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';
const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-4 sm:p-5 space-y-4';

export function SavedRepliesCard({ projectId }: { projectId: number }) {
  const [replies, setReplies] = useState<SavedReply[]>([]);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState({ title: '', text: '' });
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    const res = await api(`/api/saved-replies?project_id=${projectId}`);
    if (res.ok) setReplies(await res.json());
  };

  useEffect(() => { void load(); }, [projectId]);

  useEffect(() => {
    if (adding || editingId !== null) titleRef.current?.focus();
  }, [adding, editingId]);

  const startAdd = () => {
    setForm({ title: '', text: '' });
    setEditingId(null);
    setAdding(true);
  };

  const startEdit = (r: SavedReply) => {
    setForm({ title: r.title, text: r.text });
    setEditingId(r.id);
    setAdding(false);
  };

  const cancel = () => { setAdding(false); setEditingId(null); };

  const save = async () => {
    if (!form.title.trim() || !form.text.trim()) return;
    setBusy(true);
    if (editingId !== null) {
      const res = await api(`/api/saved-replies/${editingId}?project_id=${projectId}`, {
        method: 'PATCH',
        ...jsonBody({ title: form.title.trim(), text: form.text.trim() }),
      });
      if (res.ok) {
        const updated: SavedReply = await res.json();
        setReplies((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        setEditingId(null);
      }
    } else {
      const res = await api(`/api/saved-replies?project_id=${projectId}`, {
        method: 'POST',
        ...jsonBody({ title: form.title.trim(), text: form.text.trim() }),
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
    <div className={card}>
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-white">Saved replies</h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            Pre-written responses agents can insert with <kbd className="px-1 py-0.5 rounded bg-white/[0.08] text-zinc-300 text-[11px]">/</kbd> in the inbox.
          </p>
        </div>
        <button
          type="button"
          onClick={startAdd}
          className="apple-press flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-white/[0.06] hover:bg-white/[0.1] text-zinc-200 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          Add reply
        </button>
      </div>

      {/* Add form */}
      {adding && (
        <ReplyForm
          form={form}
          onChange={setForm}
          onSave={save}
          onCancel={cancel}
          busy={busy}
          titleRef={titleRef}
          label="Add"
        />
      )}

      {/* Reply list */}
      {replies.length === 0 && !adding && (
        <p className="text-xs text-zinc-500 text-center py-4">
          No saved replies yet. Add one above.
        </p>
      )}

      <div className="space-y-2">
        {replies.map((r) =>
          editingId === r.id ? (
            <ReplyForm
              key={r.id}
              form={form}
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
                <div className="text-sm font-medium text-zinc-100 truncate">{r.title}</div>
                <div className="text-xs text-zinc-400 mt-0.5 line-clamp-2 leading-relaxed">{r.text}</div>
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
    </div>
  );
}

function ReplyForm({
  form,
  onChange,
  onSave,
  onCancel,
  busy,
  titleRef,
  label,
}: {
  form: { title: string; text: string };
  onChange: (f: { title: string; text: string }) => void;
  onSave: () => void;
  onCancel: () => void;
  busy: boolean;
  titleRef: React.RefObject<HTMLInputElement>;
  label: string;
}) {
  return (
    <div className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-3 space-y-2">
      <input
        ref={titleRef}
        type="text"
        placeholder="Title (e.g. Pricing info)"
        maxLength={128}
        value={form.title}
        onChange={(e) => onChange({ ...form, title: e.target.value })}
        className={inputCls}
      />
      <textarea
        placeholder="Reply text…"
        maxLength={4000}
        rows={3}
        value={form.text}
        onChange={(e) => onChange({ ...form, text: e.target.value })}
        className={`${inputCls} resize-none`}
      />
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
