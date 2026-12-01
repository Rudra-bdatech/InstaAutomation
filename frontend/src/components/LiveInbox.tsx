import { useEffect, useRef, useState } from 'react';
import {
  Inbox,
  Search,
  Send,
  PauseCircle,
  PlayCircle,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  Clock,
  Tag,
  ChevronDown,
} from 'lucide-react';

interface ThreadItem {
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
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
  status: string;
  stage: string;
  window_remaining_ms: number;
  tags: string[];
}

interface LiveInboxProps {
  initialSubscriberId?: string | null;
}

type InboxFilter = 'all' | 'active' | 'paused';

function formatWindow(ms: number): string {
  if (ms <= 0) return 'Expired';
  const hrs = Math.floor(ms / 3_600_000);
  const mins = Math.floor((ms % 3_600_000) / 60_000);
  return `${hrs}h ${mins}m`;
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function LiveInbox({ initialSubscriberId = null }: LiveInboxProps) {
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [search, setSearch] = useState('');
  const [activeSubId, setActiveSubId] = useState<string | null>(initialSubscriberId);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [leadDetails, setLeadDetails] = useState<LeadDetails | null>(null);
  const [replyText, setReplyText] = useState('');
  const [newTag, setNewTag] = useState('');
  const [showDetails, setShowDetails] = useState(true);

  // Resizable panel widths
  const [listWidth, setListWidth] = useState(280);
  const [detailsWidth, setDetailsWidth] = useState(290);
  const draggingRef = useRef<'list' | 'details' | null>(null);

  const loadThreads = async () => {
    const res = await fetch('/api/inbox/threads');
    if (res.ok) setThreads(await res.json());
  };

  const openThread = async (subId: string) => {
    setActiveSubId(subId);
    const res = await fetch(`/api/inbox/threads/${subId}`);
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
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/inbox`);
    ws.onmessage = () => {
      void loadThreads();
      if (activeSubId) void openThread(activeSubId);
    };
    return () => ws.close();
  }, [activeSubId]);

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
    const res = await fetch(`/api/inbox/threads/${activeSubId}/reply`, {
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
    const res = await fetch('/api/media/upload', { method: 'POST', body: form });
    if (res.ok) {
      const data = await res.json();
      await sendReply(data.url);
    }
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSubId || !newTag.trim()) return;
    const res = await fetch(`/api/inbox/threads/${activeSubId}/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag: newTag.trim() }),
    });
    if (res.ok) {
      setNewTag('');
      await openThread(activeSubId);
    }
  };

  const filteredThreads = threads.filter((t) => {
    if (filter !== 'all' && t.status !== filter) return false;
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

  return (
    <div className="flex-1 flex min-w-0 h-full overflow-hidden select-none">
      {/* Pane 1: Inbox Filter Sub-Sidebar */}
      <div className="w-52 shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex flex-col p-3 mr-1.5">
        <div className="flex items-center justify-between px-1 mb-3">
          <span className="text-sm font-semibold text-white">Inbox</span>
        </div>
        <div className="space-y-1 text-xs">
          {[
            { id: 'all', label: 'All Conversations', count: threads.length },
            {
              id: 'active',
              label: 'Active',
              count: threads.filter((t) => t.status === 'active').length,
            },
            {
              id: 'paused',
              label: 'Paused',
              count: threads.filter((t) => t.status === 'paused').length,
            },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id as InboxFilter)}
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
        style={{ width: listWidth }}
        className="shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex flex-col overflow-hidden"
      >
        <div className="p-3 border-b border-[#262629] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-white">
              {filteredThreads.length} Open
            </span>
            <span className="text-[11px] text-zinc-500">Newest activity</span>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search..."
              className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-600"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-[#262629]">
          {filteredThreads.map((t) => {
            const label = t.username ? `@${t.username}` : t.first_name || t.subscriber_id;
            const initials = (t.username || t.first_name || 'IG').slice(0, 2).toUpperCase();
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
                    <span className="font-medium text-xs text-white truncate">{label}</span>
                    <span className="text-[10px] text-zinc-500 shrink-0">
                      {formatWindow(t.window_remaining_ms)}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-400 truncate mt-0.5">{t.last_message}</div>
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
        className="w-1.5 shrink-0 cursor-col-resize flex flex-col items-center justify-center gap-0.5 group"
      >
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
      </div>

      {/* Pane 3: Main Chat Window */}
      <div className="flex-1 min-w-[280px] bg-[#141416] border border-[#262629] rounded-xl flex flex-col overflow-hidden select-text">
        {activeSubId ? (
          <>
            <div className="px-4 py-3 border-b border-[#262629] flex justify-between items-center">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-sm font-semibold text-white truncate">{displayName}</span>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                    leadDetails?.status === 'paused'
                      ? 'bg-amber-950/70 text-amber-300 border border-amber-800/50'
                      : 'bg-emerald-950/70 text-emerald-300 border border-emerald-800/50'
                  }`}
                >
                  {leadDetails?.status === 'paused' ? 'Paused' : 'Open'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={async () => {
                    const res = await fetch(`/api/inbox/threads/${activeSubId}/toggle-pause`, {
                      method: 'POST',
                    });
                    if (res.ok) await openThread(activeSubId);
                  }}
                  className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-zinc-200"
                >
                  {leadDetails?.status === 'paused' ? (
                    <>
                      <PlayCircle className="w-3.5 h-3.5 text-emerald-400" /> Resume
                    </>
                  ) : (
                    <>
                      <PauseCircle className="w-3.5 h-3.5 text-amber-400" /> Pause
                    </>
                  )}
                </button>
                <button
                  title={showDetails ? 'Hide details' : 'Show details'}
                  onClick={() => setShowDetails((v) => !v)}
                  className="p-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-zinc-300"
                >
                  {showDetails ? (
                    <PanelRightClose className="w-4 h-4" />
                  ) : (
                    <PanelRightOpen className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex-1 p-4 overflow-y-auto space-y-4 bg-[#0a0a0a]/40">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.role === 'lead' ? 'items-start' : 'items-end'}`}
                >
                  <div
                    className={`max-w-md px-3.5 py-2.5 rounded-xl text-sm ${
                      m.role === 'lead'
                        ? 'bg-[#1c1c1f] border border-[#262629] text-zinc-100'
                        : 'bg-white text-[#0a0a0a] font-medium'
                    }`}
                  >
                    {m.text}
                  </div>
                  <span className="text-[10px] text-zinc-500 mt-1 px-1">
                    {formatTime(m.created_at_ms)}
                  </span>
                </div>
              ))}
            </div>

            {/* Composer Card */}
            <div className="p-3 border-t border-[#262629] bg-[#141416]">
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
                  className="w-full bg-transparent text-sm text-white placeholder-zinc-500 resize-none focus:outline-none"
                />
                <div className="flex items-center justify-between pt-1 border-t border-[#262629]">
                  <label
                    title="Attach image via Cloudinary"
                    className="p-1.5 rounded-lg hover:bg-[#262629] text-zinc-400 hover:text-white cursor-pointer"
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
                    className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium px-3.5 py-1.5 rounded-lg transition-colors"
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

      {/* Pane 4: Resizable Right-Side Contact Details Card */}
      {activeSubId && showDetails && leadDetails && (
        <>
          <div
            onMouseDown={() => {
              draggingRef.current = 'details';
              document.body.style.cursor = 'col-resize';
            }}
            title="Drag to resize"
            className="w-1.5 shrink-0 cursor-col-resize flex flex-col items-center justify-center gap-0.5 group"
          >
            <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
            <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
            <span className="w-0.5 h-0.5 rounded-full bg-zinc-600 group-hover:bg-zinc-300 transition-colors" />
          </div>
          <div
            style={{ width: detailsWidth }}
            className="shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex flex-col overflow-y-auto select-text"
          >
            <div className="px-4 py-3 border-b border-[#262629] text-xs font-semibold text-white">
              Details
            </div>
            <div className="p-4 border-b border-[#262629] space-y-3">
              <div className="w-12 h-12 rounded-full bg-emerald-950 border border-emerald-800/60 flex items-center justify-center text-base font-bold text-emerald-300">
                {(leadDetails.username || leadDetails.first_name || 'IG')
                  .slice(0, 2)
                  .toUpperCase()}
              </div>
              <div>
                <div className="text-sm font-semibold text-white">{displayName}</div>
                <div className="text-[11px] text-zinc-500 font-mono mt-0.5">
                  {leadDetails.subscriber_id}
                </div>
              </div>
              <div className="space-y-1.5 text-xs text-zinc-400 pt-1">
                <div className="flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5 text-zinc-500" />
                  <span>24h Window: {formatWindow(leadDetails.window_remaining_ms)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-zinc-500">Stage:</span>
                  <span className="px-2 py-0.5 rounded bg-[#1c1c1f] border border-[#262629] text-zinc-200">
                    {leadDetails.stage}
                  </span>
                </div>
              </div>
            </div>

            {/* Tags Section */}
            <div className="p-4 border-b border-[#262629] space-y-2.5">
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
                    className="text-[11px] px-2 py-0.5 rounded-full bg-[#1c1c1f] border border-[#262629] text-zinc-200"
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
                  className="flex-1 bg-[#1c1c1f] border border-[#262629] rounded-lg px-2.5 py-1 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-600"
                />
                <button className="px-2.5 py-1 rounded-lg bg-[#262629] hover:bg-zinc-700 text-xs text-white">
                  Add
                </button>
              </form>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
