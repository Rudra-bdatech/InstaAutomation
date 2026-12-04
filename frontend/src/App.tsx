import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Workflow,
  MessageCircle,
  Users,
  Settings as SettingsIcon,
  LogOut,
  PanelLeftOpen,
  PanelLeftClose,
  FolderKanban,
  BookOpen,
  Ticket as TicketIcon,
  UserCog,
  Sun,
  Moon,
  Monitor,
} from 'lucide-react';
import { api, getProjectId, jsonBody, setProjectId as storeProjectId, type ProjectSummary } from './api';
import { DarkSelect } from './components/DarkSelect';
import { FlowEditor } from './components/FlowEditor';
import { KnowledgePage } from './components/KnowledgePage';
import { ContactsPage, type ContactItem } from './components/ContactsPage';
import { AutomationsPage, type FlowItem } from './components/AutomationsPage';
import { LiveInbox } from './components/LiveInbox';
import { OverviewDashboard } from './components/OverviewDashboard';
import { ProjectSettings } from './components/ProjectSettings';
import { ProjectsPage } from './components/ProjectsPage';
import { TeamPage } from './components/TeamPage';
import { TicketsPage } from './components/TicketsPage';

type Tab =
  | 'dashboard'
  | 'flows'
  | 'inbox'
  | 'tickets'
  | 'contacts'
  | 'knowledge'
  | 'projects'
  | 'team'
  | 'settings';
type UserRole = 'admin' | 'agent';
type ThemeMode = 'light' | 'dark' | 'system';

const VALID_TABS: readonly Tab[] = [
  'dashboard',
  'flows',
  'inbox',
  'tickets',
  'contacts',
  'knowledge',
  'projects',
  'team',
  'settings',
];

function parsePath(): { tab: Tab; flowId: number | null } {
  const raw = window.location.pathname.replace(/^\/+|\/+$/g, '');
  const [segment, idStr] = raw.split('/');
  if (segment === 'flows' && idStr && /^\d+$/.test(idStr)) {
    return { tab: 'flows', flowId: Number(idStr) };
  }
  const tab = (VALID_TABS as readonly string[]).includes(segment)
    ? (segment as Tab)
    : 'dashboard';
  return { tab, flowId: null };
}

interface Summary {
  leads: number;
  messages: number;
  flows: number;
  flow_sends: number;
  link_clicks: number;
  comments_processed: number;
  ctr_percent: number;
}

interface ThreadItem {
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
  status: string;
  window_remaining_ms: number;
  last_message: string;
}

