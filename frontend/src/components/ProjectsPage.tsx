import { useState } from 'react';
import { Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { api, jsonBody, type ProjectSummary } from '../api';

export function ProjectsPage({
  projects,
  currentId,
  onSelect,
  onChanged,
}: {
  projects: ProjectSummary[];
  currentId: number | null;
  onSelect: (id: number) => void;
  onChanged: () => Promise<void>;
}) {
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const call = async (path: string, init: RequestInit) => {
    setError(null);
    const res = await api(path, init);
    if (!res.ok) {
      setError((await res.json().catch(() => null))?.detail ?? 'Something went wrong');
      return null;
    }
    return res;
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const res = await call('/api/projects', { method: 'POST', ...jsonBody({ name: newName.trim() }) });
    if (res) {
      const created: ProjectSummary = await res.json();
      setNewName('');
      await onChanged();
      onSelect(created.id);
    }
  };

  const rename = async (id: number) => {
    if (editName.trim() && (await call(`/api/projects/${id}`, { method: 'PATCH', ...jsonBody({ name: editName.trim() }) }))) {
      await onChanged();
    }
    setEditingId(null);
  };

  const remove = async (p: ProjectSummary) => {
    if (!window.confirm(`Delete project "${p.name}"? Its contacts, messages and automations are deleted too. This can't be undone.`)) return;
    if (await call(`/api/projects/${p.id}`, { method: 'DELETE' })) await onChanged();
  };

  return (
    <div className="max-w-2xl space-y-4">
      <div>
        <h2 className="text-lg md:text-xl font-bold text-white">Projects</h2>
        <p className="text-xs text-zinc-400 mt-1">
          Each project is one brand or client, with its own Instagram account, automations, inbox and chatbot.
        </p>
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg">{error}</div>
      )}

      <form onSubmit={create} className="flex gap-2">
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New project name"
          maxLength={128}
          className="flex-1 min-w-0 min-h-[44px] md:min-h-0 bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500"
        />
        <button className="flex items-center gap-2 min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-xs px-3.5 py-2 rounded-lg shrink-0">
          <Plus className="w-4 h-4" /> Create
        </button>
      </form>

      <div className="grid gap-3">
        {projects.map((p) => (
          <div
            key={p.id}
            className={`bg-[#1c1c1f] border rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
              p.id === currentId ? 'border-zinc-500' : 'border-[#262629]'
            }`}
          >
            <div className="min-w-0">
              {editingId === p.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    rename(p.id);
                  }}
                  className="flex gap-2"
                >
                  <input
                    autoFocus
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    maxLength={128}
                    className="min-w-0 bg-[#141416] border border-[#262629] rounded-lg px-2 py-1 text-sm text-white"
                  />
                  <button aria-label="Save name" className="p-1.5 text-emerald-400 hover:bg-[#262629] rounded-lg">
                    <Check className="w-4 h-4" />
                  </button>
                </form>
              ) : (
                <div className="font-semibold text-sm text-white truncate">{p.name}</div>
              )}
              <div className="text-xs mt-0.5">
                {p.ig_connected ? (
                  <span className="text-emerald-400">Instagram connected{p.ig_handle ? ` · @${p.ig_handle}` : ''}</span>
                ) : (
                  <span className="text-amber-400">Instagram not connected</span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {p.id === currentId ? (
                <span className="text-xs text-zinc-400 px-2">Current</span>
              ) : (
                <button
                  onClick={() => onSelect(p.id)}
                  className="min-h-[36px] text-xs px-3 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white font-medium border border-zinc-700"
                >
                  Open
                </button>
              )}
              <button
                aria-label={`Rename ${p.name}`}
                title="Rename"
                onClick={() => {
                  setEditingId(p.id);
                  setEditName(p.name);
                }}
                className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-[#262629]"
              >
                <Pencil className="w-4 h-4" />
              </button>
              <button
                aria-label={`Delete ${p.name}`}
                title="Delete"
                disabled={projects.length <= 1}
                onClick={() => remove(p)}
                className="p-2 rounded-lg text-zinc-400 hover:text-rose-400 hover:bg-rose-950/40 disabled:opacity-30 disabled:pointer-events-none"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
