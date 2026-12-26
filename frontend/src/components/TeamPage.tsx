import { useCallback, useEffect, useRef, useState } from 'react';
import { EmptyState } from './EmptyState';
import { SlidingPill } from './SlidingPill';
import { smallBtn, useHandOver, workText } from './HandOver';
import { BoneRows } from './Skeleton';
import { KeyRound, Mail, Pencil, Plus, ShieldOff, Trash2, Upload, UsersRound, X } from 'lucide-react';
import { api, jsonBody, type ProjectSummary } from '../api';
import { useLiveReload } from '../live';
import { ActivityCard } from './ActivityCard';
import { useRevealScroll } from './revealScroll';
import {
  TEAM_GRID,
  TeamCount,
  TeammateCard,
  chipCls,
  statusOf,
  useProjectPeople,
  type CardAction,
  type CardStatus,
  type OpenWork,
} from './TeammateCard';
import { imageTooBig, smallPhoto } from '../smallPhoto';

interface TeamMember {
  id: number;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  is_active: boolean;
  is_admin?: boolean;
  email?: string | null;
  invite_pending?: boolean;
  /** Their sign-in also asks for a code from their phone. */
  two_factor?: boolean;
  project_ids: number[];
  /** Per project id: sees "all" chats or only "teams" chats. */
  project_scopes?: Record<string, ChatScope>;
}

type ChatScope = 'all' | 'teams' | 'manager';

const TEAM_CHANGED = /^(team|projects|reconnected)$/;

/** The two roles. "Only their teams' chats" is a limit on an agent, not a role of its own. */
const LEVELS: { value: 'all' | 'manager'; label: string; about: string }[] = [
  { value: 'all', label: 'Agent', about: 'Answers chats and tickets.' },
  {
    value: 'manager',
    label: 'Manager',
    about: 'Runs the whole project: chatbot, automations, contacts, reports and settings. No other project, and can’t add people.',
  },
];

const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5 space-y-4';
const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-xl px-3.5 py-2 text-base md:text-sm text-white placeholder-zinc-500';
const primaryBtn =
  'apple-press inline-flex items-center gap-2 min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-full disabled:opacity-50 transition-colors';

function errorMessage(data: unknown, fallback: string): string {
  const detail = (data as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string' && detail) return detail;
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((item) => (typeof (item as { msg?: unknown })?.msg === 'string' ? (item as { msg: string }).msg : ''))
      .filter(Boolean);
    if (msgs.length > 0) return msgs.join('; ');
  }
  return fallback;
}