interface MessageItem {
  id: number;
  role: string;
  text: string;
  created_at_ms: number;
}

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [role, setRole] = useState<UserRole>('admin');
  const [username, setUsername] = useState('admin');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  const [tab, setTab] = useState<Tab>(() => parsePath().tab);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [flows, setFlows] = useState<FlowItem[]>([]);
  const [editingFlowId, setEditingFlowId] = useState<number | null>(() => parsePath().flowId);
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [projectId, setProjectIdState] = useState<number | null>(null);

  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('instaflow_theme');
      return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('instaflow_theme', theme);
    } catch {
      /* ignore */
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved = theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme;
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    if (theme === 'system') {
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [theme]);

  useEffect(() => {
    if (!profileOpen) return;
    const onDown = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProfileOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [profileOpen]);

  useEffect(() => {
    const nextPath = editingFlowId !== null ? `/flows/${editingFlowId}` : `/${tab}`;
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
  }, [tab, editingFlowId]);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parsePath();
      setTab(parsed.tab);
      setEditingFlowId(parsed.flowId);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    fetch('/api/auth/me')
      .then(async (r) => {
        if (!r.ok) {
          setAuthed(false);
          return;
        }
        const data = await r.json().catch(() => null);
        const nextRole = data?.role === 'agent' ? 'agent' : 'admin';
        setRole(nextRole);
        if (data?.username) setUsername(data.username);
        setAvatarUrl(data?.avatar_url || null);
        if (nextRole === 'agent') setTab('inbox');
        setAuthed(true);
      })
      .catch(() => setAuthed(false));
  }, []);

  const selectProject = useCallback((id: number) => {
    storeProjectId(id);
    setProjectIdState(id);
    setEditingFlowId(null);
    setSelectedContactId(null);
  }, []);

  const loadProjects = useCallback(async () => {
    const res = await api('/api/projects');
    if (!res.ok) return;
    const list: ProjectSummary[] = await res.json();
    setProjects(list);
    if (list.length === 0) {
      setProjectIdState(null);
      return;
    }
    const stored = getProjectId();
    const pick = list.find((p) => p.id === stored) ?? list[0];
    if (pick) {
      storeProjectId(pick.id);
      setProjectIdState(pick.id);
    }
  }, []);

  useEffect(() => {
    if (authed) loadProjects();
  }, [authed, loadProjects]);

  useEffect(() => {
    if (!authed || projectId === null || role !== 'admin') return;
    if (tab === 'dashboard') {
      api('/api/analytics/summary').then((r) => r.json()).then(setSummary);
    } else if (tab === 'flows') {
      api('/api/flows').then((r) => r.json()).then(setFlows);
    } else if (tab === 'contacts') {
      api(`/api/contacts?q=${encodeURIComponent(contactSearch)}`)
        .then((r) => r.json())
        .then(setContacts);
    }
  }, [authed, role, tab, contactSearch, projectId]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const nextRole = data?.role === 'agent' ? 'agent' : 'admin';
      setRole(nextRole);
      if (nextRole === 'agent') setTab('inbox');
      setAuthed(true);
    } else {
      setLoginError('Invalid credentials');
    }
  };

  const handleCreateFlow = async () => {
    const res = await api('/api/flows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Comment Keyword → DM',
        trigger_type: 'comment',
        keyword: 'GUIDE',
      }),
    });
    if (res.ok) {
      const created = await res.json();
      setEditingFlowId(created.id);
    }
  };

  if (authed === null) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#0a0a0a] text-zinc-400">
        Loading...
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#0a0a0a] p-4">
        <form
          onSubmit={handleLogin}
          className="w-full max-w-sm bg-[#141416] border border-[#262629] rounded-2xl p-6 space-y-4 shadow-2xl"
        >
          <div>
            <h1 className="text-xl font-bold text-white">InstaFlow Console</h1>
            <p className="text-xs text-zinc-400 mt-1">Self-Hosted Instagram Automation (₹0/mo)</p>
          </div>
          {loginError && (
            <div className="text-xs text-rose-400 bg-rose-950/40 border border-rose-900/50 p-2 rounded">
              {loginError}
            </div>
          )}
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Username"
            className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2.5 md:py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2.5 md:py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
          />
          <button className="w-full min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold py-2 rounded-lg text-sm transition-colors">
            Sign In
          </button>
        </form>
      </div>
    );
  }

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setAuthed(false);
    setRole('admin');
  };

  if (projectId === null) {
    if (role === 'agent' && projects.length === 0) {
      return (
        <div className="min-h-dvh flex flex-col items-center justify-center gap-3 bg-[#0a0a0a] text-zinc-300 p-4 text-center">
          <p className="text-sm">No projects are assigned to your account yet. Ask your admin to assign one.</p>
          <button
            onClick={handleLogout}
            className="text-xs px-3 py-2 rounded-lg bg-[#1c1c1f] border border-[#262629] hover:bg-[#262629]"
          >
            Sign Out
          </button>
        </div>
      );
    }
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#0a0a0a] text-zinc-400">
        Loading projects...
      </div>
    );
  }

  const currentProject = projects.find((p) => p.id === projectId);

  if (editingFlowId !== null && role === 'admin') {
    return (
      <div className="min-h-dvh bg-[#0a0a0a]">
        <FlowEditor
          flowId={editingFlowId}
          onBack={() => {
            setEditingFlowId(null);
            api('/api/flows').then((r) => r.json()).then(setFlows);
          }}
        />
      </div>
    );
  }

  const navItems =
    role === 'agent'
      ? [
        { id: 'inbox', label: 'Live Inbox', icon: MessageCircle },
        { id: 'tickets', label: 'Tickets', icon: TicketIcon },
      ]
      : [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'flows', label: 'Automations', icon: Workflow },
        { id: 'inbox', label: 'Live Inbox', icon: MessageCircle },
        { id: 'tickets', label: 'Tickets', icon: TicketIcon },
        { id: 'contacts', label: 'Contacts', icon: Users },
        { id: 'knowledge', label: 'Knowledge', icon: BookOpen },
        { id: 'projects', label: 'Projects', icon: FolderKanban },
        { id: 'team', label: 'Team', icon: UserCog },
        { id: 'settings', label: 'Settings', icon: SettingsIcon },
      ];

  return (
    <div className="h-dvh w-full flex flex-col md:flex-row bg-[#0a0a0a] text-[#f5f5f5] p-1.5 gap-1.5 overflow-hidden">
      {/* Mobile Top Header */}
      <header
        style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}
        className="flex md:hidden items-center justify-between px-3 py-2 bg-[#141416] border border-[#262629] rounded-xl shrink-0"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2.5 h-2.5 shrink-0 rounded-full bg-emerald-400" />
          <span className="font-bold text-sm text-white whitespace-nowrap">InstaFlow</span>
          <span className="text-zinc-600">/</span>
          <DarkSelect
            ariaLabel="Project"
            className="min-w-0 max-w-[45vw]"
            value={String(projectId)}
            onChange={(val) => selectProject(Number(val))}
            options={projects.map((p) => ({ value: String(p.id), label: p.name }))}
          />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div
            title={username}
            className="relative w-7 h-7 rounded-full bg-emerald-900/60 border border-emerald-700/60 flex items-center justify-center text-[11px] font-semibold text-emerald-300 uppercase"
          >
            {username.charAt(0)}
            <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 border border-[#141416]" />
          </div>
          <button
            aria-label="Sign Out"
            title="Sign Out"
            onClick={handleLogout}
            className="min-w-[40px] min-h-[40px] rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] flex items-center justify-center text-zinc-400 hover:text-white transition-colors"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Apple-style Smooth Expand/Collapse Sidebar (Desktop) */}
      <aside
        style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
        className={`hidden md:flex shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex-col py-3 justify-between transition-[width] duration-200 overflow-visible relative z-30 ${sidebarOpen ? 'w-52 px-2.5' : 'w-14 px-2'
          }`}
      >
        <div className="flex flex-col gap-1.5 w-full">
          <div className="flex items-center justify-between mb-2 h-9">
            <div
              className={`flex items-center gap-2.5 overflow-hidden transition-all duration-200 ${sidebarOpen ? 'px-1.5 w-auto opacity-100' : 'w-0 opacity-0'
                }`}
            >
              <span className="w-2.5 h-2.5 shrink-0 rounded-full bg-emerald-400" />
              <span className="font-bold text-sm text-white whitespace-nowrap">InstaFlow</span>
            </div>
            <button
              title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              onClick={() => setSidebarOpen((v) => !v)}
              className="w-10 h-9 shrink-0 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] flex items-center justify-center text-zinc-400 hover:text-white apple-press"
            >
              {sidebarOpen ? (
                <PanelLeftClose className="w-4 h-4" />
              ) : (
                <PanelLeftOpen className="w-4 h-4" />
              )}
            </button>
          </div>

          {sidebarOpen ? (
            <DarkSelect
              ariaLabel="Project"
              className="mb-2 w-full"
              value={String(projectId)}
              onChange={(val) => selectProject(Number(val))}
              options={projects.map((p) => ({ value: String(p.id), label: p.name }))}
            />
          ) : (
            <button
              title={`Project: ${currentProject?.name ?? ''} (click to switch)`}
              onClick={() => setSidebarOpen(true)}
              className="mb-2 w-10 h-9 shrink-0 rounded-lg bg-[#1c1c1f] border border-[#262629] flex items-center justify-center text-xs font-bold text-white uppercase apple-press"
            >
              {(currentProject?.name ?? '?').charAt(0)}
            </button>
          )}

          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                title={sidebarOpen ? undefined : item.label}
                onClick={() => setTab(item.id as Tab)}
                className={`h-10 rounded-lg flex items-center apple-press overflow-hidden ${sidebarOpen ? 'px-3 gap-3 justify-start' : 'w-10 justify-center'
                  } ${active
                    ? 'bg-[#262629] text-white font-medium'
                    : 'text-zinc-400 hover:bg-[#1c1c1f] hover:text-white'
                  }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span
                  className={`text-xs whitespace-nowrap transition-opacity duration-150 ${sidebarOpen ? 'opacity-100' : 'opacity-0 w-0 hidden'
                    }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>

        <div ref={profileRef} className="relative w-full">
          {profileOpen && (
            <div
              role="menu"
              className="absolute left-full ml-2.5 bottom-0 z-50 w-56 rounded-2xl border border-white/[0.1] bg-[#16171b]/95 backdrop-blur-2xl shadow-2xl overflow-hidden divide-y divide-white/[0.07]"
            >
              <div className="px-3.5 py-2.5 flex items-center gap-2.5">
                <div className="relative w-8 h-8 shrink-0 rounded-full bg-emerald-900/60 border border-emerald-700/60 flex items-center justify-center text-xs font-semibold text-emerald-300 uppercase">
                  {avatarUrl ? (
                    <img src={avatarUrl} alt={username} className="w-full h-full rounded-full object-cover" />
                  ) : (
                    username.charAt(0)
                  )}
                  <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 border-2 border-[#16171b]" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-white truncate">{username}</div>
                  <div className="text-[10.5px] text-zinc-400 capitalize">{role}</div>
                </div>
              </div>

              <div className="px-3.5 py-2 flex items-center gap-2">
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setUploadingAvatar(true);
                    const form = new FormData();
                    form.append('file', file);
                    const up = await api('/api/media/upload', { method: 'POST', body: form });
                    if (avatarInputRef.current) avatarInputRef.current.value = '';
                    if (up.ok) {
                      const d = await up.json().catch(() => null);
                      if (d?.url) {
                        const saved = await api('/api/auth/me/avatar', {
                          method: 'PATCH',
                          ...jsonBody({ avatar_url: d.url }),
                        });
                        if (saved.ok) setAvatarUrl(String(d.url));
                      }
                    }
                    setUploadingAvatar(false);
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingAvatar}
                  onClick={() => avatarInputRef.current?.click()}
                  className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-zinc-200 transition-colors disabled:opacity-50"
                >
                  {uploadingAvatar ? 'Uploading…' : avatarUrl ? 'Change photo' : 'Upload photo'}
                </button>
                {avatarUrl && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await api('/api/auth/me/avatar', {
                        method: 'PATCH',
                        ...jsonBody({ avatar_url: null }),
                      });
                      if (res.ok) setAvatarUrl(null);
                    }}
                    className="text-[11px] px-2 py-1 rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-white/[0.06] transition-colors"
                  >
                    Remove
                  </button>
                )}
              </div>

              <div className="p-2.5 space-y-1.5">
                <div className="px-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Appearance
                </div>
                <div className="grid grid-cols-3 gap-0.5 rounded-full bg-white/[0.06] border border-white/[0.08] p-0.5">
                  {(
                    [
                      { id: 'light', label: 'Light', icon: Sun },
                      { id: 'dark', label: 'Dark', icon: Moon },
                      { id: 'system', label: 'Auto', icon: Monitor },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = theme === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setTheme(opt.id)}
                        className={`apple-press flex items-center justify-center gap-1 py-1 rounded-full text-[11px] font-medium transition-colors ${active
                          ? 'bg-white/[0.16] text-white shadow-sm'
                          : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                      >
                        <Icon className="w-3 h-3" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="p-1.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileOpen(false);
                    void handleLogout();
                  }}
                  className="apple-press w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium text-rose-300 hover:bg-rose-500/10 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setProfileOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={profileOpen}
            title={sidebarOpen ? undefined : `${username} · Account & Theme`}
            className={`apple-press w-full h-10 rounded-xl flex items-center gap-2.5 transition-colors overflow-hidden ${profileOpen ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
              } ${sidebarOpen ? 'px-2 justify-start' : 'justify-center'}`}
          >
            <div className="relative w-8 h-8 shrink-0 rounded-full bg-emerald-900/60 border border-emerald-700/60 flex items-center justify-center text-xs font-semibold text-emerald-300 uppercase">
              {avatarUrl ? (
                <img src={avatarUrl} alt={username} className="w-full h-full rounded-full object-cover" />
              ) : (
                username.charAt(0)
              )}
              <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 border-2 border-[#141416]" />
            </div>
            {sidebarOpen && (
              <span className="text-xs font-medium text-zinc-200 truncate">{username}</span>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      {tab === 'inbox' ? (
        <LiveInbox key={projectId} projectId={projectId} initialSubscriberId={selectedContactId} />
      ) : (
        <main className="flex-1 min-w-0 min-h-0 bg-[#141416] border border-[#262629] rounded-xl p-4 md:p-6 overflow-y-auto">
          <div key={`${tab}-${projectId}`} className="apple-enter">
            {tab === 'dashboard' && summary && (
              <OverviewDashboard
                projectId={projectId}
                summary={summary}
                onOpenThread={(subId) => {
                  setSelectedContactId(subId);
                  setTab('inbox');
                }}
                onNavigate={(nextTab) => setTab(nextTab)}
              />
            )}

            {tab === 'flows' && (
              <AutomationsPage
                flows={flows}
                onCreate={handleCreateFlow}
                onOpen={(id) => setEditingFlowId(id)}
                onDelete={async (f) => {
                  await api(`/api/flows/${f.id}`, { method: 'DELETE' });
                  setFlows((prev) => prev.filter((item) => item.id !== f.id));
                }}
              />
            )}

            {tab === 'contacts' && (
              <ContactsPage
                contacts={contacts}
                search={contactSearch}
                onSearch={setContactSearch}
                onOpen={(id) => {
                  setSelectedContactId(id);
                  setTab('inbox');
                }}
              />
            )}

            {tab === 'knowledge' && <KnowledgePage projectId={projectId} />}

            {tab === 'tickets' && (
              <TicketsPage
                key={projectId}
                projectId={projectId}
                onOpenChat={(subscriberId) => {
                  setSelectedContactId(subscriberId);
                  setTab('inbox');
                }}
              />
            )}

            {tab === 'projects' && (
              <ProjectsPage
                projects={projects}
                currentId={projectId}
                onSelect={(id) => {
                  selectProject(id);
                  setTab('dashboard');
                }}
                onOpenSettings={(id) => {
                  selectProject(id);
                  setTab('settings');
                }}
                onChanged={loadProjects}
              />
            )}

            {role === 'admin' && tab === 'team' && <TeamPage projects={projects} />}

            {role === 'admin' && tab === 'settings' && (
              <ProjectSettings projectId={projectId} onProjectChanged={loadProjects} />
            )}
          </div>
        </main>
      )}

      {/* Mobile Bottom Navigation Bar */}
      {navItems.length > 1 && (
        <nav
          aria-label="Primary"
          style={{ paddingBottom: 'max(0.25rem, env(safe-area-inset-bottom))' }}
          className="flex md:hidden items-center overflow-x-auto bg-[#141416] border border-[#262629] rounded-xl shrink-0 px-1.5 pt-1 gap-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id as Tab)}
                aria-current={active ? 'page' : undefined}
                className={`shrink-0 min-w-[60px] min-h-[44px] py-1 px-2 rounded-lg flex flex-col items-center justify-center gap-0.5 apple-press ${active ? 'bg-[#262629] text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="text-[10px] leading-tight whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
}
