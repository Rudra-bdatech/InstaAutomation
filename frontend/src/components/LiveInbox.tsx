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
  Plus,
  ArrowUp,
  Globe,
  Instagram,
  Zap,
  Loader2,
  Mail,
  Phone,
  Monitor,
  Smartphone,
  Pencil,
  ShieldCheck,
  ShieldQuestion,
  Copy,
  Check,
  Link2,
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

interface LeadNote {
  id: string;
  author: string;
  text: string;
  created_at_ms: number;
}

interface LeadDetails {
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
  email?: string | null;
  phone?: string | null;
  identity_verified?: boolean;
  page_url?: string | null;
  visited_pages?: string[];
  user_agent?: string | null;
  ip_address?: string | null;
  notes?: LeadNote[];
  channel?: string;
  conversation_status?: ConversationStatus;
  snoozed_until?: number | null;
  bot_paused_until?: number | null;
  created_at_ms?: number | null;
  closed_at?: number | null;
  first_reply_at?: number | null;
  last_reply_at?: number | null;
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

function formatDayLabel(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const startOfDay = (dt: Date) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

function formatRelative(ms: number): string {
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 60_000) return 'less than a minute ago';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatFullDate(ms: number | null | undefined): string {
  if (!ms) return '-';
  return new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const STAGE_OPTIONS = ['opener', 'new', 'interested', 'qualified', 'customer'];

const QUICK_REPLIES: { cmd: string; label: string; text: string }[] = [
  { cmd: '/hello', label: 'Warm greeting', text: 'Hi! Thanks for reaching out. How can I help you today?' },
  { cmd: '/pricing', label: 'Plans & pricing', text: 'You can view all our plans and pricing details on our website—let me know which tier fits your team best!' },
  { cmd: '/demo', label: 'Book a quick demo', text: 'Happy to walk you through a quick demo. What day and time works best for you?' },
  { cmd: '/followup', label: 'Friendly follow-up', text: 'Just checking in to see if you had any questions about what we shared earlier!' },
  { cmd: '/closing', label: 'Wrap up conversation', text: 'Glad I could help! Feel free to reach back out anytime if you need anything else.' },
];

export function LiveInbox({ projectId, initialSubscriberId = null }: LiveInboxProps) {
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [filter, setFilter] = useState<InboxFilter>('open');
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeSubId, setActiveSubId] = useState<string | null>(initialSubscriberId);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [leadDetails, setLeadDetails] = useState<LeadDetails | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [newTag, setNewTag] = useState('');
  const [confirmAction, setConfirmAction] = useState<'delete' | 'block' | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [editingContact, setEditingContact] = useState(false);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [addingNote, setAddingNote] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [openSections, setOpenSections] = useState({
    actions: false,
    info: true,
    tags: true,
    pages: false,
    notes: true,
    conversations: false,
  });
  const [showDetails, setShowDetails] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSubId, messages.length]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, Math.max(40, el.scrollHeight))}px`;
  }, [replyText]);

  const sendReply = async (attachmentUrl?: string) => {
    if (!activeSubId || (!replyText.trim() && !attachmentUrl) || sending) return;
    setSending(true);
    try {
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
    } finally {
      setSending(false);
    }
  };

  const handleUploadAttachment = async (file: File) => {
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await api('/api/media/upload', { method: 'POST', body: form });
      if (res.ok) {
        const data = await res.json();
        await sendReply(data.url);
      }
    } finally {
      setUploading(false);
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

  const removeTag = async (tag: string) => {
    if (!activeSubId) return;
    const res = await api(`/api/inbox/threads/${activeSubId}/tags/${encodeURIComponent(tag)}`, {
      method: 'DELETE',
    });
    if (res.ok) await openThread(activeSubId);
  };

  const startEditContact = () => {
    if (!leadDetails) return;
    setEditName(leadDetails.first_name || '');
    setEditEmail(leadDetails.email || '');
    setEditPhone(leadDetails.phone || '');
    setEditingContact(true);
  };

  const saveContactEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSubId || savingContact) return;
    setSavingContact(true);
    try {
      const res = await api(`/api/inbox/threads/${activeSubId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          first_name: editName,
          email: editEmail,
          phone: editPhone,
        }),
      });
      if (res.ok) {
        setEditingContact(false);
        await loadThreads();
        await openThread(activeSubId);
      }
    } finally {
      setSavingContact(false);
    }
  };

  const saveStage = async (stage: string) => {
    if (!activeSubId) return;
    const res = await api(`/api/inbox/threads/${activeSubId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage }),
    });
    if (res.ok) {
      await loadThreads();
      await openThread(activeSubId);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSubId || !noteText.trim() || savingNote) return;
    setSavingNote(true);
    try {
      const res = await api(`/api/inbox/threads/${activeSubId}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: noteText.trim() }),
      });
      if (res.ok) {
        setNoteText('');
        setAddingNote(false);
        await openThread(activeSubId);
      }
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!activeSubId) return;
    const res = await api(`/api/inbox/threads/${activeSubId}/notes/${noteId}`, {
      method: 'DELETE',
    });
    if (res.ok) await openThread(activeSubId);
  };

  const copyValue = (key: string, val: string) => {
    void navigator.clipboard?.writeText(val);
    setCopiedField(key);
    setTimeout(() => setCopiedField((cur) => (cur === key ? null : cur)), 1600);
  };

  const toggleSection = (key: keyof typeof openSections) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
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
  const slashQuery = replyText.startsWith('/') ? replyText.slice(1).trim().toLowerCase() : '';
  const slashOpen = replyText.startsWith('/') && !replyText.includes('\n');
  const slashMatches = slashOpen
    ? QUICK_REPLIES.filter(
        (q) =>
          q.cmd.toLowerCase().includes(slashQuery) ||
          q.label.toLowerCase().includes(slashQuery) ||
          q.text.toLowerCase().includes(slashQuery)
      )
    : [];

  const applyQuickReply = (text: string) => {
    setReplyText(text);
    setSlashIndex(0);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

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
        } flex-1 min-w-0 md:min-w-[280px] bg-[#0f1012] border border-white/[0.07] rounded-xl flex-col overflow-hidden select-text`}
      >
        {activeSubId ? (
          <>
            {/* Antigravity-inspired Clean Glass Header */}
            <div className="px-3.5 md:px-5 py-3 border-b border-white/[0.06] bg-[#131417]/90 backdrop-blur-md flex justify-between items-center gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  aria-label="Back to conversations"
                  onClick={() => {
                    setActiveSubId(null);
                    setShowDetails(false);
                  }}
                  className="md:hidden min-w-[36px] min-h-[36px] shrink-0 rounded-lg bg-[#1c1d21] hover:bg-[#25262b] border border-white/[0.08] flex items-center justify-center text-zinc-300"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="w-8 h-8 rounded-full bg-emerald-950/90 border border-emerald-700/40 flex items-center justify-center text-[11px] font-semibold text-emerald-300 shrink-0">
                  {initialsOf(leadDetails?.username || leadDetails?.first_name)}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[13.5px] font-semibold text-white truncate">{displayName}</span>
                    <span
                      className={`shrink-0 inline-flex items-center gap-1.5 text-[10px] px-2 py-0.5 rounded-full font-medium border ${
                        activeStatus === 'closed'
                          ? 'bg-zinc-900/90 text-zinc-400 border-white/[0.08]'
                          : activeStatus === 'snoozed'
                            ? 'bg-sky-950/60 text-sky-300 border-sky-500/25'
                            : 'bg-emerald-950/60 text-emerald-300 border-emerald-500/25'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          activeStatus === 'closed'
                            ? 'bg-zinc-500'
                            : activeStatus === 'snoozed'
                              ? 'bg-sky-400'
                              : 'bg-emerald-400'
                        }`}
                      />
                      {activeStatus === 'closed'
                        ? 'Closed'
                        : activeStatus === 'snoozed'
                          ? `Snoozed${leadDetails?.snoozed_until ? ` until ${formatWhen(leadDetails.snoozed_until)}` : ''}`
                          : 'Open'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 truncate">
                    {leadDetails?.channel === 'web' ? (
                      <Globe className="w-3 h-3 text-sky-400/80 shrink-0" />
                    ) : (
                      <Instagram className="w-3 h-3 text-pink-400/80 shrink-0" />
                    )}
                    <span className="truncate">
                      {leadDetails?.email || (leadDetails?.channel === 'web' ? 'Website visitor' : 'Instagram DM')}
                    </span>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
                {activeStatus === 'closed' ? (
                  <button
                    onClick={() => setConversationStatus('open')}
                    className="flex items-center gap-1.5 min-h-[34px] md:min-h-0 text-xs px-2.5 py-1.5 rounded-lg bg-[#1c1d21] hover:bg-[#25262b] border border-white/[0.08] text-zinc-200 transition-colors"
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
                        className="flex items-center gap-1.5 min-h-[34px] md:min-h-0 text-xs px-2.5 py-1.5 rounded-lg bg-[#1c1d21] hover:bg-[#25262b] border border-white/[0.08] text-zinc-200 transition-colors"
                      >
                        <AlarmClock className="w-3.5 h-3.5 text-sky-400" />
                        <span className="hidden sm:inline">Snooze</span>
                      </button>
                      {snoozeOpen && (
                        <div
                          role="menu"
                          className="absolute right-0 mt-1.5 z-20 w-48 rounded-xl border border-white/[0.08] bg-[#16171b]/95 backdrop-blur-xl shadow-2xl py-1"
                        >
                          {snoozeOptions().map((o) => (
                            <button
                              key={o.label}
                              role="menuitem"
                              onClick={() => setConversationStatus('snoozed', o.until)}
                              className="w-full text-left px-3 py-2 text-xs text-zinc-200 hover:bg-white/[0.06]"
                            >
                              {o.label}
                              <span className="block text-[10px] text-zinc-500">{formatWhen(o.until)}</span>
                            </button>
                          ))}
                          <div className="px-3 pt-1 pb-1.5 text-[10px] text-zinc-500 border-t border-white/[0.06] mt-1">
                            Comes back sooner if they reply.
                          </div>
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => setConversationStatus('closed')}
                      title="Close: mark this conversation as done"
                      className="flex items-center gap-1.5 min-h-[34px] md:min-h-0 text-xs px-3 py-1.5 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 text-white font-medium transition-colors"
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
                  className="min-w-[34px] min-h-[34px] md:min-w-0 md:min-h-0 p-1.5 rounded-lg bg-[#1c1d21] hover:bg-[#25262b] border border-white/[0.08] text-zinc-300 flex items-center justify-center transition-colors"
                >
                  {showDetails ? (
                    <PanelRightClose className="w-4 h-4" />
                  ) : (
                    <PanelRightOpen className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {/* Message Stream */}
            <div className="flex-1 px-3 md:px-6 py-4 md:py-5 overflow-y-auto bg-[#0b0c0e]">
              <div className="max-w-3xl mx-auto w-full space-y-4">
                {messages.length === 0 ? (
                  <div className="py-16 text-center text-xs text-zinc-500">
                    No messages in this conversation yet.
                  </div>
                ) : (
                  messages.map((m, idx) => {
                    const prev = idx > 0 ? messages[idx - 1] : null;
                    const dayLabel = formatDayLabel(m.created_at_ms);
                    const prevDayLabel = prev ? formatDayLabel(prev.created_at_ms) : null;
                    const showDay = dayLabel !== prevDayLabel;
                    const isLead = m.role === 'lead';

                    return (
                      <div key={m.id} className="space-y-4">
                        {showDay && (
                          <div className="flex items-center gap-3 py-1">
                            <div className="h-px flex-1 bg-white/[0.05]" />
                            <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500 px-2 py-0.5 rounded-full bg-white/[0.03] border border-white/[0.05]">
                              {dayLabel}
                            </span>
                            <div className="h-px flex-1 bg-white/[0.05]" />
                          </div>
                        )}

                        <div className={`flex items-end gap-2.5 ${isLead ? 'justify-start' : 'justify-end'}`}>
                          {isLead && (
                            <div className="w-6 h-6 rounded-full bg-[#1c1d22] border border-white/[0.08] flex items-center justify-center text-[9px] font-semibold text-zinc-300 shrink-0 mb-4">
                              {initialsOf(leadDetails?.username || leadDetails?.first_name)}
                            </div>
                          )}

                          <div className={`flex flex-col max-w-[82%] sm:max-w-[72%] ${isLead ? 'items-start' : 'items-end'}`}>
                            <div
                              className={`px-4 py-2.5 text-[13.5px] leading-relaxed break-words shadow-sm ${
                                isLead
                                  ? 'bg-[#1a1b20] border border-white/[0.07] text-zinc-100 rounded-2xl rounded-bl-sm'
                                  : 'bg-[#13251f] border border-emerald-500/20 text-zinc-100 rounded-2xl rounded-br-sm'
                              }`}
                            >
                              {isLead ? (
                                <span className="whitespace-pre-wrap">{m.text}</span>
                              ) : (
                                <FormattedText text={m.text} />
                              )}
                            </div>
                            <span className="text-[10px] text-zinc-500 mt-1 px-1 flex items-center gap-1.5">
                              {!isLead && (
                                <span className="text-emerald-400/80 font-medium">
                                  {m.role === 'assistant' ? 'Bot' : 'You'}
                                </span>
                              )}
                              <span>{formatTime(m.created_at_ms)}</span>
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>
            </div>

            {/* Antigravity-Inspired Floating Double-Layer Composer */}
            <div className="px-3 md:px-5 pb-3 md:pb-4 pt-1.5 bg-[#0b0c0e] shrink-0">
              <div className="max-w-3xl mx-auto relative">
                {/* Slash Quick-Replies Popover */}
                {slashOpen && slashMatches.length > 0 && (
                  <div className="absolute bottom-full left-0 right-0 mb-2 z-20 bg-[#16171b]/95 backdrop-blur-xl border border-white/[0.09] rounded-xl shadow-2xl overflow-hidden">
                    <div className="px-3 py-1.5 border-b border-white/[0.06] flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500">
                      <span className="flex items-center gap-1.5">
                        <Zap className="w-3 h-3 text-emerald-400" /> Quick replies
                      </span>
                      <span>↑↓ to select · Enter to insert</span>
                    </div>
                    <div className="py-1 max-h-52 overflow-y-auto">
                      {slashMatches.map((q, i) => (
                        <button
                          key={q.cmd}
                          type="button"
                          onClick={() => applyQuickReply(q.text)}
                          className={`w-full text-left px-3 py-2 flex items-start gap-3 transition-colors ${
                            i === slashIndex ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]'
                          }`}
                        >
                          <span className="text-xs font-mono text-emerald-400 shrink-0 mt-0.5">{q.cmd}</span>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-zinc-200">{q.label}</div>
                            <div className="text-[11px] text-zinc-500 truncate">{q.text}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Composer Card */}
                <div className="bg-[#191a1e] border border-white/[0.08] focus-within:border-white/[0.18] rounded-2xl px-3.5 pt-2.5 pb-2 shadow-[0_8px_30px_rgba(0,0,0,0.45)] transition-colors">
                  <textarea
                    ref={textareaRef}
                    rows={1}
                    value={replyText}
                    onChange={(e) => {
                      setReplyText(e.target.value);
                      setSlashIndex(0);
                    }}
                    onKeyDown={(e) => {
                      if (slashOpen && slashMatches.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setSlashIndex((i) => (i + 1) % slashMatches.length);
                          return;
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
                          return;
                        }
                        if (e.key === 'Enter' || e.key === 'Tab') {
                          e.preventDefault();
                          const pick = slashMatches[slashIndex] ?? slashMatches[0];
                          if (pick) applyQuickReply(pick.text);
                          return;
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setReplyText('');
                          return;
                        }
                      }
                      if (e.key === 'Enter' && (e.ctrlKey || !e.shiftKey)) {
                        e.preventDefault();
                        void sendReply();
                      }
                    }}
                    placeholder="Reply to visitor, / for quick replies..."
                    className="w-full bg-transparent text-[13.5px] leading-relaxed text-zinc-100 placeholder-zinc-500 resize-none focus:outline-none min-h-[40px] max-h-[160px]"
                  />

                  <div className="flex items-center justify-between pt-1.5 gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <label
                        title="Attach image via Cloudinary"
                        className="w-7 h-7 rounded-full hover:bg-white/[0.08] text-zinc-400 hover:text-zinc-100 cursor-pointer flex items-center justify-center transition-colors shrink-0"
                      >
                        {uploading ? (
                          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                        ) : (
                          <Plus className="w-4 h-4" />
                        )}
                        <input
                          type="file"
                          disabled={uploading}
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadAttachment(f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          if (slashOpen) {
                            setReplyText('');
                          } else {
                            setReplyText('/');
                            setSlashIndex(0);
                            requestAnimationFrame(() => textareaRef.current?.focus());
                          }
                        }}
                        title="Quick replies (/)"
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors shrink-0 ${
                          slashOpen
                            ? 'bg-white/[0.12] text-white'
                            : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06]'
                        }`}
                      >
                        <Zap className="w-3 h-3 text-emerald-400" />
                        <span>Quick replies</span>
                      </button>
                      {leadDetails && leadDetails.status !== 'blocked' && (
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await api(`/api/inbox/threads/${activeSubId}/toggle-pause`, {
                              method: 'POST',
                            });
                            if (res.ok && activeSubId) await openThread(activeSubId);
                          }}
                          title="Toggle automatic AI bot replies for this conversation"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] text-[11px] text-zinc-300 transition-colors shrink-0"
                        >
                          <Bot
                            className={`w-3 h-3 ${
                              leadDetails.status === 'paused' ? 'text-amber-400' : 'text-emerald-400'
                            }`}
                          />
                          <span>{leadDetails.status === 'paused' ? 'Bot paused' : 'Auto-reply on'}</span>
                          <ChevronDown className="w-2.5 h-2.5 text-zinc-500" />
                        </button>
                      )}
                      {leadDetails && leadDetails.channel !== 'web' && (
                        <span className="text-[10.5px] text-zinc-500 shrink-0 hidden md:inline pl-1">
                          24h window: {formatWindow(leadDetails.window_remaining_ms)}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="hidden sm:inline text-[10.5px] text-zinc-500">
                        Shift + Enter for new line
                      </span>
                      <button
                        type="button"
                        disabled={!replyText.trim() || sending}
                        onClick={() => void sendReply()}
                        title="Send reply (Enter)"
                        className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                          replyText.trim() && !sending
                            ? 'bg-white text-zinc-950 hover:bg-zinc-200 shadow-sm active:scale-95'
                            : 'bg-white/[0.08] text-zinc-500 cursor-not-allowed'
                        }`}
                      >
                        {sending ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <ArrowUp className="w-4 h-4 stroke-[2.25]" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-zinc-500 gap-2 p-6">
            <div className="w-10 h-10 rounded-full bg-white/[0.04] border border-white/[0.06] flex items-center justify-center">
              <Inbox className="w-4 h-4 text-zinc-400" />
            </div>
            <div className="text-xs font-medium text-zinc-300">Select a conversation</div>
            <div className="text-[11px] text-zinc-500">Choose a thread from the left panel to reply.</div>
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
              className="w-80 max-w-full lg:w-[var(--details-w)] h-full shrink-0 bg-[#121316] border border-white/[0.07] rounded-xl shadow-2xl lg:shadow-none flex flex-col overflow-hidden select-text apple-drawer-right"
            >
              {/* Top Tab Header */}
              <div className="px-4 border-b border-white/[0.07] flex items-center justify-between shrink-0">
                <div className="flex items-center gap-5">
                  <span className="py-3 text-xs font-semibold text-white border-b-2 border-white">
                    Details
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title="Edit contact"
                    onClick={() => (editingContact ? setEditingContact(false) : startEditContact())}
                    className={`p-1.5 rounded-lg transition-colors ${
                      editingContact
                        ? 'bg-white/[0.1] text-white'
                        : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'
                    }`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Close details"
                    onClick={() => setShowDetails(false)}
                    className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors"
                  >
                    <PanelRightClose className="w-3.5 h-3.5 hidden lg:block" />
                    <X className="w-4 h-4 lg:hidden" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto">
                {/* Hero Contact Profile */}
                <div className="px-4 py-4 border-b border-white/[0.07] space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="relative w-12 h-12 shrink-0 rounded-full bg-gradient-to-br from-emerald-500/35 via-emerald-900/70 to-zinc-900 border border-emerald-500/30 flex items-center justify-center text-sm font-semibold text-emerald-200">
                      {initialsOf(leadDetails.username || leadDetails.first_name)}
                      <span
                        className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-[#121316] ${
                          activeStatus === 'open' ? 'bg-emerald-400' : 'bg-zinc-500'
                        }`}
                      />
                    </div>
                  </div>

                  {editingContact ? (
                    <form onSubmit={saveContactEdit} className="space-y-2">
                      <input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        placeholder="Full name"
                        className="w-full bg-[#1a1b20] border border-white/[0.1] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/25"
                      />
                      <input
                        type="email"
                        value={editEmail}
                        onChange={(e) => setEditEmail(e.target.value)}
                        placeholder="Email address"
                        className="w-full bg-[#1a1b20] border border-white/[0.1] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/25"
                      />
                      <input
                        value={editPhone}
                        onChange={(e) => setEditPhone(e.target.value)}
                        placeholder="Phone number"
                        className="w-full bg-[#1a1b20] border border-white/[0.1] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/25"
                      />
                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => setEditingContact(false)}
                          className="px-2.5 py-1 rounded-lg text-[11px] text-zinc-400 hover:text-white bg-white/[0.04] hover:bg-white/[0.08]"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingContact}
                          className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-950 bg-white hover:bg-zinc-200 disabled:opacity-50"
                        >
                          {savingContact ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-semibold text-white truncate">{displayName}</span>
                        <button
                          type="button"
                          onClick={() =>
                            copyValue('link', `${window.location.origin}/inbox?sub=${encodeURIComponent(leadDetails.subscriber_id)}`)
                          }
                          title="Copy link to this conversation"
                          className="text-zinc-500 hover:text-zinc-200 transition-colors shrink-0"
                        >
                          {copiedField === 'link' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Link2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      <div className="space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2 text-zinc-300">
                          <div className="flex items-center gap-2 min-w-0">
                            <Mail className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                            {leadDetails.email ? (
                              <>
                                {leadDetails.identity_verified ? (
                                  <span title="Verified by website">
                                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                  </span>
                                ) : (
                                  <span title="Unverified email">
                                    <ShieldQuestion className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                                  </span>
                                )}
                                <a href={`mailto:${leadDetails.email}`} className="text-zinc-200 hover:underline truncate">
                                  {leadDetails.email}
                                </a>
                              </>
                            ) : (
                              <span className="text-zinc-500">Not available</span>
                            )}
                          </div>
                          {leadDetails.email && (
                            <button
                              type="button"
                              onClick={() => copyValue('email', leadDetails.email!)}
                              title="Copy email"
                              className="text-zinc-500 hover:text-zinc-200 shrink-0"
                            >
                              {copiedField === 'email' ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          )}
                        </div>

                        <div className="flex items-center gap-2 text-zinc-300">
                          <Phone className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className={leadDetails.phone ? 'text-zinc-200' : 'text-zinc-500'}>
                            {leadDetails.phone || 'Not available'}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 text-zinc-300 min-w-0">
                          <Monitor className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className="text-zinc-300 truncate">
                            {leadDetails.ip_address ||
                              (leadDetails.page_url
                                ? leadDetails.page_url.replace(/^https?:\/\//, '')
                                : leadDetails.channel === 'web'
                                  ? 'Website widget'
                                  : 'Instagram DM')}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 text-zinc-300 min-w-0">
                          <Smartphone className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className="text-zinc-400 truncate font-mono text-[11px]">
                            {leadDetails.user_agent || leadDetails.subscriber_id}
                          </span>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Accordion 1: Actions */}
                <div className="border-b border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => toggleSection('actions')}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold text-zinc-200 hover:bg-white/[0.02] transition-colors"
                  >
                    <span>Actions</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform ${
                        openSections.actions ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {openSections.actions && (
                    <div className="px-3 pb-3 space-y-1">
                      {leadDetails.status !== 'blocked' && (
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await api(`/api/inbox/threads/${activeSubId}/toggle-pause`, {
                              method: 'POST',
                            });
                            if (res.ok && activeSubId) await openThread(activeSubId);
                          }}
                          className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs text-zinc-200 hover:bg-white/[0.05]"
                        >
                          <span className="flex items-center gap-2">
                            {leadDetails.status === 'paused' ? (
                              <PlayCircle className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <PauseCircle className="w-3.5 h-3.5 text-amber-400" />
                            )}
                            Bot &amp; automations
                          </span>
                          <span className="text-[11px] text-zinc-400">
                            {leadDetails.status === 'paused' ? 'Paused' : 'Active'}
                          </span>
                        </button>
                      )}
                      {leadDetails.status === 'active' && leadDetails.bot_paused_until && (
                        <div className="mx-2 rounded-lg bg-amber-950/30 border border-amber-900/50 px-2.5 py-2 text-[11px] text-amber-200 space-y-1">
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
                      <button
                        type="button"
                        onClick={() =>
                          copyValue('action-link', `${window.location.origin}/inbox?sub=${encodeURIComponent(leadDetails.subscriber_id)}`)
                        }
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-zinc-200 hover:bg-white/[0.05]"
                      >
                        {copiedField === 'action-link' ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Link2 className="w-3.5 h-3.5 text-zinc-400" />
                        )}
                        {copiedField === 'action-link' ? 'Copied conversation link' : 'Copy conversation link'}
                      </button>
                      <button
                        type="button"
                        onClick={downloadTranscript}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-zinc-200 hover:bg-white/[0.05]"
                      >
                        <Download className="w-3.5 h-3.5 text-zinc-400" /> Download transcript
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (leadDetails.status === 'blocked') {
                            void setBlocked(false);
                          } else {
                            setConfirmAction('block');
                          }
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-zinc-200 hover:bg-white/[0.05]"
                      >
                        <Ban className="w-3.5 h-3.5 text-zinc-400" />
                        {leadDetails.status === 'blocked' ? 'Unblock contact' : 'Block contact (spam)'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction('delete')}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-rose-300 hover:bg-rose-950/40"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Delete conversation
                      </button>
                    </div>
                  )}
                </div>

                {/* Accordion 2: Information */}
                <div className="border-b border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => toggleSection('info')}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold text-zinc-200 hover:bg-white/[0.02] transition-colors"
                  >
                    <span>Information</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform ${
                        openSections.info ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {openSections.info && (
                    <div className="px-4 pb-3.5 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">Inbox</span>
                        <span className="inline-flex items-center gap-1.5 text-zinc-200">
                          {leadDetails.channel === 'web' ? (
                            <Globe className="w-3.5 h-3.5 text-sky-400" />
                          ) : (
                            <Instagram className="w-3.5 h-3.5 text-pink-400" />
                          )}
                          {leadDetails.channel === 'web' ? 'Website' : 'Instagram'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">Stage</span>
                        <select
                          value={leadDetails.stage}
                          onChange={(e) => void saveStage(e.target.value)}
                          className="bg-[#1a1b20] border border-white/[0.1] rounded-md px-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-white/25 capitalize"
                        >
                          {!STAGE_OPTIONS.includes(leadDetails.stage) && (
                            <option value={leadDetails.stage}>{leadDetails.stage}</option>
                          )}
                          {STAGE_OPTIONS.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">Initiated at</span>
                        <span className="text-zinc-200 text-right">{formatFullDate(leadDetails.created_at_ms)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">First reply at</span>
                        <span className="text-zinc-200 text-right">{formatFullDate(leadDetails.first_reply_at)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">Last reply at</span>
                        <span className="text-zinc-200 text-right">{formatFullDate(leadDetails.last_reply_at)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">Resolved at</span>
                        <span className="text-zinc-200 text-right">{formatFullDate(leadDetails.closed_at)}</span>
                      </div>
                      {leadDetails.channel !== 'web' && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-zinc-500 flex items-center gap-1">
                            <Clock className="w-3 h-3" /> 24h Window
                          </span>
                          <span className="text-zinc-200">{formatWindow(leadDetails.window_remaining_ms)}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Accordion 3: Tags */}
                <div className="border-b border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => toggleSection('tags')}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold text-zinc-200 hover:bg-white/[0.02] transition-colors"
                  >
                    <span className="flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5 text-zinc-400" /> Tags
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform ${
                        openSections.tags ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {openSections.tags && (
                    <div className="px-4 pb-3.5 space-y-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {leadDetails.tags.map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center gap-1 text-[11px] pl-2.5 pr-1.5 py-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] text-zinc-200"
                          >
                            {tag}
                            <button
                              type="button"
                              onClick={() => void removeTag(tag)}
                              title={`Remove ${tag}`}
                              className="text-zinc-500 hover:text-white rounded-full p-0.5"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                        {leadDetails.tags.length === 0 && (
                          <span className="text-[11px] text-zinc-500">No tags yet</span>
                        )}
                      </div>
                      <form onSubmit={handleAddTag} className="flex gap-1.5">
                        <input
                          value={newTag}
                          onChange={(e) => setNewTag(e.target.value)}
                          placeholder="Add tag..."
                          className="flex-1 min-w-0 bg-[#1a1b20] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/25"
                        />
                        <button className="px-3 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs text-white shrink-0">
                          Add
                        </button>
                      </form>
                    </div>
                  )}
                </div>

                {/* Accordion 4: Last visited pages */}
                <div className="border-b border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => toggleSection('pages')}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold text-zinc-200 hover:bg-white/[0.02] transition-colors"
                  >
                    <span>Last visited pages</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform ${
                        openSections.pages ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {openSections.pages && (
                    <div className="px-4 pb-3.5">
                      {leadDetails.visited_pages && leadDetails.visited_pages.length > 0 ? (
                        <div className="space-y-1.5">
                          {leadDetails.visited_pages.map((url, idx) => (
                            <a
                              key={`${url}-${idx}`}
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              className="block text-xs text-sky-400 hover:underline truncate"
                              title={url}
                            >
                              {url.replace(/^https?:\/\//, '')}
                            </a>
                          ))}
                        </div>
                      ) : (
                        <div className="py-3 text-center text-xs text-zinc-500">No results found</div>
                      )}
                    </div>
                  )}
                </div>

                {/* Accordion 5: Notes */}
                <div className="border-b border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => toggleSection('notes')}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold text-zinc-200 hover:bg-white/[0.02] transition-colors"
                  >
                    <span>Notes</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform ${
                        openSections.notes ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {openSections.notes && (
                    <div className="px-4 pb-3.5 space-y-2.5">
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => setAddingNote((v) => !v)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-[11px] font-medium text-zinc-200 transition-colors"
                        >
                          <Plus className="w-3 h-3" /> New note
                        </button>
                      </div>

                      {addingNote && (
                        <form onSubmit={handleAddNote} className="space-y-2">
                          <textarea
                            rows={2}
                            autoFocus
                            value={noteText}
                            onChange={(e) => setNoteText(e.target.value)}
                            placeholder="Write an internal note (visitor never sees this)..."
                            className="w-full bg-[#1a1b20] border border-white/[0.1] rounded-lg p-2.5 text-xs text-white placeholder-zinc-500 resize-none focus:outline-none focus:border-white/25"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setAddingNote(false);
                                setNoteText('');
                              }}
                              className="px-2.5 py-1 rounded-lg text-[11px] text-zinc-400 hover:text-white bg-white/[0.04]"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={!noteText.trim() || savingNote}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-950 bg-white hover:bg-zinc-200 disabled:opacity-50"
                            >
                              {savingNote ? 'Saving…' : 'Save note'}
                            </button>
                          </div>
                        </form>
                      )}

                      {leadDetails.notes && leadDetails.notes.length > 0 ? (
                        <div className="space-y-2">
                          {leadDetails.notes.map((n) => (
                            <div
                              key={n.id}
                              className="bg-[#18191d] border border-white/[0.07] rounded-xl p-3 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="w-5 h-5 rounded-full bg-emerald-950 border border-emerald-700/40 text-[10px] font-semibold text-emerald-300 flex items-center justify-center shrink-0">
                                    {n.author.slice(0, 1).toUpperCase()}
                                  </span>
                                  <span className="text-[11px] text-zinc-400 truncate">
                                    <span className="font-medium text-zinc-200">{n.author}</span> · {formatRelative(n.created_at_ms)}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteNote(n.id)}
                                  title="Delete note"
                                  className="text-zinc-500 hover:text-rose-400 transition-colors shrink-0"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                              <p className="text-xs text-zinc-200 whitespace-pre-wrap leading-relaxed">
                                {n.text}
                              </p>
                            </div>
                          ))}
                        </div>
                      ) : (
                        !addingNote && (
                          <div className="py-3 text-center text-xs text-zinc-500">No notes yet</div>
                        )
                      )}
                    </div>
                  )}
                </div>

                {/* Accordion 6: Conversations */}
                <div className="border-b border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => toggleSection('conversations')}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold text-zinc-200 hover:bg-white/[0.02] transition-colors"
                  >
                    <span>Conversations</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform ${
                        openSections.conversations ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {openSections.conversations && (
                    <div className="px-4 pb-3.5 space-y-2">
                      {threads
                        .filter(
                          (t) =>
                            t.subscriber_id === leadDetails.subscriber_id ||
                            (leadDetails.username && t.username === leadDetails.username)
                        )
                        .map((t) => (
                          <button
                            key={t.subscriber_id}
                            type="button"
                            onClick={() => void openThread(t.subscriber_id)}
                            className="w-full text-left bg-[#18191d] hover:bg-[#1f2026] border border-white/[0.07] rounded-xl px-3 py-2.5 flex items-center justify-between gap-2 transition-colors"
                          >
                            <span className="text-xs text-zinc-200 truncate">
                              {plainPreview(t.last_message) || 'Active conversation'}
                            </span>
                            <span className="text-[10px] text-zinc-500 shrink-0 capitalize">
                              {statusOf(t)}
                            </span>
                          </button>
                        ))}
                    </div>
                  )}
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
