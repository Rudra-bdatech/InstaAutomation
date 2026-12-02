import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { api } from '../api';
import { FormattedText, plainPreview } from './FormattedText';
import {
  Inbox,
  Search,
  Send,
  PauseCircle,
  PlayCircle,
  CheckCircle2,
  RotateCcw,
  AlarmClock,
  Download,
  Ban,
  Trash2,
  Bot,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  Clock,
  Tag,
  ChevronDown,
  ArrowLeft,
  X,
} from 'lucide-react';

interface ThreadItem {
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
  channel?: string;
  needs_human?: boolean;
  conversation_status?: ConversationStatus;
  snoozed_until?: number | null;
  status: string;
  stage?: string;
  window_remaining_ms: number;
  last_message: string;
}

interface MessageItem {
  id: number;
  role: string;
  text: string;
  created_at_ms: number;
}

interface LeadDetails {
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
  email?: string | null;
  identity_verified?: boolean;
  page_url?: string | null;
  channel?: string;
  conversation_status?: ConversationStatus;
  snoozed_until?: number | null;
  bot_paused_until?: number | null;
  status: string;
  stage: string;
  window_remaining_ms: number;
  tags: string[];
}

interface LiveInboxProps {
  projectId: number;
  initialSubscriberId?: string | null;
}

type ConversationStatus = 'open' | 'snoozed' | 'closed';
type InboxFilter = ConversationStatus | 'blocked';

function statusOf(t: { conversation_status?: ConversationStatus }): ConversationStatus {
  return t.conversation_status ?? 'open';
}

function snoozeOptions(): { label: string; until: number }[] {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const nextMonday = new Date(now);
  nextMonday.setDate(now.getDate() + (((8 - now.getDay()) % 7) || 7));
  nextMonday.setHours(9, 0, 0, 0);
  return [
    { label: 'In 1 hour', until: now.getTime() + 60 * 60 * 1000 },
    { label: 'Tomorrow, 9 am', until: tomorrow.getTime() },
    { label: 'Next Monday, 9 am', until: nextMonday.getTime() },
  ];
}

function formatWhen(ms: number): string {
  return new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

function initialsOf(name: string | null | undefined): string {
  const words = (name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] || 'IG').slice(0, 2).toUpperCase();
}