export function TeamPage({
  projects,
  projectName,
  currentUsername,
  showActivity,
  onOpenWork,
}: {
  projects: ProjectSummary[];
  /** The selected project: the one the statuses and numbers are about. */
  projectName?: string;
  currentUsername: string;
  /** Main admin account only; the server refuses the list to everyone else. */
  showActivity: boolean;
  onOpenWork: OpenWork;
}) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { people, load: loadPeople } = useProjectPeople();
  const handOver = useHandOver({ people, reload: loadPeople, currentUsername });
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  // Keep the form's last contents on screen while it slides closed.
  const lastEditingRef = useRef<number | 'new' | null>(null);
  if (editing !== null) lastEditingRef.current = editing;
  const shownEditing = editing ?? lastEditingRef.current;
  const formWrapRef = useRef<HTMLDivElement | null>(null);
  // The form sits at the top of the page: glide up (or down) so it's in view, even when
  // the pencil was clicked far down the list.
  useRevealScroll(editing !== null, editing, formWrapRef, formWrapRef, formWrapRef);

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [sendInvite, setSendInvite] = useState(true);
  const [password, setPassword] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [isActive, setIsActive] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [selectedProjects, setSelectedProjects] = useState<number[]>([]);
  const [projectScopes, setProjectScopes] = useState<Record<number, ChatScope>>({});

  const load = useCallback(async () => {
    try {
      const res = await api('/api/team');
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(errorMessage(data, 'Could not load teammates.'));
        return;
      }
      setMembers(await res.json());
    } catch {
      setError('Could not load teammates.');
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useLiveReload(load, { gap: 1000, when: TEAM_CHANGED });

  const openNew = () => {
    setError(null);
    setNotice(null);
    setEditing('new');
    setUsername('');
    setDisplayName('');
    setEmail('');
    setSendInvite(true);
    setPassword('');
    setAvatarUrl('');
    setIsActive(true);
    setIsAdmin(false);
    setSelectedProjects(projects[0] ? [projects[0].id] : []);
    setProjectScopes({});
  };

  const openEdit = (m: TeamMember) => {
    setError(null);
    setNotice(null);
    setEditing(m.id);
    setUsername(m.username);
    setDisplayName(m.display_name);
    setEmail(m.email || '');
    setPassword('');
    setAvatarUrl(m.avatar_url || '');
    setIsActive(m.is_active);
    setIsAdmin(Boolean(m.is_admin));
    setSelectedProjects(m.project_ids);
    setProjectScopes(
      Object.fromEntries(Object.entries(m.project_scopes ?? {}).map(([k, v]) => [Number(k), v])),
    );
  };

  const scopesToSend = () =>
    Object.fromEntries(selectedProjects.map((pid) => [String(pid), projectScopes[pid] ?? 'all']));

  const toggleProject = (pid: number) => {
    setSelectedProjects((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid],
    );
  };

  const uploadAvatar = async (file: File) => {
    const tooBig = imageTooBig(file);
    setError(tooBig);
    if (tooBig) {
      if (avatarInputRef.current) avatarInputRef.current.value = '';
      return;
    }
    setUploadingAvatar(true);
    const form = new FormData();
    form.append('file', file);
    const res = await api('/api/media/upload', { method: 'POST', body: form });
    setUploadingAvatar(false);
    if (avatarInputRef.current) avatarInputRef.current.value = '';
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Avatar upload failed');
      return;
    }
    const data = await res.json().catch(() => null);
    if (data?.url) setAvatarUrl(String(data.url));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmedDisplay = displayName.trim();
    if (!trimmedDisplay) {
      setError('Full name is required.');
      return;
    }
    const trimmedUser = username.trim();
    if (editing === 'new' && trimmedUser.length < 2) {
      setError('Username must be at least 2 characters.');
      return;
    }
    const res =
      editing === 'new'
        ? await api('/api/team', {
            method: 'POST',
            ...jsonBody({
              username: trimmedUser,
              display_name: trimmedDisplay,
              email: email.trim() || null,
              password: sendInvite ? null : password,
              avatar_url: avatarUrl.trim() || null,
              project_ids: selectedProjects,
              project_scopes: scopesToSend(),
              is_admin: isAdmin,
            }),
          })
        : await api(`/api/team/${editing}`, {
            method: 'PATCH',
            ...jsonBody({
              display_name: trimmedDisplay,
              email: email.trim(),
              ...(password ? { password } : {}),
              avatar_url: avatarUrl.trim(),
              is_active: isActive,
              is_admin: isAdmin,
              project_ids: selectedProjects,
              project_scopes: scopesToSend(),
            }),
          });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(errorMessage(data, 'Could not save teammate'));
      return;
    }
    const saved = await res.json().catch(() => null);
    if (saved?.invite_sent === true) setNotice(`Invite sent to ${saved.email}.`);
    if (saved?.invite_sent === false) {
      setError('Teammate saved, but the invite email couldn’t be sent. Use “Resend invite” on their card to try again.');
    }
    setEditing(null);
    await Promise.all([load(), loadPeople()]);
  };

  const sendLink = async (m: TeamMember) => {
    setError(null);
    setNotice(null);
    const res = await api(`/api/team/${m.id}/send-link`, { method: 'POST' });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      setError(typeof data?.detail === 'string' ? data.detail : 'Could not send the email');
      return;
    }
    setNotice(
      data?.kind === 'invite'
        ? `Invite sent again to ${m.email}.`
        : `Password reset link sent to ${m.email}. It works for 1 hour.`,
    );
  };

  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Someone about to be removed may still have open work, also in other projects.
  const [leftOpen, setLeftOpen] = useState<
    { project_id: number; project_name: string; chats: number; tickets: number }[]
  >([]);
  const leaving = members.find((m) => m.id === confirmDeleteId)?.username;
  useEffect(() => {
    setLeftOpen([]);
    if (!leaving) return;
    let gone = false;
    void api(`/api/inbox/handover/everywhere?username=${encodeURIComponent(leaving)}`)
      .then((res) => (res.ok ? res.json() : []))
      .then((list) => !gone && setLeftOpen(list))
      .catch(() => {});
    return () => {
      gone = true;
    };
    // Counted again after some of it was handed over.
  }, [leaving, handOver.overview]);

  const [lostPhoneId, setLostPhoneId] = useState<number | null>(null);
  const turnOffCode = async (m: TeamMember) => {
    setLostPhoneId(null);
    setError(null);
    const res = await api(`/api/team/${m.id}/reset-two-factor`, { method: 'POST' }).catch(() => null);
    if (!res?.ok) {
      setError('Could not turn off the phone code');
      return;
    }
    setNotice(`${m.display_name} can sign in with just their password now.`);
    await load();
  };

  const remove = async (m: TeamMember) => {
    setDeleting(true);
    setError(null);
    try {
      const res = await api(`/api/team/${m.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(typeof data?.detail === 'string' ? data.detail : 'Could not delete teammate');
        return;
      }
      setConfirmDeleteId(null);
      await Promise.all([load(), loadPeople()]);
    } finally {
      setDeleting(false);
    }
  };

  // Your own card: nobody can switch off, demote or remove themselves.
  const editingMe = username === currentUsername && editing !== 'new';

  // The main admin account isn't a teammate that can be edited here, so only the project's list has it.
  const mainAdmin = people?.find((p) => p.role === 'admin' && !members.some((m) => m.username === p.username));

  // Removed people whose name is still on open chats: nobody would answer those.
  const gone =
    loaded && !error && people
      ? Object.keys(handOver.overview?.work ?? {}).filter(
          (u) => !members.some((m) => m.username === u) && !people.some((p) => p.username === u),
        )
      : [];

  const teammate = (m: TeamMember) => {
    const person = people?.find((p) => p.username === m.username);
    const status: CardStatus = !m.is_active ? 'disabled' : m.invite_pending ? 'invited' : statusOf(person);
    const outside = people !== null && !person;
    const mail = Boolean(m.email && m.is_active);
    const me = m.username === currentUsername; // your own password and phone code: under your picture
    const actions: CardAction[] = [
      { label: 'Edit', icon: Pencil, onClick: () => openEdit(m) },
      ...handOver.action(m.username, m.display_name),
      ...(mail && !m.invite_pending
        ? [{ label: 'Send password reset link', icon: KeyRound, onClick: () => void sendLink(m) }]
        : []),
      ...(m.two_factor && !me
        ? [{ label: 'Lost phone: turn off phone code', icon: ShieldOff, onClick: () => setLostPhoneId(m.id) }]
        : []),
      ...(me ? [] : [{ label: 'Remove', icon: Trash2, danger: true, onClick: () => setConfirmDeleteId(m.id) }]),
    ];
    const assigned = m.project_ids.flatMap((id) => {
      const name = projects.find((p) => p.id === id)?.name;
      return name ? [{ id, name, scope: m.project_scopes?.[String(id)] }] : [];
    });
    let body = null;
    if (confirmDeleteId === m.id) {
      body = (
        <div role="alertdialog" aria-label={`Remove ${m.display_name}?`} className="ios-view-push space-y-2.5">
          <p className="text-[13px] leading-[18px] text-zinc-300">
            Remove {m.display_name}? They won’t be able to sign in anymore.
          </p>
          {leftOpen.length > 0 && (
            <p className="text-[13px] leading-[18px] text-amber-400">
              They still have {leftOpen.map((p) => `${workText(p, true)} in ${p.project_name}`).join(', and ')}.
              {!handOver.action(m.username, m.display_name).length && ' Switch to that project to hand them over.'}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {handOver.action(m.username, m.display_name).map((a) => (
              <button key={a.label} type="button" disabled={deleting} onClick={a.onClick} className={smallBtn}>
                Hand over first
              </button>
            ))}
            <button
              type="button"
              disabled={deleting}
              onClick={() => remove(m)}
              className="apple-press min-h-[36px] text-[13px] font-medium px-4 rounded-full bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 disabled:opacity-50"
            >
              {deleting ? 'Removing…' : 'Remove'}
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={() => setConfirmDeleteId(null)}
              className="apple-press min-h-[36px] text-[13px] px-4 rounded-full bg-white/[0.06] text-zinc-200 hover:bg-white/[0.1]"
            >
              Cancel
            </button>
          </div>
        </div>
      );
    } else if (lostPhoneId === m.id) {
      body = (
        <div role="alertdialog" aria-label={`Turn off the phone code of ${m.display_name}?`} className="ios-view-push space-y-2.5">
          <p className="text-[13px] leading-[18px] text-zinc-300">
            Only do this if you’re sure it’s really {m.display_name} asking. They can set the code up again afterwards.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void turnOffCode(m)}
              className="apple-press min-h-[36px] text-[13px] font-medium px-4 rounded-full bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
            >
              Turn off
            </button>
            <button
              type="button"
              onClick={() => setLostPhoneId(null)}
              className="apple-press min-h-[36px] text-[13px] px-4 rounded-full bg-white/[0.06] text-zinc-200 hover:bg-white/[0.1]"
            >
              Cancel
            </button>
          </div>
        </div>
      );
    } else if (status === 'disabled') {
      body = <p className="text-[13px] text-zinc-400">Can’t sign in. Switch the account on again in Edit.</p>;
    } else if (status === 'invited') {
      body = (
        <div className="space-y-2.5">
          <p className="text-[13px] text-zinc-400">Hasn’t picked a password yet.</p>
          {mail && (
            <button
              type="button"
              onClick={() => sendLink(m)}
              className="apple-press inline-flex items-center gap-1.5 min-h-[36px] text-[13px] font-medium px-3.5 rounded-full bg-white/[0.06] text-white hover:bg-white/[0.1]"
            >
              <Mail className="w-3.5 h-3.5" /> Resend invite
            </button>
          )}
        </div>
      );
    } else if (outside) {
      body = <p className="text-[13px] text-zinc-400">Not in {projectName ? `“${projectName}”` : 'this project'}.</p>;
    }
    // Can't answer here any more, but customers may still be waiting on them.
    const stuck = handOver.overview?.work[m.username];
    if (body && confirmDeleteId !== m.id && status !== 'invited' && stuck) {
      body = (
        <div className="space-y-2.5">
          {body}
          <p className="text-[13px] leading-[18px] text-amber-400">Still has {workText(stuck, true)}.</p>
          <button type="button" onClick={() => handOver.open(m.username, m.display_name)} className={smallBtn}>
            Hand over
          </button>
        </div>
      );
    }
    return (
      <TeammateCard
        key={m.id}
        name={m.display_name}
        avatarUrl={m.avatar_url}
        role={m.is_admin ? 'admin' : assigned.some((a) => a.scope === 'manager') ? 'manager' : 'agent'}
        you={me}
        status={status}
        counts={body ? undefined : { chats: person?.open_chats, tickets: person?.open_tickets }}
        onOpen={(list) =>
          onOpenWork(list, { username: m.username, name: m.display_name, you: me })
        }
        teams={person?.teams}
        actions={actions}
        chips={
          m.is_admin ? (
            <span className={chipCls}>All projects</span>
          ) : assigned.length > 0 ? (
            assigned.map((a) => (
              <span key={a.id} title="Project" className={chipCls}>
                <span className="truncate">
                  {a.name}
                  {a.scope === 'teams' && <span className="text-sky-300"> · team chats only</span>}
                  {a.scope === 'manager' && <span className="text-emerald-300"> · manager</span>}
                </span>
              </span>
            ))
          ) : (
            <span className="text-xs text-zinc-500">No projects assigned</span>
          )
        }
      >
        {body ?? handOver.lentNote(m.username, m.display_name)}
      </TeammateCard>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-x-3 flex-wrap min-w-0">
          <h2 className="page-title text-white">Team</h2>
          {loaded && (
            <TeamCount total={members.filter((m) => m.is_active).length + (mainAdmin ? 1 : 0)} people={people} />
          )}
        </div>
        {editing === null && (
          <button onClick={openNew} className={primaryBtn}>
            <Plus className="w-4 h-4" />
            <span>
              Add<span className="max-sm:sr-only"> teammate</span>
            </span>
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

      {notice && (
        <div className="text-xs text-emerald-300 bg-emerald-950/40 border border-emerald-900/50 p-2.5 rounded-lg flex justify-between gap-3">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div
        ref={formWrapRef}
        aria-hidden={editing === null}
        style={{ transitionTimingFunction: 'var(--fold)' }}
        className={`-mt-4 grid transition-[grid-template-rows,opacity,padding-top] duration-300 motion-reduce:transition-none ${
          editing !== null ? 'grid-rows-[1fr] opacity-100 pt-4' : 'grid-rows-[0fr] opacity-0 pt-0 pointer-events-none'
        }`}
      >
        <div className="overflow-hidden min-h-0">
          {shownEditing !== null &&
            ((editing: number | 'new') => (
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
              <div className="flex items-center gap-3">
                {avatarUrl ? (
                  <img
                    src={smallPhoto(avatarUrl)}
                    alt="Avatar preview"
                    className="w-11 h-11 rounded-full object-cover border border-[#262629] shrink-0"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-full bg-zinc-800 border border-[#262629] flex items-center justify-center text-xs font-semibold text-zinc-300 uppercase shrink-0">
                    {(displayName || username || '?').charAt(0)}
                  </div>
                )}
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadAvatar(file);
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploadingAvatar}
                    onClick={() => avatarInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-[#141416] border border-[#262629] text-zinc-200 hover:border-zinc-500 disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {uploadingAvatar ? 'Uploading…' : 'Upload photo'}
                  </button>
                  {avatarUrl && (
                    <button
                      type="button"
                      onClick={() => setAvatarUrl('')}
                      className="text-xs px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-[#262629]"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email (for invites and password resets)"
                maxLength={254}
                required={editing === 'new' && sendInvite}
                className={inputCls}
              />
              {editing === 'new' && (
                <div className="flex gap-2 text-xs">
                  {[
                    { invite: true, label: 'Email an invite' },
                    { invite: false, label: 'Set a password now' },
                  ].map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => setSendInvite(opt.invite)}
                      className={`px-3 py-1.5 rounded-lg border transition-colors ${
                        sendInvite === opt.invite
                          ? 'bg-white text-[#0a0a0a] border-white font-medium'
                          : 'bg-[#141416] text-zinc-300 border-[#262629] hover:border-zinc-500'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
              {editing === 'new' && sendInvite ? (
                <p className="text-xs text-zinc-500">
                  They’ll get an email with a link to pick their own password. The link works for 7 days.
                </p>
              ) : editingMe ? (
                <p className="text-xs text-zinc-500">To change your password, click your picture and choose Change password.</p>
              ) : (
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    editing === 'new' ? 'Password (min 8 characters)' : 'New password (leave blank to keep)'
                  }
                  minLength={8}
                  required={editing === 'new'}
                  className={inputCls}
                />
              )}
              <div>
                <div className="text-xs text-zinc-400 mb-2">Assigned projects</div>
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
                {!isAdmin && selectedProjects.length > 0 && (
                  <div className="mt-3 space-y-2">
                    <div className="text-xs text-zinc-400">Role in each project</div>
                    {projects
                      .filter((p) => selectedProjects.includes(p.id))
                      .map((p) => {
                        const scope = projectScopes[p.id] ?? 'all';
                        const role = scope === 'manager' ? 'manager' : 'all';
                        const choose = (next: ChatScope) => setProjectScopes((prev) => ({ ...prev, [p.id]: next }));
                        return (
                          <div key={p.id} className="flex flex-wrap items-center gap-2">
                            <span className="w-32 truncate text-xs text-zinc-300">{p.name}</span>
                            <div
                              role="radiogroup"
                              aria-label={`Role in ${p.name}`}
                              className="relative inline-flex rounded-lg border border-[#262629] bg-[#141416] p-0.5"
                            >
                              <SlidingPill activeKey={role} className="!rounded-md bg-white/[0.14] shadow-sm" />
                              {LEVELS.map(({ value, label }) => (
                                <button
                                  key={value}
                                  type="button"
                                  role="radio"
                                  aria-checked={role === value}
                                  onClick={() => role !== value && choose(value)}
                                  data-active={role === value}
                                  className={`relative z-10 text-xs font-medium px-2.5 py-1 max-md:py-2.5 rounded-md transition-colors duration-200 ${
                                    role === value ? 'text-white' : 'text-zinc-400 hover:text-white'
                                  }`}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                            {role === 'all' && (
                              <label
                                title="They see chats given to one of their teams (Settings → Teams) or to them, and nothing else in this project."
                                className="flex items-center gap-2 md:ml-2 max-md:min-h-[36px] text-xs text-zinc-400 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={scope === 'teams'}
                                  onChange={(e) => choose(e.target.checked ? 'teams' : 'all')}
                                  className="accent-white"
                                />
                                Only their teams’ chats
                              </label>
                            )}
                          </div>
                        );
                      })}
                    <ul className="text-xs text-zinc-500 leading-relaxed space-y-0.5">
                      {LEVELS.map((l) => (
                        <li key={l.value}>
                          <span className="text-zinc-300">{l.label}:</span> {l.about}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
              {!editingMe && <label className="flex items-start gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isAdmin}
                  onChange={(e) => setIsAdmin(e.target.checked)}
                  className="accent-white mt-0.5"
                />
                <span>
                  Admin
                  <span className="block text-zinc-500">
                    Full access: every project, settings, team and reports. Give this only to people you trust.
                  </span>
                </span>
              </label>}
              {editing !== 'new' && !editingMe && (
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
            ))(shownEditing)}
        </div>
      </div>

      {gone.map((username) => (
        <div
          key={username}
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[22px] bg-white/[0.04] border border-white/[0.03] px-4 py-3"
        >
          <p className="text-[13px] leading-[18px] text-zinc-300">
            @{username} was removed but still has{' '}
            <span className="text-amber-400">{workText(handOver.overview!.work[username], true)}</span>.
          </p>
          <button type="button" onClick={() => handOver.open(username, `@${username}`)} className={smallBtn}>
            Hand over
          </button>
        </div>
      ))}

      {!loaded ? (
        <BoneRows count={4} label="Loading teammates" />
      ) : (
        <div className={TEAM_GRID}>
          {mainAdmin && (
            <TeammateCard
              name={mainAdmin.display_name}
              avatarUrl={mainAdmin.avatar_url}
              role="admin"
              you={mainAdmin.username === currentUsername}
              status={statusOf(mainAdmin)}
              counts={{ chats: mainAdmin.open_chats, tickets: mainAdmin.open_tickets }}
              onOpen={(list) =>
                onOpenWork(list, {
                  username: mainAdmin.username,
                  name: mainAdmin.display_name,
                  you: mainAdmin.username === currentUsername,
                })
              }
              teams={mainAdmin.teams}
              chips={<span className={chipCls}>All projects</span>}
              actions={handOver.action(mainAdmin.username, mainAdmin.display_name)}
            >
              {handOver.lentNote(mainAdmin.username, mainAdmin.display_name)}
            </TeammateCard>
          )}
          {members.map(teammate)}
        </div>
      )}
      {handOver.ui}
      {loaded && !error && members.length === 0 && (
        <EmptyState
          icon={UsersRound}
          title="It’s just you so far"
          text="Teammates answer chats with their own login, and only see the projects you choose."
          action={editing === null ? { label: 'Add teammate', onClick: openNew } : undefined}
        />
      )}
      {showActivity && loaded && !error && (
        <ActivityCard names={Object.fromEntries(members.map((m) => [m.username, m.display_name]))} />
      )}
    </div>
  );
}
