import { useCallback, useEffect, useState } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { api, jsonBody, type ProjectSummary } from '../api';

interface TeamMember {
  id: number;
  username: string;
  display_name: string;
  is_active: boolean;
  project_ids: number[];
}

const card = 'bg-[#1c1c1f] border border-[#262629] rounded-xl p-4 space-y-3';
const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500';
const primaryBtn =
  'inline-flex items-center gap-2 min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg disabled:opacity-50';
const iconBtn = 'p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-[#262629]';

export function TeamPage({ projects }: { projects: ProjectSummary[] }) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | 'new' | null>(null);

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [selectedProjects, setSelectedProjects] = useState<number[]>([]);

  const load = useCallback(async () => {
    const res = await api('/api/team');
    if (res.ok) setMembers(await res.json());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openNew = () => {
    setError(null);
    setEditing('new');
    setUsername('');
    setDisplayName('');
    setPassword('');
    setIsActive(true);
    setSelectedProjects(projects[0] ? [projects[0].id] : []);
  };

  const openEdit = (m: TeamMember) => {
    setError(null);
    setEditing(m.id);
    setUsername(m.username);
    setDisplayName(m.display_name);
    setPassword('');
    setIsActive(m.is_active);
    setSelectedProjects(m.project_ids);
  };

  const toggleProject = (pid: number) => {
    setSelectedProjects((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid],
    );
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const res =
      editing === 'new'
        ? await api('/api/team', {
            method: 'POST',
            ...jsonBody({
              username: username.trim(),
              display_name: displayName.trim(),
              password,
              project_ids: selectedProjects,
            }),
          })
        : await api(`/api/team/${editing}`, {
            method: 'PATCH',
            ...jsonBody({
              display_name: displayName.trim(),
              ...(password ? { password } : {}),
              is_active: isActive,
              project_ids: selectedProjects,
            }),
          });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Could not save teammate');
      return;
    }
    setEditing(null);
    await load();
  };

  const remove = async (m: TeamMember) => {
    if (!window.confirm(`Remove teammate "${m.display_name}" (@${m.username})?`)) return;
    await api(`/api/team/${m.id}`, { method: 'DELETE' });
    await load();
  };

  const projectNames = (ids: number[]) =>
    ids
      .map((id) => projects.find((p) => p.id === id)?.name)
      .filter((n): n is string => Boolean(n));

  return (
    <div className="max-w-2xl space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg md:text-xl font-bold text-white">Team</h2>
          <p className="text-xs text-zinc-400 mt-1">
            Teammates log into the same console and only see the Live Inbox for their assigned projects.
          </p>
        </div>
        {editing === null && (
          <button onClick={openNew} className={primaryBtn}>
            <Plus className="w-4 h-4" /> Add teammate
          </button>
        )}
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg flex justify-between gap-3">
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {editing !== null && (
        <form onSubmit={save} className={card}>
          <div className="text-sm font-medium text-white">
            {editing === 'new' ? 'New teammate' : `Edit @${username}`}
          </div>
          {editing === 'new' && (
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Username (for login, e.g. priya)"
              minLength={2}
              maxLength={64}
              required
              className={inputCls}
            />
          )}
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Full name (e.g. Priya Sharma)"
            maxLength={128}
            required
            className={inputCls}
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={
              editing === 'new' ? 'Password (min 6 characters)' : 'New password (leave blank to keep)'
            }
            minLength={editing === 'new' ? 6 : undefined}
            required={editing === 'new'}
            className={inputCls}
          />
          <div>
            <div className="text-xs text-zinc-400 mb-2">Assigned projects (Inbox access)</div>
            <div className="flex flex-wrap gap-2">
              {projects.map((p) => {
                const checked = selectedProjects.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggleProject(p.id)}
                    className={`text-xs px-3 py-1.5 rounded-lg border transition-colors ${
                      checked
                        ? 'bg-white text-[#0a0a0a] border-white font-medium'
                        : 'bg-[#141416] text-zinc-300 border-[#262629] hover:border-zinc-500'
                    }`}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
          </div>
          {editing !== 'new' && (
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="accent-white"
              />
              Account active
            </label>
          )}
          <div className="flex gap-2 pt-1">
            <button className={primaryBtn}>Save</button>
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="text-xs px-3 py-2 rounded-lg text-zinc-300 hover:bg-[#262629]"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="divide-y divide-[#262629] bg-[#1c1c1f] border border-[#262629] rounded-xl">
        {members.map((m) => {
          const assigned = projectNames(m.project_ids);
          return (
            <div key={m.id} className="p-4 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-white">{m.display_name}</span>
                  <span className="text-xs text-zinc-400 font-mono">@{m.username}</span>
                  {!m.is_active && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-950/60 text-rose-300 border border-rose-900/50">
                      Disabled
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {assigned.length > 0 ? (
                    assigned.map((name) => (
                      <span
                        key={name}
                        className="text-[11px] px-2 py-0.5 rounded-full bg-[#141416] border border-[#262629] text-zinc-300"
                      >
                        {name}
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-zinc-500">No projects assigned</span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button aria-label="Edit" title="Edit" onClick={() => openEdit(m)} className={iconBtn}>
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  aria-label="Delete"
                  title="Delete"
                  onClick={() => remove(m)}
                  className={`${iconBtn} hover:text-rose-400`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
        })}
        {members.length === 0 && (
          <div className="p-6 text-center text-xs text-zinc-500">
            No teammates yet. Click “Add teammate” to give someone Inbox-only access to specific projects.
          </div>
        )}
      </div>
    </div>
  );
}
