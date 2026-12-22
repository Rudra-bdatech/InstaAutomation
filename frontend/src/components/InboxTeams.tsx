import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, Pencil, Plus, Trash2, UserPlus, UsersRound, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { useRevealScroll } from './revealScroll';
import { DarkSelect } from './DarkSelect';
import { TeamIcon, TeamLookPicker } from './teamIcons';

/* Teams: named groups of teammates (Billing, Delivery…) that chats can be given to. */

export interface InboxTeam {
  id: number;
  name: string;
  members: string[];
  /** Picked icon and colour; empty means guessed from the name. */
  icon: string | null;
  color: string | null;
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
  /** Can open this project's Inbox. */
  has_access: boolean;
  /** Account is turned on. */
  active: boolean;
  /** Sees only their teams' chats in this project. */
  team_chats_only: boolean;
}

interface Draft {
  id: number | null;
  name: string;
  members: string[];
  /** People from other projects who get access to this project when the team is saved. */
  grant: string[];
  icon: string | null;
  color: string | null;
}

const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';

/** Settings card: admins create, edit and delete the project's teams. */
/** Asks the team editor (Settings) to open one team; used by "Edit team" on the Tickets page. */
export const EDIT_TEAM_KEY = 'instaflow.editTeam';

export function InboxTeamsCard() {
  const [teams, setTeams] = useState<InboxTeam[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Keep the last draft on screen while the editor slides closed.
  const lastDraftRef = useRef<Draft | null>(null);
  if (draft) lastDraftRef.current = draft;
  const shownDraft = draft ?? lastDraftRef.current;
  const formWrapRef = useRef<HTMLDivElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);

  const load = useCallback(async () => {
    const [t, p] = await Promise.all([api('/api/inbox/teams'), api('/api/inbox/teams/people')]);
    setTeams(t.ok ? await t.json() : []);
    if (p.ok) setPeople(await p.json());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Opened from "Edit team" elsewhere: scroll here and open that team's editor.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!teams) return;
    let wanted: string | null = null;
    try {
      wanted = sessionStorage.getItem(EDIT_TEAM_KEY);
    } catch {
      return;
    }
    if (!wanted) return;
    // Settings can mount this card twice while it starts up: keep the request briefly so
    // the copy that stays on screen opens the team too.
    window.setTimeout(() => {
      try {
        sessionStorage.removeItem(EDIT_TEAM_KEY);
      } catch {
        /* ignore */
      }
    }, 3000);
    const team = teams.find((t) => String(t.id) === wanted);
    if (!team) return;
    // Opening the editor glides it into view (useRevealScroll below).
    setDraft({ id: team.id, name: team.name, members: [...team.members], grant: [], icon: team.icon, color: team.color });
  }, [teams]);

  useRevealScroll(draft !== null, draft?.id ?? null, rootRef, formWrapRef);

  const nameOf = (u: string) => people.find((p) => p.username === u)?.display_name ?? u;
  const personOf = (u: string) => people.find((p) => p.username === u);
  const canOpen = (u: string) => {
    const p = personOf(u);
    return !!p && p.has_access && p.active;
  };
  const onProject = people.filter((p) => p.has_access && p.active);
  // Team members who can't open this project any more (access removed or account off).
  const stuck = draft ? draft.members.filter((u) => !canOpen(u) && !draft.grant.includes(u)) : [];
  const fromOtherProjects = draft
    ? people.filter((p) => p.active && !p.has_access && !draft.members.includes(p.username))
    : [];

  /** Overview: everyone on the project, plus anyone in a team who lost access. */
  const overview = [
    ...onProject.map((p) => p.username),
    ...[...new Set((teams ?? []).flatMap((t) => t.members))].filter((u) => !canOpen(u)),
  ];

  const addToTeam = async (u: string, teamId: number) => {
    const team = teams?.find((t) => t.id === teamId);
    if (!team) return;
    setSaving(true);
    setError(null);
    const res = await api(`/api/inbox/teams/${teamId}`, {
      method: 'PATCH',
      ...jsonBody({ members: [...team.members, u] }),
    });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Couldn’t add them. Try again.');
      return;
    }
    await load();
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    const body = {
      name: draft.name.trim(),
      members: draft.members,
      grant_access: draft.grant,
      icon: draft.icon,
      color: draft.color,
    };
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
      grant: draft.grant.filter((g) => g !== u),
    });
  };

  /** Add a person from another project: they get access when the team is saved. */
  const giveAccess = (u: string) => {
    if (!draft) return;
    setDraft({
      ...draft,
      members: draft.members.includes(u) ? draft.members : [...draft.members, u],
      grant: draft.grant.includes(u) ? draft.grant : [...draft.grant, u],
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
    <div ref={rootRef} className="space-y-4 scroll-mt-4">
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

      {teams.length > 0 && !draft && overview.length > 0 && (
        <div className="rounded-2xl bg-black/20 border border-white/[0.04] p-4 space-y-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Who’s in which team</div>
          <ul className="divide-y divide-white/[0.04]">
            {overview.map((u) => {
              const mine = teams.filter((t) => t.members.includes(u));
              const others = teams.filter((t) => !t.members.includes(u));
              const open = canOpen(u);
              return (
                <li key={u} className="flex items-center gap-3 py-2 first:pt-1 last:pb-0.5 text-sm">
                  <span className="w-32 shrink-0 truncate font-medium text-zinc-200">{nameOf(u)}</span>
                  <span className="flex-1 min-w-0 flex flex-wrap items-center gap-1.5">
                    {mine.length === 0 ? (
                      <span className="text-xs text-zinc-500">No team</span>
                    ) : (
                      mine.map((t) => (
                        <span key={t.id} className="inline-flex items-center gap-1.5 text-[11px] font-medium pl-[3px] pr-2.5 py-[3px] rounded-full bg-white/[0.06] border border-white/[0.06] text-zinc-200">
                          <TeamIcon team={t} size="xs" className="!rounded-full" />
                          {t.name}
                        </span>
                      ))
                    )}
                    {open && personOf(u)?.team_chats_only && (
                      <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-sky-500/15 border border-sky-400/20 text-sky-300">
                        team chats only
                      </span>
                    )}
                    {!open && (
                      <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/20 text-amber-300">
                        {personOf(u)?.active === false ? 'account off' : 'no access'}
                      </span>
                    )}
                  </span>
                  {open && others.length > 0 && (
                    <DarkSelect
                      value=""
                      placeholder="Add to team…"
                      ariaLabel={`Add ${nameOf(u)} to a team`}
                      align="right"
                      disabled={saving}
                      options={others.map((t) => ({ value: String(t.id), label: t.name }))}
                      onChange={(v) => void addToTeam(u, Number(v))}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {teams.length > 0 && (
        <ul className="space-y-1.5">
          {teams.map((t) => (
            <li key={t.id} className="flex items-center gap-3 rounded-2xl bg-black/20 border border-white/[0.04] px-4 py-2.5">
              <TeamIcon team={t} size="md" />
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
                    onClick={() => setDraft({ id: t.id, name: t.name, members: [...t.members], grant: [], icon: t.icon, color: t.color })}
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

      <div
        ref={formWrapRef}
        aria-hidden={!draft}
        style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
        className={`!mt-0 grid transition-[grid-template-rows,opacity,padding-top] duration-300 motion-reduce:transition-none ${
          draft ? 'grid-rows-[1fr] opacity-100 pt-4' : 'grid-rows-[0fr] opacity-0 pt-0 pointer-events-none'
        }`}
      >
        <div className="overflow-hidden min-h-0">
          {shownDraft &&
            ((draft: Draft) => (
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
                <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Icon and colour</div>
                <TeamLookPicker
                  name={draft.name}
                  icon={draft.icon}
                  color={draft.color}
                  onChange={(next) => setDraft({ ...draft, ...next })}
                />
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  Who’s in it {draft.members.length > 0 && <span className="normal-case tracking-normal text-zinc-600">({draft.members.length})</span>}
                </div>
                {onProject.length === 0 && fromOtherProjects.length === 0 && draft.members.length === 0 ? (
                  <p className="text-xs text-zinc-500">Add teammates on the Team page first.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {onProject.map((p) => {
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
                    {draft.members
                      .filter((u) => !canOpen(u))
                      .map((u) =>
                        draft.grant.includes(u) ? (
                          <button
                            key={u}
                            type="button"
                            onClick={() => toggleMember(u)}
                            aria-pressed
                            title="Click to take them out again"
                            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border bg-sky-500/15 border-sky-400/40 text-sky-200"
                          >
                            <Check className="w-3 h-3" />
                            {nameOf(u)}
                            <span className="text-[10px] text-sky-300/70">· gets access</span>
                          </button>
                        ) : (
                          <span
                            key={u}
                            className="inline-flex items-center gap-1.5 text-xs pl-3 pr-1 py-1 rounded-full border bg-amber-500/10 border-amber-400/40 text-amber-200"
                          >
                            {nameOf(u)}
                            <span className="text-[10px] text-amber-300/80">
                              · {personOf(u)?.active === false ? 'account off' : 'no access'}
                            </span>
                            {personOf(u)?.active !== false && personOf(u) && (
                              <button
                                type="button"
                                onClick={() => giveAccess(u)}
                                className="ml-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-400/20 hover:bg-amber-400/30 text-amber-100"
                              >
                                Give access
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => toggleMember(u)}
                              aria-label={`Remove ${nameOf(u)} from the team`}
                              className="p-1 rounded-full hover:bg-white/[0.08] text-amber-200"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ),
                      )}
                  </div>
                )}
                {fromOtherProjects.length > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    <UserPlus className="w-3.5 h-3.5 text-zinc-500" />
                    <DarkSelect
                      value=""
                      placeholder="Add someone from another project"
                      ariaLabel="Add someone from another project"
                      options={fromOtherProjects.map((p) => ({ value: p.username, label: p.display_name }))}
                      onChange={(v) => giveAccess(v)}
                    />
                  </div>
                )}
                {draft.grant.length > 0 && (
                  <p className="text-[11px] text-zinc-500 leading-relaxed">
                    When you save, {draft.grant.map(nameOf).join(', ')} will get access to this project, but only to chats
                    given to their teams and chats assigned to them. You can change this on the Team page.
                  </p>
                )}
                {stuck.length > 0 && (
                  <p className="text-[11px] text-amber-300/90 leading-relaxed">
                    {stuck.map(nameOf).join(', ')} can’t open this project. Give access or remove them before saving.
                  </p>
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
                  disabled={saving || !draft.name.trim() || stuck.length > 0}
                  className="apple-press min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full disabled:opacity-50"
                >
                  {saving ? 'Saving…' : draft.id === null ? 'Create team' : 'Save'}
                </button>
              </div>
            </form>
            ))(shownDraft)}
        </div>
      </div>
      {!draft &&
        teams.length < 20 && (
          <button
            type="button"
            onClick={() => setDraft({ id: null, name: '', members: [], grant: [], icon: null, color: null })}
            className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 text-sm text-zinc-200 px-4 py-2 rounded-full border border-white/[0.1] hover:bg-white/[0.06]"
          >
            <Plus className="w-4 h-4" /> New team
          </button>
        )}
    </div>
  );
}
