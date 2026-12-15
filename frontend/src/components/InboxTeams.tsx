import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, Pencil, Plus, Trash2, UsersRound, X } from 'lucide-react';
import { api, jsonBody } from '../api';

/* Teams: named groups of teammates (Billing, Delivery…) that chats can be given to. */

export interface InboxTeam {
  id: number;
  name: string;
  members: string[];
  /** The signed-in person is in this team. */
  mine: boolean;
}

/** The project's teams, loaded once per screen. */
export function useInboxTeams(projectId?: number) {
  const [teams, setTeams] = useState<InboxTeam[]>([]);
  const load = useCallback(async () => {
    const res = await api('/api/inbox/teams');
    if (res.ok) setTeams(await res.json());
  }, []);
  useEffect(() => {
    void load();
  }, [load, projectId]);
  return { teams, reload: load };
}

interface Person {
  username: string;
  display_name: string;
}

interface Draft {
  id: number | null;
  name: string;
  members: string[];
}

const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';

/** Settings card: admins create, edit and delete the project's teams. */
export function InboxTeamsCard() {
  const [teams, setTeams] = useState<InboxTeam[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);

  const load = useCallback(async () => {
    const [t, p] = await Promise.all([api('/api/inbox/teams'), api('/api/inbox/team')]);
    setTeams(t.ok ? await t.json() : []);
    if (p.ok) setPeople(await p.json());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const nameOf = (u: string) => people.find((p) => p.username === u)?.display_name ?? u;

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    const body = { name: draft.name.trim(), members: draft.members };
    const res =
      draft.id === null
        ? await api('/api/inbox/teams', { method: 'POST', ...jsonBody(body) })
        : await api(`/api/inbox/teams/${draft.id}`, { method: 'PATCH', ...jsonBody(body) });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Couldn’t save the team. Try again.');
      return;
    }
    setDraft(null);
    await load();
  };

  const remove = async (id: number) => {
    setSaving(true);
    setError(null);
    const res = await api(`/api/inbox/teams/${id}`, { method: 'DELETE' });
    setSaving(false);
    if (!res.ok) {
      setError('Couldn’t delete the team. Try again.');
      return;
    }
    setConfirmDelete(null);
    await load();
  };

  const toggleMember = (u: string) => {
    if (!draft) return;
    setDraft({
      ...draft,
      members: draft.members.includes(u) ? draft.members.filter((m) => m !== u) : [...draft.members, u],
    });
  };

  if (teams === null) {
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

      {teams.length === 0 && !draft && (
        <p className="text-xs text-zinc-400 leading-relaxed">
          Group your teammates by the work they do, like <span className="text-zinc-200">Billing</span> or{' '}
          <span className="text-zinc-200">Delivery</span>. A chat can then be given to a whole team: everyone in it sees
          the chat in their team’s Inbox folder and gets a notification.
        </p>
      )}

      {teams.length > 0 && (
        <ul className="space-y-1.5">
          {teams.map((t) => (
            <li key={t.id} className="flex items-center gap-2 rounded-xl bg-black/20 border border-white/[0.06] px-3 py-2">
              <UsersRound className="w-4 h-4 shrink-0 text-zinc-500" />
              <span className="flex-1 min-w-0">
                <span className="block text-sm text-zinc-100 truncate">{t.name}</span>
                <span className="block text-[11px] text-zinc-500 truncate">
                  {t.members.length === 0 ? 'No one yet' : t.members.map(nameOf).join(', ')}
                </span>
              </span>
              {confirmDelete === t.id ? (
                <span className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void remove(t.id)}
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
                  <button
                    type="button"
                    aria-label={`Edit ${t.name}`}
                    onClick={() => setDraft({ id: t.id, name: t.name, members: [...t.members] })}
                    className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${t.name}`}
                    onClick={() => setConfirmDelete(t.id)}
                    className="p-1.5 rounded-full text-zinc-400 hover:text-rose-300 hover:bg-white/[0.07]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {confirmDelete !== null && (
        <p className="text-[11px] text-zinc-500">The team’s chats stay where they are; they just won’t have a team.</p>
      )}

      {draft ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="space-y-4 border-t border-white/[0.06] pt-4 first:border-t-0 first:pt-0"
        >
          <div className="text-sm font-medium text-white">{draft.id === null ? 'New team' : 'Edit team'}</div>
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium uppercase tracking-wider text-zinc-500" htmlFor="team-name">
              Name
            </label>
            <input
              id="team-name"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              maxLength={40}
              autoFocus
              placeholder="e.g. Billing"
              className={inputCls}
            />
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Who’s in it {draft.members.length > 0 && <span className="normal-case tracking-normal text-zinc-600">({draft.members.length})</span>}
            </div>
            {people.length === 0 ? (
              <p className="text-xs text-zinc-500">Add teammates on the Team page first.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {people.map((p) => {
                  const on = draft.members.includes(p.username);
                  return (
                    <button
                      key={p.username}
                      type="button"
                      onClick={() => toggleMember(p.username)}
                      aria-pressed={on}
                      className={`inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border transition-colors ${
                        on
                          ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
                          : 'bg-transparent border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
                      }`}
                    >
                      {on && <Check className="w-3 h-3" />}
                      {p.display_name}
                    </button>
                  );
                })}
              </div>
            )}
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
              disabled={saving || !draft.name.trim()}
              className="apple-press min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full disabled:opacity-50"
            >
              {saving ? 'Saving…' : draft.id === null ? 'Create team' : 'Save'}
            </button>
          </div>
        </form>
      ) : (
        teams.length < 20 && (
          <button
            type="button"
            onClick={() => setDraft({ id: null, name: '', members: [] })}
            className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 text-sm text-zinc-200 px-4 py-2 rounded-full border border-white/[0.1] hover:bg-white/[0.06]"
          >
            <Plus className="w-4 h-4" /> New team
          </button>
        )
      )}
    </div>
  );
}