function formatWindow(ms: number): string {
  if (ms <= 0) return 'Expired';
  const hrs = Math.floor(ms / 3_600_000);
  const mins = Math.floor((ms % 3_600_000) / 60_000);
  return `${hrs}h ${mins}m`;
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function LiveInbox({ projectId, initialSubscriberId = null }: LiveInboxProps) {
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [filter, setFilter] = useState<InboxFilter>('open');
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeSubId, setActiveSubId] = useState<string | null>(initialSubscriberId);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [leadDetails, setLeadDetails] = useState<LeadDetails | null>(null);
  const [replyText, setReplyText] = useState('');
  const [newTag, setNewTag] = useState('');
  const [confirmAction, setConfirmAction] = useState<'delete' | 'block' | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [showDetails, setShowDetails] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  // Resizable panel widths
  const [listWidth, setListWidth] = useState(280);
  const [detailsWidth, setDetailsWidth] = useState(290);
  const draggingRef = useRef<'list' | 'details' | null>(null);

  const loadThreads = async () => {
    const res = await api('/api/inbox/threads');
    if (res.ok) setThreads(await res.json());
  };

  const openThread = async (subId: string) => {
    setActiveSubId(subId);
    const res = await api(`/api/inbox/threads/${subId}`);
    if (res.ok) {
      const d = await res.json();
      setMessages(d.messages || []);
      setLeadDetails(d.lead || null);
    }
  };

  useEffect(() => {
    void loadThreads();
    if (initialSubscriberId) void openThread(initialSubscriberId);
  }, [initialSubscriberId]);

  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/inbox?project_id=${projectId}`);
    ws.onmessage = () => {
      void loadThreads();
      if (activeSubId) void openThread(activeSubId);
    };
    return () => ws.close();
  }, [activeSubId, projectId]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      if (draggingRef.current === 'list') {
        setListWidth((w) => Math.min(440, Math.max(220, w + e.movementX)));
      } else if (draggingRef.current === 'details') {
        setDetailsWidth((w) => Math.min(440, Math.max(230, w - e.movementX)));
      }
    };
    const onUp = () => {
      draggingRef.current = null;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const sendReply = async (attachmentUrl?: string) => {
    if (!activeSubId || (!replyText.trim() && !attachmentUrl)) return;
    const res = await api(`/api/inbox/threads/${activeSubId}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: replyText.trim() || ' ',
        attachment_url: attachmentUrl,
      }),
    });
    if (res.ok) {
      setReplyText('');
      await openThread(activeSubId);
    }
  };

  const handleUploadAttachment = async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await api('/api/media/upload', { method: 'POST', body: form });
    if (res.ok) {
      const data = await res.json();
      await sendReply(data.url);
    }
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSubId || !newTag.trim()) return;
    const res = await api(`/api/inbox/threads/${activeSubId}/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag: newTag.trim() }),
    });
    if (res.ok) {
      setNewTag('');
      await openThread(activeSubId);
    }
  };

  const setConversationStatus = async (next: ConversationStatus, snoozedUntil?: number) => {
    if (!activeSubId) return;
    setSnoozeOpen(false);
    const res = await api(`/api/inbox/threads/${activeSubId}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: next, snoozed_until: snoozedUntil ?? null }),
    });
    if (res.ok) {
      await loadThreads();
      await openThread(activeSubId);
    }
  };

  const deleteConversation = async () => {
    if (!activeSubId) return;
    setConfirmBusy(true);
    const res = await api(`/api/inbox/threads/${activeSubId}`, { method: 'DELETE' });
    setConfirmBusy(false);
    setConfirmAction(null);
    if (res.ok) {
      setActiveSubId(null);
      setLeadDetails(null);
      setMessages([]);
      setShowDetails(false);
      await loadThreads();
    }
  };

  const setBlocked = async (blocked: boolean) => {
    if (!activeSubId) return;
    setConfirmBusy(true);
    const res = await api(`/api/inbox/threads/${activeSubId}/block`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blocked }),
    });
    setConfirmBusy(false);
    setConfirmAction(null);
    if (res.ok) {
      await loadThreads();
      await openThread(activeSubId);
    }
  };

  const resumeBot = async () => {
    if (!activeSubId) return;
    const res = await api(`/api/inbox/threads/${activeSubId}/resume-bot`, { method: 'POST' });
    if (res.ok) await openThread(activeSubId);
  };

  const downloadTranscript = () => {
    if (!leadDetails) return;
    const who = leadDetails.username
      ? `@${leadDetails.username}`
      : leadDetails.first_name || leadDetails.subscriber_id;
    const roleLabel: Record<string, string> = { lead: who, bot: 'Bot', agent: 'Team' };
    const lines = [
      `Conversation with ${who}${leadDetails.email ? ` <${leadDetails.email}>` : ''}`,
      `Channel: ${leadDetails.channel === 'web' ? 'Website' : 'Instagram'}`,
      `Exported: ${new Date().toLocaleString()}`,
      '',
      ...messages.map(
        (m) => `[${new Date(m.created_at_ms).toLocaleString()}] ${roleLabel[m.role] ?? m.role}: ${m.text}`,
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `conversation-${who.replace(/[^\w@.-]+/g, '_')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredThreads = threads.filter((t) => {
    if (filter === 'blocked' ? t.status !== 'blocked' : t.status === 'blocked' || statusOf(t) !== filter)
      return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (t.username || '').toLowerCase().includes(q) ||
      (t.first_name || '').toLowerCase().includes(q) ||
      t.subscriber_id.toLowerCase().includes(q)
    );
  });

  const displayName = leadDetails?.username
    ? `@${leadDetails.username}`
    : leadDetails?.first_name || activeSubId || 'Conversation';

  const countIn = (st: ConversationStatus) =>
    threads.filter((t) => t.status !== 'blocked' && statusOf(t) === st).length;
  const filterOptions: { id: InboxFilter; label: string; shortLabel: string; count: number }[] = [
    { id: 'open', label: 'Open', shortLabel: 'Open', count: countIn('open') },
    { id: 'snoozed', label: 'Snoozed', shortLabel: 'Snoozed', count: countIn('snoozed') },
    { id: 'closed', label: 'Closed', shortLabel: 'Closed', count: countIn('closed') },
    {
      id: 'blocked',
      label: 'Blocked',
      shortLabel: 'Blocked',
      count: threads.filter((t) => t.status === 'blocked').length,
    },
  ];
  const activeStatus: ConversationStatus = leadDetails ? statusOf(leadDetails) : 'open';

  return (
    <div className="flex-1 flex min-w-0 min-h-0 h-full overflow-hidden select-none">
      {/* Pane 1: Inbox Filter Sub-Sidebar (Desktop lg+) */}
      <div className="hidden lg:flex w-52 shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex-col p-3 mr-1.5">
        <div className="flex items-center justify-between px-1 mb-3">
          <span className="text-sm font-semibold text-white">Inbox</span>
        </div>
        <div className="space-y-1 text-xs">
          {filterOptions.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg transition-colors ${
                filter === f.id
                  ? 'bg-[#262629] text-white font-medium'
                  : 'text-zinc-400 hover:bg-[#1c1c1f] hover:text-zinc-200'
              }`}
            >
              <span>{f.label}</span>
              <span className="px-1.5 py-0.5 rounded bg-[#1c1c1f] text-[10px] text-zinc-300">
                {f.count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Pane 2: Resizable Thread List */}
      <div
        style={{ '--list-w': `${listWidth}px` } as CSSProperties}
        className={`${
          activeSubId ? 'hidden md:flex' : 'flex'
        } w-full md:w-[var(--list-w)] shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex-col overflow-hidden`}
      >
        <div className="p-3 border-b border-[#262629] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-white">
              {filteredThreads.length} Open
            </span>
            <span className="text-[11px] text-zinc-500">Newest activity</span>
          </div>
          {/* Compact Filter Pills (Mobile & Tablet < lg) */}
          <div className="flex lg:hidden items-center gap-1.5 overflow-x-auto no-scrollbar">
            {filterOptions.map((f) => (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                className={`shrink-0 min-h-[32px] px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 transition-colors ${
                  filter === f.id
                    ? 'bg-[#262629] text-white font-medium'
                    : 'bg-[#1c1c1f] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <span>{f.shortLabel}</span>
                <span className="text-[10px] text-zinc-400">{f.count}</span>
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-3 md:top-2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search..."
              className="w-full min-h-[40px] md:min-h-0 bg-[#1c1c1f] border border-[#262629] rounded-lg pl-8 pr-2.5 py-1.5 text-base md:text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-600"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-[#262629]">
          {filteredThreads.map((t) => {
            const label = t.username ? `@${t.username}` : t.first_name || t.subscriber_id;
            const initials = initialsOf(t.username || t.first_name);
            return (
              <div
                key={t.subscriber_id}
                onClick={() => openThread(t.subscriber_id)}
                className={`p-3 cursor-pointer flex gap-2.5 items-start transition-colors ${
                  activeSubId === t.subscriber_id ? 'bg-[#1c1c1f]' : 'hover:bg-[#1c1c1f]/50'
                }`}
              >
                <div className="w-8 h-8 shrink-0 rounded-full bg-emerald-950 border border-emerald-800/60 flex items-center justify-center text-[11px] font-semibold text-emerald-300">
                  {initials}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-1">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="font-medium text-xs text-white truncate">{label}</span>
                      {t.channel === 'web' && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-sky-950 border border-sky-900 text-[9px] font-medium text-sky-300">
                          Website
                        </span>
                      )}
                      {t.needs_human && (
                        <span title="The bot handed this chat to your team" className="shrink-0 px-1.5 py-px rounded bg-amber-950 border border-amber-900 text-[9px] font-medium text-amber-300">
                          Needs reply
                        </span>
                      )}
                    </span>
                    {t.channel !== 'web' && (
                      <span className="text-[10px] text-zinc-500 shrink-0">
                        {formatWindow(t.window_remaining_ms)}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-zinc-400 truncate mt-0.5">{plainPreview(t.last_message)}</div>
                </div>
              </div>
            );
          })}
          {filteredThreads.length === 0 && (
            <div className="h-full flex flex-col items-center justify-center p-6 text-center text-zinc-500">
              <Inbox className="w-7 h-7 mb-2 text-zinc-600" />
              <div className="text-xs font-medium text-zinc-400">No conversations found</div>
              <div className="text-[11px] text-zinc-600 mt-0.5">Try adjusting filters</div>
            </div>
          )}
        </div>
      </div>

      {/* VS Code-style 3-dot Drag Resizer: Thread List <-> Chat */}
      <div
        onMouseDown={() => {
          draggingRef.current = 'list';
          document.body.style.cursor = 'col-resize';
        }}
        title="Drag to resize"
        className="hidden md:flex w-1.5 shrink-0 cursor-col-resize flex-col items-center justify-center gap-0.5 group"
      >
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
      </div>

      {/* Pane 3: Main Chat Window */}
      <div
        key={activeSubId ?? 'empty'}
        className={`${
          activeSubId ? 'flex apple-enter' : 'hidden md:flex'
        } flex-1 min-w-0 md:min-w-[280px] bg-[#141416] border border-[#262629] rounded-xl flex-col overflow-hidden select-text`}
      >
        {activeSubId ? (
          <>
            <div className="px-3 md:px-4 py-2.5 md:py-3 border-b border-[#262629] flex justify-between items-center gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  aria-label="Back to conversations"
                  onClick={() => {
                    setActiveSubId(null);
                    setShowDetails(false);
                  }}
                  className="md:hidden min-w-[36px] min-h-[36px] shrink-0 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] flex items-center justify-center text-zinc-300"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <span className="text-sm font-semibold text-white truncate">{displayName}</span>
                <span
                  className={`shrink-0 text-[10px] px-2 py-0.5 rounded-full font-medium border ${
                    activeStatus === 'closed'
                      ? 'bg-zinc-900 text-zinc-400 border-zinc-700'
                      : activeStatus === 'snoozed'
                        ? 'bg-sky-950/70 text-sky-300 border-sky-800/50'
                        : 'bg-emerald-950/70 text-emerald-300 border-emerald-800/50'
                  }`}
                >
                  {activeStatus === 'closed'
                    ? 'Closed'
                    : activeStatus === 'snoozed'
                      ? `Snoozed${leadDetails?.snoozed_until ? ` until ${formatWhen(leadDetails.snoozed_until)}` : ''}`
                      : 'Open'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
                {activeStatus === 'closed' ? (
                  <button
                    onClick={() => setConversationStatus('open')}
                    className="flex items-center gap-1.5 min-h-[36px] md:min-h-0 text-xs px-2.5 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-zinc-200"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Reopen</span>
                  </button>
                ) : (
                  <>
                    <div className="relative">
                      <button
                        onClick={() => setSnoozeOpen((v) => !v)}
                        aria-haspopup="menu"
                        aria-expanded={snoozeOpen}
                        title="Snooze: hide this conversation until later"
                        className="flex items-center gap-1.5 min-h-[36px] md:min-h-0 text-xs px-2.5 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-zinc-200"
                      >
                        <AlarmClock className="w-3.5 h-3.5 text-sky-400" />
                        <span className="hidden sm:inline">Snooze</span>
                      </button>
                      {snoozeOpen && (
                        <div
                          role="menu"
                          className="absolute right-0 mt-1 z-20 w-48 rounded-lg border border-[#262629] bg-[#141416] shadow-xl py-1"
                        >
                          {snoozeOptions().map((o) => (
                            <button
                              key={o.label}
                              role="menuitem"
                              onClick={() => setConversationStatus('snoozed', o.until)}
                              className="w-full text-left px-3 py-2 text-xs text-zinc-200 hover:bg-[#262629]"
                            >
                              {o.label}
                              <span className="block text-[10px] text-zinc-500">{formatWhen(o.until)}</span>
                            </button>
                          ))}
                          <div className="px-3 pt-1 pb-1.5 text-[10px] text-zinc-500 border-t border-[#262629] mt-1">
                            Comes back sooner if they reply.
                          </div>
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => setConversationStatus('closed')}
                      title="Close: mark this conversation as done"
                      className="flex items-center gap-1.5 min-h-[36px] md:min-h-0 text-xs px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Close</span>
                    </button>
                  </>
                )}
                <button
                  aria-label={showDetails ? 'Hide details' : 'Show details'}
                  title={showDetails ? 'Hide details' : 'Show details'}
                  onClick={() => setShowDetails((v) => !v)}
                  className="min-w-[36px] min-h-[36px] md:min-w-0 md:min-h-0 p-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-zinc-300 flex items-center justify-center"
                >
                  {showDetails ? (
                    <PanelRightClose className="w-4 h-4" />
                  ) : (
                    <PanelRightOpen className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex-1 p-3 md:p-4 overflow-y-auto space-y-4 bg-[#0a0a0a]/40">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.role === 'lead' ? 'items-start' : 'items-end'}`}
                >
                  <div
                    className={`max-w-[85%] sm:max-w-md px-3.5 py-2.5 rounded-xl text-sm break-words ${
                      m.role === 'lead'
                        ? 'bg-[#1c1c1f] border border-[#262629] text-zinc-100'
                        : 'bg-[#1b2e28] border border-emerald-800/40 text-zinc-100'
                    }`}
                  >
                    {m.role === 'lead' ? (
                      <span className="whitespace-pre-wrap">{m.text}</span>
                    ) : (
                      <FormattedText text={m.text} />
                    )}
                  </div>
                  <span className="text-[10px] text-zinc-500 mt-1 px-1">
                    {formatTime(m.created_at_ms)}
                  </span>
                </div>
              ))}
            </div>

            {/* Composer Card */}
            <div className="p-2.5 md:p-3 border-t border-[#262629] bg-[#141416]">
              <div className="bg-[#1c1c1f] border border-[#262629] rounded-xl p-2.5 space-y-2">
                <textarea
                  rows={2}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || !e.shiftKey)) {
                      e.preventDefault();
                      void sendReply();
                    }
                  }}
                  placeholder="Shift + Enter for new line. Enter to send..."
                  className="w-full bg-transparent text-base md:text-sm text-white placeholder-zinc-500 resize-none focus:outline-none"
                />
                <div className="flex items-center justify-between pt-1 border-t border-[#262629]">
                  <label
                    title="Attach image via Cloudinary"
                    className="min-w-[36px] min-h-[36px] md:min-w-0 md:min-h-0 p-1.5 rounded-lg hover:bg-[#262629] text-zinc-400 hover:text-white cursor-pointer flex items-center justify-center"
                  >
                    <Paperclip className="w-4 h-4" />
                    <input
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadAttachment(f);
                      }}
                    />
                  </label>
                  <button
                    onClick={() => void sendReply()}
                    className="flex items-center gap-1.5 min-h-[36px] md:min-h-0 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium px-3.5 py-1.5 rounded-lg transition-colors"
                  >
                    Send <Send className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center text-zinc-500 text-xs">
            Select a conversation from the left panel.
          </div>
        )}
      </div>

      {/* Pane 4: Resizable Right-Side Contact Details Card (inline on lg+, drawer on < lg) */}
      {activeSubId && showDetails && leadDetails && (
        <>
          <div
            onMouseDown={() => {
              draggingRef.current = 'details';
              document.body.style.cursor = 'col-resize';
            }}
            title="Drag to resize"
            className="hidden lg:flex w-1.5 shrink-0 cursor-col-resize flex-col items-center justify-center gap-0.5 group"
          >
            <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
            <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
            <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
          </div>
          <div
            onClick={() => setShowDetails(false)}
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] p-1.5 sm:p-3 flex justify-end apple-backdrop lg:static lg:inset-auto lg:z-auto lg:bg-transparent lg:backdrop-blur-none lg:p-0"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{ '--details-w': `${detailsWidth}px` } as CSSProperties}
              className="w-80 max-w-full lg:w-[var(--details-w)] h-full shrink-0 bg-[#141416] border border-[#262629] rounded-xl shadow-2xl lg:shadow-none flex flex-col overflow-y-auto select-text apple-drawer-right"
            >
              <div className="px-4 py-3 border-b border-[#262629] text-xs font-semibold text-white flex items-center justify-between shrink-0">
                <span>Details</span>
                <button
                  type="button"
                  aria-label="Close details"
                  onClick={() => setShowDetails(false)}
                  className="lg:hidden min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg bg-[#1c1c1f] border border-[#262629] text-zinc-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-3 space-y-3">
                <div className="bg-[#1c1c1f] border border-[#262629] rounded-xl p-3.5 space-y-3">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 shrink-0 rounded-full bg-emerald-950 border border-emerald-800/60 flex items-center justify-center text-sm font-bold text-emerald-300">
                      {initialsOf(leadDetails.username || leadDetails.first_name)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-semibold text-white truncate">{displayName}</span>
                        {leadDetails.email && (
                          <span
                            title={
                              leadDetails.identity_verified
                                ? 'Your website confirmed who this is'
                                : 'Typed by the visitor; not confirmed by your website'
                            }
                            className={`shrink-0 px-1.5 py-px rounded text-[9px] font-medium border ${
                              leadDetails.identity_verified
                                ? 'bg-emerald-950 border-emerald-900 text-emerald-300'
                                : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                            }`}
                          >
                            {leadDetails.identity_verified ? 'Verified' : 'Unverified'}
                          </span>
                        )}
                      </div>
                      {leadDetails.email ? (
                        <a href={`mailto:${leadDetails.email}`} className="block text-[11px] text-sky-400 hover:underline mt-0.5 break-all">
                          {leadDetails.email}
                        </a>
                      ) : leadDetails.channel !== 'web' ? (
                        <div className="text-[11px] text-zinc-500 font-mono mt-0.5 break-all">
                          {leadDetails.subscriber_id}
                        </div>
                      ) : (
                        <div className="text-[11px] text-zinc-500 mt-0.5">Anonymous website visitor</div>
                      )}
                    </div>
                  </div>
                  <div className="space-y-2 text-xs text-zinc-400 pt-2 border-t border-[#262629]">
                    {leadDetails.page_url && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-400 shrink-0">Page</span>
                        <a href={leadDetails.page_url} target="_blank" rel="noreferrer" title={leadDetails.page_url} className="text-sky-400 hover:underline truncate">
                          {leadDetails.page_url.replace(/^https?:\/\//, '')}
                        </a>
                      </div>
                    )}
                    {leadDetails.channel !== 'web' && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-zinc-400">
                          <Clock className="w-3.5 h-3.5 text-zinc-500" />
                          24h Window
                        </span>
                        <span className="text-zinc-200 font-medium">
                          {formatWindow(leadDetails.window_remaining_ms)}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-zinc-400">Stage</span>
                      <span className="px-2 py-0.5 rounded-md bg-[#141416] border border-[#262629] text-zinc-200">
                        {leadDetails.stage}
                      </span>
                    </div>
                    {leadDetails.status === 'blocked' ? (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-400">Bot &amp; automations</span>
                        <span className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-950/50 border border-rose-900/60 text-rose-300">
                          <Ban className="w-3 h-3" /> Blocked
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-400">Bot &amp; automations</span>
                        <button
                          onClick={async () => {
                            const res = await api(`/api/inbox/threads/${activeSubId}/toggle-pause`, {
                              method: 'POST',
                            });
                            if (res.ok && activeSubId) await openThread(activeSubId);
                          }}
                          title={
                            leadDetails.status === 'paused'
                              ? 'Paused: the bot and flows won’t reply. Click to resume.'
                              : 'Active: the bot and flows can reply. Click to pause.'
                          }
                          className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#141416] border border-[#262629] text-zinc-200 hover:bg-[#262629]"
                        >
                          {leadDetails.status === 'paused' ? (
                            <>
                              <PlayCircle className="w-3 h-3 text-emerald-400" /> Paused
                            </>
                          ) : (
                            <>
                              <PauseCircle className="w-3 h-3 text-amber-400" /> Active
                            </>
                          )}
                        </button>
                      </div>
                    )}
                    {leadDetails.status === 'active' && leadDetails.bot_paused_until && (
                      <div className="rounded-lg bg-amber-950/30 border border-amber-900/50 px-2.5 py-2 text-[11px] text-amber-200 space-y-1.5">
                        <div className="flex items-start gap-1.5">
                          <Bot className="w-3.5 h-3.5 shrink-0 mt-px" />
                          <span>
                            Bot is quiet until {formatWhen(leadDetails.bot_paused_until)} because a teammate replied.
                          </span>
                        </div>
                        <button onClick={resumeBot} className="text-amber-100 underline underline-offset-2 hover:text-white">
                          Let the bot reply again now
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Tags Section */}
                <div className="bg-[#1c1c1f] border border-[#262629] rounded-xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-zinc-200">
                    <span className="flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5 text-zinc-400" /> Tags
                    </span>
                    <ChevronDown className="w-3.5 h-3.5 text-zinc-500" />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {leadDetails.tags.map((tag) => (
                      <span
                        key={tag}
                        className="text-[11px] px-2 py-0.5 rounded-full bg-[#141416] border border-[#262629] text-zinc-200"
                      >
                        {tag}
                      </span>
                    ))}
                    {leadDetails.tags.length === 0 && (
                      <span className="text-[11px] text-zinc-500">No tags yet</span>
                    )}
                  </div>
                  <form onSubmit={handleAddTag} className="flex gap-1.5 pt-1">
                    <input
                      value={newTag}
                      onChange={(e) => setNewTag(e.target.value)}
                      placeholder="Add tag..."
                      className="flex-1 min-w-0 min-h-[36px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-lg px-2.5 py-1 text-base md:text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-600"
                    />
                    <button className="px-3 py-1 min-h-[36px] md:min-h-0 rounded-lg bg-[#262629] hover:bg-zinc-700 text-xs text-white shrink-0">
                      Add
                    </button>
                  </form>
                </div>

                {/* Actions */}
                <div className="bg-[#1c1c1f] border border-[#262629] rounded-xl p-1.5">
                  <button
                    onClick={downloadTranscript}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-zinc-200 hover:bg-[#262629]"
                  >
                    <Download className="w-3.5 h-3.5 text-zinc-400" /> Download transcript
                  </button>
                  <button
                    onClick={() => {
                      if (leadDetails.status === 'blocked') {
                        void setBlocked(false);
                      } else {
                        setConfirmAction('block');
                      }
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-zinc-200 hover:bg-[#262629]"
                  >
                    <Ban className="w-3.5 h-3.5 text-zinc-400" />
                    {leadDetails.status === 'blocked' ? 'Unblock contact' : 'Block contact (spam)'}
                  </button>
                  <button
                    onClick={() => setConfirmAction('delete')}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-rose-300 hover:bg-rose-950/40"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete conversation
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {confirmAction !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="inbox-confirm-title"
          onClick={() => !confirmBusy && setConfirmAction(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !confirmBusy) setConfirmAction(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-[#141416] border border-[#262629] rounded-2xl p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start gap-3">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  confirmAction === 'delete'
                    ? 'bg-rose-950/70 border border-rose-900/60 text-rose-400'
                    : 'bg-amber-950/70 border border-amber-900/60 text-amber-400'
                }`}
              >
                {confirmAction === 'delete' ? (
                  <Trash2 className="w-4 h-4" />
                ) : (
                  <Ban className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0">
                <h3 id="inbox-confirm-title" className="text-sm font-semibold text-white">
                  {confirmAction === 'delete' ? 'Delete conversation?' : 'Block this contact?'}
                </h3>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                  {confirmAction === 'delete'
                    ? 'This will permanently delete this conversation and all its messages. This can’t be undone.'
                    : 'The bot and flows will stop replying, and their chats will move to Blocked.'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmAction(null)}
                className="px-3.5 py-2 rounded-lg text-xs font-medium text-zinc-300 bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                autoFocus
                disabled={confirmBusy}
                onClick={() => {
                  if (confirmAction === 'delete') void deleteConversation();
                  else void setBlocked(true);
                }}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold text-white disabled:opacity-50 ${
                  confirmAction === 'delete'
                    ? 'bg-rose-600 hover:bg-rose-500'
                    : 'bg-amber-600 hover:bg-amber-500'
                }`}
              >
                {confirmBusy
                  ? confirmAction === 'delete'
                    ? 'Deleting…'
                    : 'Blocking…'
                  : confirmAction === 'delete'
                    ? 'Delete'
                    : 'Block'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
