import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Workflow,
  MessageCircle,
  Users,
  Settings as SettingsIcon,
  LogOut,
  Plus,
  Send,
  PauseCircle,
  PlayCircle,
  Trash2,
} from 'lucide-react';
import { FlowEditor } from './components/FlowEditor';

type Tab = 'dashboard' | 'flows' | 'inbox' | 'contacts' | 'settings';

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

  const [tab, setTab] = useState<Tab>('dashboard');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [flows, setFlows] = useState<FlowItem[]>([]);
  const [editingFlowId, setEditingFlowId] = useState<number | null>(null);

  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [activeSubId, setActiveSubId] = useState<string | null>(null);
  const [threadMessages, setThreadMessages] = useState<MessageItem[]>([]);
  const [activeLeadStatus, setActiveLeadStatus] = useState('active');
  const [replyText, setReplyText] = useState('');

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
    } else if (tab === 'inbox') {
      fetch('/api/inbox/threads').then((r) => r.json()).then(setThreads);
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

  useEffect(() => {
    if (!authed || tab !== 'inbox') return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/inbox`);
    ws.onmessage = () => {
      fetch('/api/inbox/threads').then((r) => r.json()).then(setThreads);
      if (activeSubId) {
        fetch(`/api/inbox/threads/${activeSubId}`)
          .then((r) => r.json())
          .then((d) => setThreadMessages(d.messages || []));
      }
    };
    return () => ws.close();
  }, [authed, tab, activeSubId]);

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
      body: JSON.stringify({ name: 'Comment Keyword → DM', trigger_type: 'comment', keyword: 'GUIDE' }),
    });
    if (res.ok) {
      const created = await res.json();
      setEditingFlowId(created.id);
    }
  };

  const openThread = async (subId: string) => {
    setActiveSubId(subId);
    const res = await fetch(`/api/inbox/threads/${subId}`);
    if (res.ok) {
      const d = await res.json();
      setThreadMessages(d.messages || []);
      setActiveLeadStatus(d.lead.status);
    }
  };

  const sendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSubId || !replyText.trim()) return;
    const res = await fetch(`/api/inbox/threads/${activeSubId}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: replyText }),
    });
    if (res.ok) {
      setReplyText('');
      await openThread(activeSubId);
    }
  };

  if (authed === null) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0a0a0a] text-zinc-400">
        Loading...
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0a0a0a] p-4">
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
            className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
          />
          <button className="w-full bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold py-2 rounded-lg text-sm transition-colors">
            Sign In
          </button>
        </form>
      </div>
    );
  }

  if (editingFlowId !== null) {
    return (
      <div className="min-h-screen bg-[#0a0a0a]">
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

  return (
    <div className="min-h-screen flex bg-[#0a0a0a] text-[#f5f5f5]">
      <aside className="w-60 bg-[#141416] border-r border-[#262629] flex flex-col p-4">
        <div className="text-lg font-bold text-white px-2 mb-6 flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" /> InstaFlow
        </div>
        <nav className="space-y-1 flex-1">
          {[
            { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
            { id: 'flows', label: 'Automations', icon: Workflow },
            { id: 'inbox', label: 'Live Inbox', icon: MessageCircle },
            { id: 'contacts', label: 'Contacts', icon: Users },
            { id: 'settings', label: 'Settings', icon: SettingsIcon },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id as Tab)}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
                  tab === item.id
                    ? 'bg-[#262629] text-white font-medium'
                    : 'text-zinc-400 hover:bg-[#1c1c1f] hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" />
                {item.label}
              </button>
            );
          })}
        </nav>
        <button
          onClick={async () => {
            await fetch('/api/auth/logout', { method: 'POST' });
            setAuthed(false);
          }}
          className="flex items-center gap-2 text-xs text-zinc-400 hover:text-white px-3 py-2"
        >
          <LogOut className="w-4 h-4" /> Sign Out
        </button>
      </aside>

      <main className="flex-1 p-6 overflow-y-auto bg-[#0a0a0a]">
        {tab === 'dashboard' && summary && (
          <div className="space-y-6">
            <h2 className="text-2xl font-bold text-white">Overview</h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {[
                { label: 'Total Contacts', value: summary.leads },
                { label: 'Messages', value: summary.messages },
                { label: 'Flow Sends', value: summary.flow_sends },
                { label: 'Link CTR', value: `${summary.ctr_percent}%` },
              ].map((stat) => (
                <div key={stat.label} className="bg-[#141416] border border-[#262629] rounded-xl p-4">
                  <div className="text-xs text-zinc-400">{stat.label}</div>
                  <div className="text-2xl font-bold text-white mt-1">{stat.value}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'flows' && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <h2 className="text-2xl font-bold text-white">Automations</h2>
              <button
                onClick={handleCreateFlow}
                className="flex items-center gap-2 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg transition-colors"
              >
                <Plus className="w-4 h-4" /> New Automation
              </button>
            </div>
            <div className="grid gap-3">
              {flows.map((f) => (
                <div
                  key={f.id}
                  onClick={() => setEditingFlowId(f.id)}
                  className="bg-[#141416] border border-[#262629] hover:border-zinc-600 rounded-xl p-4 flex justify-between items-center cursor-pointer transition-colors"
                >
                  <div>
                    <div className="font-semibold text-white">{f.name}</div>
                    <div className="text-xs text-zinc-400 mt-0.5">
                      Trigger: {f.trigger_type} {f.keyword ? `• Keyword: ${f.keyword}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 text-xs">
                    <span className="text-zinc-400">{f.runs} runs</span>
                    <span className="px-2 py-0.5 rounded-full bg-[#262629] text-zinc-200 uppercase">
                      {f.status}
                    </span>
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        await fetch(`/api/flows/${f.id}`, { method: 'DELETE' });
                        setFlows((prev) => prev.filter((item) => item.id !== f.id));
                      }}
                      title="Delete automation"
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-400 hover:bg-rose-950/40"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'inbox' && (
          <div className="flex h-[calc(100vh-3rem)] bg-[#141416] border border-[#262629] rounded-xl overflow-hidden">
            <div className="w-72 border-r border-[#262629] overflow-y-auto">
              {threads.map((t) => (
                <div
                  key={t.subscriber_id}
                  onClick={() => openThread(t.subscriber_id)}
                  className={`p-3 border-b border-[#262629] cursor-pointer ${
                    activeSubId === t.subscriber_id ? 'bg-[#1c1c1f]' : 'hover:bg-[#1c1c1f]/60'
                  }`}
                >
                  <div className="font-medium text-sm text-white">
                    {t.username ? `@${t.username}` : t.first_name || t.subscriber_id}
                  </div>
                  <div className="text-xs text-zinc-400 truncate mt-0.5">{t.last_message}</div>
                </div>
              ))}
            </div>
            <div className="flex-1 flex flex-col bg-[#0a0a0a]">
              {activeSubId ? (
                <>
                  <div className="p-3 bg-[#141416] border-b border-[#262629] flex justify-between items-center">
                    <span className="text-sm font-semibold text-white">{activeSubId}</span>
                    <button
                      onClick={async () => {
                        const res = await fetch(`/api/inbox/threads/${activeSubId}/toggle-pause`, {
                          method: 'POST',
                        });
                        if (res.ok) {
                          const d = await res.json();
                          setActiveLeadStatus(d.status);
                        }
                      }}
                      className="flex items-center gap-1.5 text-xs px-3 py-1 rounded bg-[#1c1c1f] border border-[#262629] text-zinc-300"
                    >
                      {activeLeadStatus === 'paused' ? (
                        <>
                          <PlayCircle className="w-3.5 h-3.5 text-emerald-400" /> Resume Automation
                        </>
                      ) : (
                        <>
                          <PauseCircle className="w-3.5 h-3.5 text-amber-400" /> Pause Automation
                        </>
                      )}
                    </button>
                  </div>
                  <div className="flex-1 p-4 overflow-y-auto space-y-3">
                    {threadMessages.map((m) => (
                      <div
                        key={m.id}
                        className={`max-w-md px-3 py-2 rounded-xl text-sm ${
                          m.role === 'lead'
                            ? 'bg-[#141416] border border-[#262629] text-zinc-100 mr-auto'
                            : 'bg-white text-[#0a0a0a] font-medium ml-auto'
                        }`}
                      >
                        {m.text}
                      </div>
                    ))}
                  </div>
                  <form onSubmit={sendReply} className="p-3 bg-[#141416] border-t border-[#262629] flex gap-2">
                    <input
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder="Reply within 24h Meta window..."
                      className="flex-1 bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
                    />
                    <button className="bg-white hover:bg-zinc-200 px-4 py-2 rounded-lg text-[#0a0a0a]">
                      <Send className="w-4 h-4" />
                    </button>
                  </form>
                </>
              ) : (
                <div className="flex-1 flex items-center justify-center text-zinc-500 text-sm">
                  Select a conversation
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'contacts' && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <h2 className="text-2xl font-bold text-white">Contacts CRM</h2>
              <input
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                placeholder="Search @username or name..."
                className="w-64 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
              />
            </div>
            <div className="bg-[#141416] border border-[#262629] rounded-xl overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#1c1c1f] text-xs uppercase text-zinc-400 border-b border-[#262629]">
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
                        setTab('inbox');
                        void openThread(c.subscriber_id);
                      }}
                      className="hover:bg-[#1c1c1f] cursor-pointer"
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
          </div>
        )}

        {tab === 'settings' && (
          <div className="max-w-lg space-y-4">
            <h2 className="text-2xl font-bold text-white">Instagram Connection</h2>
            <div className="bg-[#141416] border border-[#262629] rounded-xl p-4 space-y-3">
              <div className="flex justify-between items-center">
                <span className="text-xs text-zinc-400">
                  Status:{' '}
                  <span className={igConnected ? 'text-emerald-400' : 'text-amber-400'}>
                    {igConnected ? 'Connected' : 'Not Connected'}
                  </span>
                </span>
                <a
                  href="/auth/meta/start"
                  className="text-xs px-3 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white font-medium border border-zinc-700"
                >
                  Log in with Meta
                </a>
              </div>
              <input
                value={igHandle}
                onChange={(e) => setIgHandle(e.target.value)}
                placeholder="Instagram @username"
                className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-500"
              />
              <input
                value={igUserId}
                onChange={(e) => setIgUserId(e.target.value)}
                placeholder="Instagram Business Account ID"
                className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-500"
              />
              <input
                type="password"
                value={igToken}
                onChange={(e) => setIgToken(e.target.value)}
                placeholder="Long-Lived Access Token"
                className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-500"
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
                className="bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg"
              >
                Save Credentials
              </button>
            </div>

            <h2 className="text-xl font-bold text-white pt-4">AI Replies (Gemini Free Tier)</h2>
            <div className="bg-[#141416] border border-[#262629] rounded-xl p-4 space-y-3">
              <label className="flex items-center justify-between cursor-pointer">
                <div>
                  <div className="text-sm font-medium text-white">Enable AI Setter</div>
                  <div className="text-xs text-zinc-400">
                    Answers DMs only when no keyword flow matches (pauses 24h on manual reply).
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={aiEnabled}
                  onChange={(e) => setAiEnabled(e.target.checked)}
                  className="w-4 h-4 accent-white"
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
                  className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-500"
                />
              </div>
              <div className="flex items-center gap-3">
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
                  className="bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg"
                >
                  Save AI Settings
                </button>
                {settingsSaved && (
                  <span className="text-xs text-emerald-400">Saved!</span>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
