import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Workflow,
  MessageCircle,
  Users,
  Settings as SettingsIcon,
  LogOut,
  Plus,
  Trash2,
  PanelLeftOpen,
  PanelLeftClose,
} from 'lucide-react';
import { FlowEditor } from './components/FlowEditor';
import { LiveInbox } from './components/LiveInbox';

type Tab = 'dashboard' | 'flows' | 'inbox' | 'contacts' | 'settings';

const VALID_TABS: readonly Tab[] = ['dashboard', 'flows', 'inbox', 'contacts', 'settings'];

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

interface FlowItem {
  id: number;
  name: string;
  trigger_type: string;
  keyword: string | null;
  status: string;
  runs: number;
  sends: number;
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

interface ContactItem {
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
  status: string;
  stage: string;
  created_at: string;
}

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  const [tab, setTab] = useState<Tab>(() => parsePath().tab);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [flows, setFlows] = useState<FlowItem[]>([]);
  const [editingFlowId, setEditingFlowId] = useState<number | null>(() => parsePath().flowId);
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null);

  const [igToken, setIgToken] = useState('');
  const [igUserId, setIgUserId] = useState('');
  const [igHandle, setIgHandle] = useState('');
  const [igConnected, setIgConnected] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiSystemPrompt, setAiSystemPrompt] = useState('');
  const [settingsSaved, setSettingsSaved] = useState(false);

  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [contactSearch, setContactSearch] = useState('');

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
      .then((r) => setAuthed(r.ok))
      .catch(() => setAuthed(false));
  }, []);

  useEffect(() => {
    if (!authed) return;
    if (tab === 'dashboard') {
      fetch('/api/analytics/summary').then((r) => r.json()).then(setSummary);
    } else if (tab === 'flows') {
      fetch('/api/flows').then((r) => r.json()).then(setFlows);
    } else if (tab === 'contacts') {
      fetch(`/api/contacts?q=${encodeURIComponent(contactSearch)}`)
        .then((r) => r.json())
        .then(setContacts);
    } else if (tab === 'settings') {
      fetch('/api/settings')
        .then((r) => r.json())
        .then((d) => {
          setIgConnected(d.ig_connected);
          setIgUserId(d.ig_user_id || '');
          setIgHandle(d.ig_handle || '');
          setAiEnabled(Boolean(d.ai_enabled));
          setAiSystemPrompt(d.ai_system_prompt || '');
        });
    }
  }, [authed, tab, contactSearch]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (res.ok) setAuthed(true);
    else setLoginError('Invalid credentials');
  };

  const handleCreateFlow = async () => {
    const res = await fetch('/api/flows', {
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

  if (editingFlowId !== null) {
    return (
      <div className="min-h-dvh bg-[#0a0a0a]">
        <FlowEditor
          flowId={editingFlowId}
          onBack={() => {
            setEditingFlowId(null);
            fetch('/api/flows').then((r) => r.json()).then(setFlows);
          }}
        />
      </div>
    );
  }

  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'flows', label: 'Automations', icon: Workflow },
    { id: 'inbox', label: 'Live Inbox', icon: MessageCircle },
    { id: 'contacts', label: 'Contacts', icon: Users },
    { id: 'settings', label: 'Settings', icon: SettingsIcon },
  ];

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setAuthed(false);
  };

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
          <span className="text-xs font-medium text-zinc-300 truncate">
            {navItems.find((n) => n.id === tab)?.label}
          </span>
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
        className={`hidden md:flex shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex-col py-3 justify-between transition-[width] duration-200 overflow-hidden ${
          sidebarOpen ? 'w-52 px-2.5' : 'w-14 px-2'
        }`}
      >
        <div className="flex flex-col gap-1.5 w-full">
          <div className="flex items-center justify-between mb-2 h-9">
            <div
              className={`flex items-center gap-2.5 overflow-hidden transition-all duration-200 ${
                sidebarOpen ? 'px-1.5 w-auto opacity-100' : 'w-0 opacity-0'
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

          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                title={sidebarOpen ? undefined : item.label}
                onClick={() => setTab(item.id as Tab)}
                className={`h-10 rounded-lg flex items-center apple-press overflow-hidden ${
                  sidebarOpen ? 'px-3 gap-3 justify-start' : 'w-10 justify-center'
                } ${
                  active
                    ? 'bg-[#262629] text-white font-medium'
                    : 'text-zinc-400 hover:bg-[#1c1c1f] hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span
                  className={`text-xs whitespace-nowrap transition-opacity duration-150 ${
                    sidebarOpen ? 'opacity-100' : 'opacity-0 w-0 hidden'
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 w-full">
          <button
            title={sidebarOpen ? undefined : 'Sign Out'}
            onClick={handleLogout}
            className={`h-10 rounded-lg flex items-center text-zinc-400 hover:bg-[#1c1c1f] hover:text-white transition-all duration-200 overflow-hidden ${
              sidebarOpen ? 'px-3 gap-3 justify-start' : 'w-10 justify-center'
            }`}
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {sidebarOpen && <span className="text-xs whitespace-nowrap">Sign Out</span>}
          </button>
          <div
            className={`flex items-center gap-2.5 h-9 overflow-hidden ${
              sidebarOpen ? 'px-2 justify-start' : 'justify-center'
            }`}
          >
            <div
              title={username}
              className="relative w-8 h-8 shrink-0 rounded-full bg-emerald-900/60 border border-emerald-700/60 flex items-center justify-center text-xs font-semibold text-emerald-300 uppercase"
            >
              {username.charAt(0)}
              <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 border-2 border-[#141416]" />
            </div>
            {sidebarOpen && (
              <span className="text-xs font-medium text-zinc-300 truncate">{username}</span>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      {tab === 'inbox' ? (
        <LiveInbox initialSubscriberId={selectedContactId} />
      ) : (
        <main className="flex-1 min-w-0 min-h-0 bg-[#141416] border border-[#262629] rounded-xl p-4 md:p-6 overflow-y-auto">
          <div key={tab} className="apple-enter">
          {tab === 'dashboard' && summary && (
            <div className="space-y-4 md:space-y-6">
              <h2 className="text-lg md:text-xl font-bold text-white">Overview</h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
                {[
                  { label: 'Total Contacts', value: summary.leads },
                  { label: 'Messages', value: summary.messages },
                  { label: 'Flow Sends', value: summary.flow_sends },
                  { label: 'Link CTR', value: `${summary.ctr_percent}%` },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="bg-[#1c1c1f] border border-[#262629] rounded-xl p-3.5 md:p-4"
                  >
                    <div className="text-xs text-zinc-400">{stat.label}</div>
                    <div className="text-xl md:text-2xl font-bold text-white mt-1">{stat.value}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'flows' && (
            <div className="space-y-4">
              <div className="flex flex-wrap justify-between items-center gap-3">
                <h2 className="text-lg md:text-xl font-bold text-white">Automations</h2>
                <button
                  onClick={handleCreateFlow}
                  className="flex items-center gap-2 min-h-[40px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-xs px-3.5 py-2 rounded-lg transition-colors"
                >
                  <Plus className="w-4 h-4" /> New Automation
                </button>
              </div>
              <div className="grid gap-3">
                {flows.map((f) => (
                  <div
                    key={f.id}
                    onClick={() => setEditingFlowId(f.id)}
                    className="bg-[#1c1c1f] border border-[#262629] hover:border-zinc-600 rounded-xl p-4 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 cursor-pointer transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-white truncate">{f.name}</div>
                      <div className="text-xs text-zinc-400 mt-0.5 break-words">
                        Trigger: {f.trigger_type} {f.keyword ? `• Keyword: ${f.keyword}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center justify-between sm:justify-end gap-3 md:gap-4 text-xs shrink-0">
                      <div className="flex items-center gap-3">
                        <span className="text-zinc-400">{f.runs} runs</span>
                        <span className="px-2 py-0.5 rounded-full bg-[#262629] text-zinc-200 uppercase text-[11px]">
                          {f.status}
                        </span>
                      </div>
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          await fetch(`/api/flows/${f.id}`, { method: 'DELETE' });
                          setFlows((prev) => prev.filter((item) => item.id !== f.id));
                        }}
                        aria-label="Delete automation"
                        title="Delete automation"
                        className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-2 sm:p-1.5 rounded-lg flex items-center justify-center text-zinc-400 hover:text-rose-400 hover:bg-rose-950/40"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'contacts' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3">
                <h2 className="text-lg md:text-xl font-bold text-white">Contacts CRM</h2>
                <input
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                  placeholder="Search @username or name..."
                  className="w-full sm:w-64 min-h-[44px] md:min-h-0 bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
                />
              </div>
              <div className="bg-[#1c1c1f] border border-[#262629] rounded-xl overflow-hidden">
                {/* Desktop Table */}
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Contacts"
                  className="hidden md:block overflow-x-auto"
                >
                  <table className="w-full text-left text-sm">
                    <thead className="bg-[#141416] text-xs uppercase text-zinc-400 border-b border-[#262629]">
                      <tr>
                        <th className="px-4 py-3">User</th>
                        <th className="px-4 py-3">Subscriber ID</th>
                        <th className="px-4 py-3">Stage</th>
                        <th className="px-4 py-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#262629]">
                      {contacts.map((c) => (
                        <tr
                          key={c.subscriber_id}
                          onClick={() => {
                            setSelectedContactId(c.subscriber_id);
                            setTab('inbox');
                          }}
                          className="hover:bg-[#262629]/50 cursor-pointer"
                        >
                          <td className="px-4 py-3 font-medium text-white">
                            {c.username ? `@${c.username}` : c.first_name || 'Unknown'}
                          </td>
                          <td className="px-4 py-3 text-zinc-400 font-mono text-xs">
                            {c.subscriber_id}
                          </td>
                          <td className="px-4 py-3">
                            <span className="px-2 py-0.5 rounded-full bg-[#262629] text-zinc-200 text-xs">
                              {c.stage}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs text-zinc-300">{c.status}</td>
                        </tr>
                      ))}
                      {contacts.length === 0 && (
                        <tr>
                          <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                            No contacts yet. Once someone comments or DMs, they appear here.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Stacked Card List */}
                <div className="md:hidden divide-y divide-[#262629]">
                  {contacts.map((c) => (
                    <button
                      type="button"
                      key={c.subscriber_id}
                      onClick={() => {
                        setSelectedContactId(c.subscriber_id);
                        setTab('inbox');
                      }}
                      className="w-full text-left p-3.5 hover:bg-[#262629]/50 active:bg-[#262629] transition-colors space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-sm text-white truncate">
                          {c.username ? `@${c.username}` : c.first_name || 'Unknown'}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-[#262629] text-zinc-200 text-[11px] shrink-0">
                          {c.stage}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-zinc-400 font-mono truncate">{c.subscriber_id}</span>
                        <span className="text-zinc-300 shrink-0">{c.status}</span>
                      </div>
                    </button>
                  ))}
                  {contacts.length === 0 && (
                    <div className="px-4 py-8 text-center text-xs text-zinc-500">
                      No contacts yet. Once someone comments or DMs, they appear here.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'settings' && (
            <div className="max-w-lg space-y-4">
              <h2 className="text-lg md:text-xl font-bold text-white">Instagram Connection</h2>
              <div className="bg-[#1c1c1f] border border-[#262629] rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap justify-between items-center gap-2">
                  <span className="text-xs text-zinc-400">
                    Status:{' '}
                    <span className={igConnected ? 'text-emerald-400' : 'text-amber-400'}>
                      {igConnected ? 'Connected' : 'Not Connected'}
                    </span>
                  </span>
                  <a
                    href="/auth/meta/start"
                    className="inline-flex items-center min-h-[36px] text-xs px-3 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white font-medium border border-zinc-700"
                  >
                    Log in with Meta
                  </a>
                </div>
                <input
                  value={igHandle}
                  onChange={(e) => setIgHandle(e.target.value)}
                  placeholder="Instagram @username"
                  className="w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500"
                />
                <input
                  value={igUserId}
                  onChange={(e) => setIgUserId(e.target.value)}
                  placeholder="Instagram Business Account ID"
                  className="w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500"
                />
                <input
                  type="password"
                  value={igToken}
                  onChange={(e) => setIgToken(e.target.value)}
                  placeholder="Long-Lived Access Token"
                  className="w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500"
                />
                <button
                  onClick={async () => {
                    await fetch('/api/settings', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        ig_handle: igHandle,
                        ig_user_id: igUserId,
                        ig_token: igToken || undefined,
                      }),
                    });
                    setIgConnected(true);
                  }}
                  className="w-full sm:w-auto min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg"
                >
                  Save Credentials
                </button>
              </div>

              <h2 className="text-lg md:text-xl font-bold text-white pt-4">AI Replies (Gemini Free Tier)</h2>
              <div className="bg-[#1c1c1f] border border-[#262629] rounded-xl p-4 space-y-3">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white">Enable AI Setter</div>
                    <div className="text-xs text-zinc-400">
                      Answers DMs only when no keyword flow matches (pauses 24h on manual reply).
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={aiEnabled}
                    onChange={(e) => setAiEnabled(e.target.checked)}
                    className="w-5 h-5 md:w-4 md:h-4 shrink-0 accent-white"
                  />
                </label>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    Instructions / System Prompt
                  </label>
                  <textarea
                    rows={4}
                    value={aiSystemPrompt}
                    onChange={(e) => setAiSystemPrompt(e.target.value)}
                    placeholder="You answer questions about our brand. Be warm, helpful, and brief."
                    className="w-full bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    onClick={async () => {
                      await fetch('/api/settings', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          ai_enabled: aiEnabled,
                          ai_system_prompt: aiSystemPrompt,
                        }),
                      });
                      setSettingsSaved(true);
                      setTimeout(() => setSettingsSaved(false), 2000);
                    }}
                    className="w-full sm:w-auto min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg"
                  >
                    Save AI Settings
                  </button>
                  {settingsSaved && <span className="text-xs text-emerald-400">Saved!</span>}
                </div>
              </div>
            </div>
          )}
          </div>
        </main>
      )}

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Primary"
        style={{ paddingBottom: 'max(0.25rem, env(safe-area-inset-bottom))' }}
        className="flex md:hidden items-center justify-around bg-[#141416] border border-[#262629] rounded-xl shrink-0 px-1 pt-1 gap-0.5"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id as Tab)}
              aria-current={active ? 'page' : undefined}
              className={`flex-1 min-h-[44px] py-1 px-1 rounded-lg flex flex-col items-center justify-center gap-0.5 apple-press ${
                active ? 'bg-[#262629] text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="text-[10px] leading-tight truncate max-w-full">{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
