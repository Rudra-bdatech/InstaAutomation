import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Pencil, Search, Trash2, X } from 'lucide-react';
import { api } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { tagDot } from './LiveInbox';
import { PopUp } from './PopUp';

interface TagUse {
  kind: 'flow' | 'rule' | 'reply' | 'view';
  /** Empty for a teammate's own view. */
  name: string;
}
interface TagRow {
  tag: string;
  count: number;
  used: TagUse[];
}

const MAX_LENGTH = 48;
const KIND = { flow: 'automation', rule: 'chatbot rule', reply: 'macro', view: 'Inbox view' };
const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'contact' : 'contacts'}`;

/** "automation “Refunds”, macro “Sorry” and 2 more" */
function uses(used: TagUse[]): string {
  const all = used.map((u) => (u.name ? `${KIND[u.kind]} “${u.name}”` : `a teammate's Inbox view`));
  if (all.length > 3) return `${all.slice(0, 2).join(', ')} and ${all.length - 2} more`;
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}` : (all[0] ?? '');
}

/** Rename a tag for everyone, merge it into another one, or delete it. */
export function ManageTags({
  open,
  onClose,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  /** `from` is now called `to`, or gone. */
  onChanged: (from: string, to: string | null) => void;
}) {
  const [tags, setTags] = useState<TagRow[] | null>(null);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState('');
  const [name, setName] = useState('');
  const [asking, setAsking] = useState<{ row: TagRow; into: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef<HTMLInputElement>(null);

  const load = () =>
    api('/api/tags')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((rows: TagRow[]) => setTags(rows))
      .catch(() => setError("Couldn't load the tags. Close this and try again."));
  useEffect(() => {
    if (!open) return;
    setTags(null);
    setQuery('');
    setEditing('');
    setError('');
    setAsking(null);
    void load();
  }, [open]);
  useEffect(() => {
    if (!open || asking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, asking, onClose]);
  useEffect(() => {
    if (editing) field.current?.select();
  }, [editing]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (tags ?? []).filter((t) => t.tag === editing || t.tag.toLowerCase().includes(q));
  }, [tags, query, editing]);

  const change = async (row: TagRow, to: string | null) => {
    setAsking(null);
    setBusy(true);
    setError('');
    try {
      const res = await api(to === null ? '/api/tags/delete' : '/api/tags/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(to === null ? { tags: [row.tag] } : { tags: [row.tag], to }),
      });
      if (!res.ok) throw new Error();
      onChanged(row.tag, to);
      setEditing('');
      await load();
    } catch {
      setError(`Couldn't change “${row.tag}”. Please try again.`);
    } finally {
      setBusy(false);
    }
  };

  const typed = name.trim();
  /** The other tag this name already belongs to, whatever its capitals. */
  const twin = (tags ?? []).find((t) => t.tag !== editing && t.tag.toLowerCase() === typed.toLowerCase());
  const save = (row: TagRow) => {
    if (!typed || busy) return;
    if (twin) setAsking({ row, into: twin.tag });
    else if (typed === row.tag) setEditing('');
    else void change(row, typed);
  };
  const others = (tags ?? []).filter((t) => t.tag !== editing);
  // While the name is untouched, every other tag; once typing, the ones like it.
  const suggested = others
    .filter((t) => typed === editing || (typed && t.tag.toLowerCase().includes(typed.toLowerCase())))
    .slice(0, 6);

  const iconButton =
    'apple-press shrink-0 w-8 h-8 max-md:w-10 max-md:h-10 rounded-full inline-flex items-center justify-center text-zinc-400 hover:bg-white/[0.08] disabled:opacity-40 transition-colors';
  // On the body: inside the page, the dimming would stop at the page's edges.
  return createPortal(
    <>
      <PopUp
        open={open}
        onClose={onClose}
        label="Manage tags"
        className="tags-card apple-enter w-full max-w-md max-h-[min(36rem,100%)] flex flex-col bg-[#141416] border border-[#262629] rounded-2xl shadow-2xl overflow-hidden"
        header={
          <div className="flex items-start gap-3 px-5 pt-1 md:pt-4 pb-3">
            <div className="flex-1 min-w-0">
              <h2 className="text-[17px] md:text-[15px] font-semibold text-white">Manage tags</h2>
              <p className="text-[12.5px] text-zinc-400 mt-0.5">A change here applies to everyone who has the tag.</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="apple-press shrink-0 w-8 h-8 rounded-full inline-flex items-center justify-center bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        }
      >
        <div className="flex flex-col min-h-0 px-3 pb-3">
          {(tags?.length ?? 0) > 7 && (
            <label className="relative block mx-2 mb-2 shrink-0">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Find a tag"
                placeholder="Find a tag"
                className="w-full h-9 rounded-full bg-white/[0.06] border border-white/[0.06] pl-8 pr-3 text-base md:text-[13px] text-white placeholder:text-zinc-500 focus:outline-none focus:border-white/[0.18]"
              />
            </label>
          )}
          {error && (
            <p role="alert" className="mx-2 mb-2 text-[12.5px] text-rose-400">
              {error}
            </p>
          )}
          <div className="min-h-0 md:overflow-y-auto overscroll-contain no-scrollbar">
            {shown.map((t) =>
              t.tag === editing ? (
                <form
                  key={t.tag}
                  onSubmit={(e) => {
                    e.preventDefault();
                    save(t);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
                    e.stopPropagation();
                    setEditing('');
                  }}
                  className="tag-edit my-1 rounded-xl bg-white/[0.05] p-3 space-y-2.5"
                >
                  <input
                    ref={field}
                    autoFocus
                    value={name}
                    maxLength={MAX_LENGTH}
                    onChange={(e) => setName(e.target.value)}
                    aria-label={`New name for ${t.tag}`}
                    enterKeyHint="done"
                    className="w-full h-9 rounded-lg bg-white/[0.06] border border-white/[0.1] px-3 text-base md:text-[13px] text-white focus:outline-none focus:border-white/[0.24]"
                  />
                  {suggested.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[12px] text-zinc-500 mr-0.5">Merge into</span>
                      {suggested.map((o) => (
                        <button
                          key={o.tag}
                          type="button"
                          disabled={busy}
                          onClick={() => setAsking({ row: t, into: o.tag })}
                          className="apple-press inline-flex items-center gap-1.5 max-w-full h-7 max-md:h-8 px-2.5 rounded-full text-[12px] bg-white/[0.07] hover:bg-white/[0.13] text-zinc-200"
                        >
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tagDot(o.tag)}`} />
                          <span className="truncate">{o.tag}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {t.used.length > 0 && (
                    <p className="text-[12px] leading-snug text-zinc-400 [overflow-wrap:anywhere]">
                      Also changes in {uses(t.used)}.
                    </p>
                  )}
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditing('')}
                      className="apple-press h-8 max-md:h-9 px-3.5 rounded-full text-xs font-medium bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy || !typed || typed === t.tag}
                      className="apple-press h-8 max-md:h-9 px-3.5 rounded-full text-xs font-medium bg-sky-500 hover:bg-sky-600 text-white disabled:opacity-40"
                    >
                      {twin ? 'Merge' : 'Rename'}
                    </button>
                  </div>
                </form>
              ) : (
                <div key={t.tag} className="flex items-center gap-2.5 rounded-xl pl-3 pr-1 min-h-[46px] max-md:min-h-[52px] hover:bg-white/[0.04] transition-colors">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${tagDot(t.tag)}`} />
                  <div className="flex-1 min-w-0 py-1.5">
                    <p className="truncate text-[13.5px] max-md:text-[15px] text-zinc-100">{t.tag}</p>
                    <p className="truncate text-[12px] text-zinc-500" title={t.used.length ? `Used by ${uses(t.used)}` : undefined}>
                      {people(t.count)}
                      {t.used.length > 0 && ` · used by ${uses(t.used)}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setEditing(t.tag);
                      setName(t.tag);
                    }}
                    aria-label={`Rename or merge ${t.tag}`}
                    title="Rename or merge"
                    className={`${iconButton} hover:text-white`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setAsking({ row: t, into: null })}
                    aria-label={`Delete ${t.tag}`}
                    title="Delete"
                    className={`${iconButton} hover:text-rose-400`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ),
            )}
            {tags && !shown.length && (
              <p className="px-3 py-6 text-center text-[13px] text-zinc-500">
                {tags.length ? 'No tag like that.' : 'No tags left. Tick contacts to add one.'}
              </p>
            )}
            {!tags && !error && <div className="h-40" aria-busy="true" />}
          </div>
        </div>
      </PopUp>
      <ConfirmDialog
        open={asking !== null}
        title={
          asking?.into ? `Merge “${asking.row.tag}” into “${asking.into}”?` : `Delete “${asking?.row.tag ?? ''}”?`
        }
        message={
          !asking
            ? ''
            : asking.into
              ? `${people(asking.row.count)} will have “${asking.into}” instead.${asking.row.used.length ? ` It also changes in ${uses(asking.row.used)}.` : ''} You can't split them again.`
              : `It is taken off ${people(asking.row.count)}. This can't be undone.${asking.row.used.length ? ` Still used by ${uses(asking.row.used)}, so check there too: the tag can come back.` : ''}`
        }
        confirmLabel={asking?.into ? 'Merge' : 'Delete'}
        destructive={!asking?.into}
        onConfirm={() => asking && void change(asking.row, asking.into)}
        onCancel={() => setAsking(null)}
      />
    </>,
    document.body,
  );
}
