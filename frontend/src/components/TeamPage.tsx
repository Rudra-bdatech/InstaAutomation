import { useCallback, useEffect, useRef, useState } from 'react';
import { BoneRows } from './Skeleton';
import { Mail, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { api, jsonBody, type ProjectSummary } from '../api';
import { useRevealScroll } from './revealScroll';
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
  project_ids: number[];
  /** Per project id: sees "all" chats or only "teams" chats. */
  project_scopes?: Record<string, ChatScope>;
}

type ChatScope = 'all' | 'teams';

const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5 space-y-4';
const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-xl px-3.5 py-2 text-base md:text-sm text-white placeholder-zinc-500';
const primaryBtn =
  'apple-press inline-flex items-center gap-2 min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-full disabled:opacity-50 transition-colors';
const iconBtn = 'apple-press p-2 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors';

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

export function TeamPage({ projects }: { projects: ProjectSummary[] }) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [brokenPhotos, setBrokenPhotos] = useState<Set<number>>(() => new Set());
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
      setError('Teammate saved, but the invite email couldn’t be sent. Use the mail button to try again.');
    }
    setEditing(null);
    await load();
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
      await load();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg md:text-xl font-bold text-white">Team</h2>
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
        style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
        className={`!mt-0 grid transition-[grid-template-rows,opacity,padding-top] duration-300 motion-reduce:transition-none ${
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
              ) : (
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
              )}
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
                {!isAdmin && selectedProjects.length > 0 && (
                  <div className="mt-3 space-y-2">
                    <div className="text-xs text-zinc-400">What they see in each project</div>
                    {projects
                      .filter((p) => selectedProjects.includes(p.id))
                      .map((p) => {
                        const scope = projectScopes[p.id] ?? 'all';
                        return (
                          <div key={p.id} className="flex flex-wrap items-center gap-2">
                            <span className="w-32 truncate text-xs text-zinc-300">{p.name}</span>
                            <div
                              role="radiogroup"
                              aria-label={`What they see in ${p.name}`}
                              className="inline-flex rounded-lg border border-[#262629] bg-[#141416] p-0.5"
                            >
                              {(
                                [
                                  ['all', 'All chats'],
                                  ['teams', 'Only their teams’ chats'],
                                ] as const
                              ).map(([value, label]) => (
                                <button
                                  key={value}
                                  type="button"
                                  role="radio"
                                  aria-checked={scope === value}
                                  onClick={() => setProjectScopes((prev) => ({ ...prev, [p.id]: value }))}
                                  className={`text-xs px-2.5 py-1 rounded-md transition-colors ${
                                    scope === value ? 'bg-white text-[#0a0a0a] font-medium' : 'text-zinc-400 hover:text-white'
                                  }`}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    <p className="text-[11px] text-zinc-500 leading-relaxed">
                      “Only their teams’ chats” means they see chats given to one of their teams (Settings → Teams) and
                      chats assigned to them, nothing else in that project.
                    </p>
                  </div>
                )}
              </div>
              <label className="flex items-start gap-2 text-xs text-zinc-300 cursor-pointer">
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
              </label>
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
            ))(shownEditing)}
        </div>
      </div>

      <div className="divide-y divide-white/[0.05] bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden">
        {members.map((m) => {
          const assigned = m.project_ids
            .map((id) => {
              const name = projects.find((p) => p.id === id)?.name;
              return name ? { id, name, teamsOnly: m.project_scopes?.[String(id)] === 'teams' } : null;
            })
            .filter((x): x is { id: number; name: string; teamsOnly: boolean } => x !== null);
          return (
            <div key={m.id} className="p-4 flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                {m.avatar_url && !brokenPhotos.has(m.id) ? (
                  <img
                    src={smallPhoto(m.avatar_url)}
                    alt={m.display_name}
                    onError={() => setBrokenPhotos((prev) => new Set(prev).add(m.id))}
                    className="w-9 h-9 rounded-full object-cover border border-[#262629] shrink-0 mt-0.5"
                  />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-zinc-800 border border-[#262629] flex items-center justify-center text-xs font-semibold text-zinc-300 uppercase shrink-0 mt-0.5">
                    {m.display_name.charAt(0)}
                  </div>
                )}
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-white">{m.display_name}</span>
                  <span className="text-xs text-zinc-400 font-mono">@{m.username}</span>
                  {m.is_admin && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/30">
                      Admin
                    </span>
                  )}
                  {m.invite_pending && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                      Invite pending
                    </span>
                  )}
                  {!m.is_active && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-950/60 text-rose-300 border border-rose-900/50">
                      Disabled
                    </span>
                  )}
                </div>
                {m.email && <div className="text-xs text-zinc-500 mt-0.5 truncate">{m.email}</div>}
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {assigned.length > 0 ? (
                    assigned.map((a) => (
                      <span
                        key={a.id}
                        className="text-[11px] px-2 py-0.5 rounded-full bg-[#141416] border border-[#262629] text-zinc-300"
                      >
                        {a.name}
                        {a.teamsOnly && !m.is_admin && <span className="text-sky-300/80"> · team chats only</span>}
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-zinc-500">No projects assigned</span>
                  )}
                </div>
              </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {confirmDeleteId === m.id ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => remove(m)}
                      className="apple-press inline-flex items-center min-h-[32px] text-xs font-medium px-3 py-1 rounded-full bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 disabled:opacity-50"
                    >
                      {deleting ? 'Removing…' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmDeleteId(null)}
                      className="inline-flex items-center min-h-[32px] text-xs px-2.5 py-1 rounded-full text-zinc-400 hover:text-white"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    {m.email && m.is_active && (
                      <button
                        aria-label={m.invite_pending ? 'Resend invite' : 'Send password reset link'}
                        title={m.invite_pending ? 'Resend invite' : 'Send password reset link'}
                        onClick={() => sendLink(m)}
                        className={iconBtn}
                      >
                        <Mail className="w-4 h-4" />
                      </button>
                    )}
                    <button aria-label="Edit" title="Edit" onClick={() => openEdit(m)} className={iconBtn}>
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      aria-label="Delete"
                      title="Delete"
                      onClick={() => setConfirmDeleteId(m.id)}
                      className={`${iconBtn} hover:text-rose-400`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
        {!loaded && members.length === 0 && <BoneRows count={4} boxed={false} label="Loading teammates" />}
        {loaded && members.length === 0 && (
          <div className="p-6 text-center text-xs text-zinc-500">
            No teammates yet. Click “Add teammate” to give someone Inbox-only access to specific projects.
          </div>
        )}
      </div>
    </div>
  );
}
