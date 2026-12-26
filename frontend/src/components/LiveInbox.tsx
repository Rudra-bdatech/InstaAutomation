import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { inboxView } from '../inboxNotify';
import { keepValue, useKeptState } from '../reloadMemory';
import { TicketCard } from './TicketCard';
import { SlidingPill } from './SlidingPill';
import { NOTIFICATIONS_REFRESH_EVENT } from './NotificationBell';
import { api, getProjectId, jsonBody, downloadFile, TZ_OFFSET_MIN } from '../api';
import {
  addReply,
  deliverReply,
  discardReply,
  isUnderWay,
  localPhoto,
  matchReplies,
  previewOf,
  settleReplies,
  shownAsReply,
  useOutbox,
  type OutgoingReply,
} from '../outbox';
import { PopUp } from './PopUp';
import { SwipeChatRow, usePhone } from './SwipeChatRow';
import { useAnimatedOpen } from './useAnimatedOpen';
import { SearchHints } from './SearchHints';
import { QUICK_KEYS, openQuickSearch } from './QuickSearch';
import { moveNewMessages, useListEntry, useListMotion, type ShownChat } from '../inboxMotion';
import { useSpringyMessages } from '../springyChat';
import { useChatCards } from '../chatCards';
import { preloadChat, takePreloadedChat, takePreloadedList } from '../zoomTransition';
import { DarkSelect } from './DarkSelect';
import { InfoTip } from './SettingsUi';
import { FieldInput, useCustomFields, type FieldValue } from './CustomFields';
import { useInboxTeams } from './InboxTeams';
import { EmptyIcon, EmptyState } from './EmptyState';
import { TeamIcon } from './teamIcons';
import type { PersonRef } from './TeammateCard';
import { EMPTY_FILTERS, ViewEditor, describeFilters, matchesView, type InboxViewItem, type ViewDraft, type ViewFilters } from './InboxViews';
import { FormattedText, plainPreview } from './FormattedText';
import { PageTour, TourButton, useTour, type TourStep } from './PageTour';
import {
  BarChart3,
  Inbox,
  Search,
  Send,
  PauseCircle,
  PlayCircle,
  CheckCircle2,
  CheckSquare,
  RotateCcw,
  AlarmClock,
  MailOpen,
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
  ChevronUp,
  ChevronLeft,
  ArrowLeft,
  X,
  Plus,
  ArrowUp,
  Instagram,
  Zap,
  Loader2,
  Mail,
  Phone,
  Monitor,
  MapPin,
  Smartphone,
  Pencil,
  Users,
  UsersRound,
  ShieldCheck,
  ShieldQuestion,
  Copy,
  Check,
  Link2,
  Lock,
  Hash,
  FileText,
  ExternalLink,
  UserCheck,
  MoreHorizontal,
  Sparkles,
  AtSign,
  Eye,
  ScrollText,
  Wand2,
  Undo2,
  BookOpen,
  ArrowDownUp,
  Bold,
  Italic,
  List,
  ListOrdered,
  User,
  CircleDashed,
  Bookmark,
  Maximize2,
  Minimize2,
  Type,
  CalendarClock,
  AlertTriangle,
  Star,
  Smile,
  ChevronRight,
  Keyboard,
  GitMerge,
  Ticket as TicketGlyph,
  MessageCircleReply,
} from 'lucide-react';
import { ListFilter, MessageCircle, Palette } from 'lucide-react';
import { openChatThemePicker, useChatThemeStyle } from './chatThemes';
import { useKeepInView } from './revealScroll';
import { MobileBottomSheet, SheetGroup, SheetRow } from './MobileBottomSheet';
import OverlayScrollbar from './OverlayScrollbar';
import { JumpToLatest, type LatestHandle } from './JumpToLatest';
import { InstagramGlyph, TelegramGlyph, WhatsAppGlyph } from './brandIcons';
import { ChannelDot } from './ChannelDot';
import EmojiPicker, { warmEmoji } from './EmojiPicker';
import { appendSpoken, DictationStatus, MicButton, useDictation, VoiceBar } from './VoiceDictation';
import { smallPhoto } from '../smallPhoto';
import { useStillRows } from '../stillRows';

interface EntrySource {
  type: string;
  label: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  referrer?: string;
  page?: string;
  media_id?: string;
  keyword?: string;
  flow_name?: string;
  story_url?: string;
}

interface SearchHit {
  subscriber_id: string;
  match: 'message' | 'note' | 'contact';
  snippet: string;
  at_ms: number | null;
  username: string | null;
  first_name: string | null;
  channel?: string;
  conversation_status?: string;
}

const MATCH_LABEL: Record<SearchHit['match'], string> = {
  message: 'Message',
  note: 'Internal note',
  contact: 'Contact',
};

/** The snippet with every match of the search words in bold. */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'ig'));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === q.toLowerCase() ? (
          <mark key={i} className="bg-amber-400/20 text-amber-200 rounded-sm px-px">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

interface InboxTeamMember {
  username: string;
  display_name: string;
  role: 'admin' | 'agent' | string;
  /** Set to Away: gets no new chats. */
  away?: boolean;
}

interface LinkedTicket {
  id: number;
  subject: string;
  status: string;
  subscriber_id: string;
}

interface MessageAttachment {
  type?: string;
  url?: string;
  n?: number;
  label?: string;
  name?: string;
  size?: number;
  payload?: { url?: string };
  id?: number;
  title?: string;
  description?: string;
}

interface HelpArticleChoice {
  id: number;
  title: string;
  description: string;
  signed_in?: boolean;
}

type EmailBounce = { at_ms: number; reason: string; to?: string };

interface ThreadItem {
  /** A website chat that has moved to email: its channel mark shows the mail icon. */
  on_email?: boolean;
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
  email?: string | null;
  channel?: string;
  needs_human?: boolean;
  conversation_status?: ConversationStatus;
  snoozed_until?: number | null;
  status: string;
  stage?: string;
  assigned_to?: string | null;
  mentioned_me?: boolean;
  waiting_since_ms?: number | null;
  wait_clock_ms?: number | null;
  wait_paused_ms?: number | null;
  reply_target_min?: number;
  tags?: string[];
  fields?: Record<string, FieldValue>;
  team_id?: number | null;
  priority?: boolean;
  /** Customer messages you haven't read (kept on the server: same on every device). */
  unread_count?: number;
  merged_into?: string | null;
  current_user?: string;
  entry_source?: EntrySource | null;
  window_remaining_ms: number;
  last_message: string;
  last_message_at?: number | null;
  last_message_role?: string | null;
  /** Our replies up to these times reached / were read by them (website, WhatsApp,
   *  Instagram, and email when open tracking is on). */
  visitor_delivered_at_ms?: number | null;
  visitor_seen_at_ms?: number | null;
  /** Email: a link in our reply up to this time was clicked. */
  email_clicked_at_ms?: number | null;
  /** Email: our reply sent at `at_ms` bounced. */
  email_bounce?: EmailBounce | null;
  started_at_ms?: number | null;
  profile_pic_url?: string | null;
}

interface MessageItem {
  id: number;
  role: string;
  text: string;
  created_at_ms: number;
  attachments?: MessageAttachment[];
  /** Username of the teammate who sent a team reply. */
  author?: string | null;
  /** Website chats: they answered from their email app, or our reply was emailed to them. */
  by_email?: boolean;
  /** From a chat that was merged into this one. */
  merged_from?: string | null;
  agent?: { name: string; initials: string; avatar_url?: string | null } | null;
  /** Still on its way (or not sent): not saved on the server yet. */
  outgoing?: OutgoingReply;
}

interface LeadNote {
  id: string;
  kind?: 'note' | 'system' | string;
  author: string;
  /** Who wrote it (login name): only they can edit it. */
  author_username?: string;
  edited_at_ms?: number;
  text: string;
  mentions?: string[];
  created_at_ms: number;
}

interface VisitorPlace {
  city: string;
  region: string;
  country: string;
  country_code: string;
  timezone: string;
}

function flagOf(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return '';
  return String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}

function localTimeIn(timezone: string): string {
  if (!timezone) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: timezone }).format(new Date());
  } catch {
    return '';
  }
}

/** "🇮🇳 Kolkata, India" with the visitor's local time, kept current while the panel is open. */
function VisitorLocation({ place }: { place: VisitorPlace }) {
  const [time, setTime] = useState(() => localTimeIn(place.timezone));
  useEffect(() => {
    setTime(localTimeIn(place.timezone));
    const timer = window.setInterval(() => setTime(localTimeIn(place.timezone)), 30_000);
    return () => window.clearInterval(timer);
  }, [place.timezone]);
  const where = [place.city, place.country].filter(Boolean).join(', ');
  const full = [place.city, place.region, place.country].filter(Boolean).join(', ');
  return (
    <div className="px-3 py-2.5 flex items-center gap-2 text-zinc-300 min-w-0" title={full}>
      <MapPin className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
      <span className="text-zinc-200 truncate">
        {flagOf(place.country_code)} {where}
      </span>
      {time && <span className="ml-auto shrink-0 text-[11px] text-zinc-500">{time} local</span>}
    </div>
  );
}

interface LeadDetails {
  subscriber_id: string;
  priority?: boolean;
  merged_into?: string | null;
  merged_from?: { subscriber_id: string; name: string }[];
  /** Handed over by this teammate, who can still take it back. */
  handed_over_by?: { username: string; name: string } | null;
  linked_tickets?: LinkedTicket[];
  /** Message counts for the details card (Meta channels). */
  activity?: { total: number; received: number; sent: number; ai_replies: number; human: number };
  email_cc?: string[];
  /** Website chats: a reply they don't see in the chat is emailed to them. */
  emails_missed_replies?: boolean;
  /** Website chats: something in this chat was emailed. */
  used_email?: boolean;
  // Email only: the fixed sender and the subject the reply goes out with.
  email_compose?: { from_address: string; from_name: string; to: string; subject: string } | null;
  username: string | null;
  first_name: string | null;
  email?: string | null;
  phone?: string | null;
  identity_verified?: boolean;
  profile_pic_url?: string | null;
  page_url?: string | null;
  visited_pages?: string[];
  user_agent?: string | null;
  ip_address?: string | null;
  location?: VisitorPlace | null;
  notes?: LeadNote[];
  channel?: string;
  conversation_status?: ConversationStatus;
  snoozed_until?: number | null;
  bot_paused_until?: number | null;
  visitor_delivered_at_ms?: number | null;
  visitor_seen_at_ms?: number | null;
  email_clicked_at_ms?: number | null;
  email_bounce?: EmailBounce | null;
  agent_seen_at_ms?: number | null;
  conversation_rating?: {
    rating: number;
    comment?: string | null;
    rated_at_ms?: number | null;
    closed_at?: number | null;
  } | null;
  created_at_ms?: number | null;
  closed_at?: number | null;
  ended_by_visitor?: boolean;
  first_reply_at?: number | null;
  last_reply_at?: number | null;
  status: string;
  stage: string;
  assigned_to?: string | null;
  current_user?: string;
  entry_source?: EntrySource | null;
  window_remaining_ms: number;
  tags: string[];
  fields?: Record<string, FieldValue>;
  team_id?: number | null;
}

export type OpenedContact = Pick<
  LeadDetails,
  'subscriber_id' | 'username' | 'first_name' | 'profile_pic_url' | 'channel' | 'email'
>;

interface LiveInboxProps {
  projectId: number;
  initialSubscriberId?: string | null;
  /** Open on this list, whatever was picked before (a card on the Dashboard was clicked). */
  startList?: InboxFilter | null;
  /** Open on this teammate's chats (their number on the Team page was clicked). */
  startPerson?: PersonRef | null;
  /** What the opening page already knows about them, for the chat's header until it loads. */
  initialContact?: OpenedContact | null;
  /** Set when another page (Tickets, Contacts…) opened this chat: phone Back returns there. */
  backTo?: { label: string; go: () => void } | null;
  /** Called when the teammate leaves a chat for the Inbox list (the page link no longer applies). */
  onBackToList?: () => void;
  /** Admins only: opens a help article (drafted from a chat) in the Help Center editor. */
  onOpenHelpArticle?: (articleId: number) => void;
  /** Admins only: opens Channels, from an Inbox without any chats. */
  onConnectChannel?: () => void;
}

type ConversationStatus = 'open' | 'snoozed' | 'closed';
export type InboxFilter = ConversationStatus | 'needs_reply' | 'mine' | 'priority' | 'unassigned' | 'overdue' | 'blocked';

/** The built-in view of one teammate's chats. Team folders use the other negative ids. */
const PERSON_VIEW = -1_000_000_000;

const EMPTY_LIST: Record<InboxFilter, string> = {
  open: 'No open chats',
  needs_reply: 'No chats need a reply',
  mine: 'No chats assigned to you',
  priority: 'No priority chats',
  unassigned: 'No unassigned chats',
  overdue: 'No overdue chats',
  snoozed: 'No snoozed chats',
  closed: 'No closed chats',
  blocked: 'No blocked chats',
};

/** How long the customer has waited for a person, and whether that's past the target. */
function waitOf(
  t: {
    waiting_since_ms?: number | null;
    wait_clock_ms?: number | null;
    wait_paused_ms?: number | null;
    reply_target_min?: number;
  },
  now: number,
) {
  if (!t.waiting_since_ms) return null;
  // Outside working hours the clock stands still (the server sends the frozen time).
  const paused = t.wait_paused_ms != null;
  const ms = paused ? t.wait_paused_ms! : now - (t.wait_clock_ms ?? t.waiting_since_ms);
  const mins = Math.max(0, Math.floor(ms / 60000));
  const target = t.reply_target_min ?? 0;
  return { mins, paused, overdue: target > 0 && mins >= target };
}

function formatWait(mins: number): string {
  if (mins < 1) return '<1m';
  if (mins < 60) return `${mins}m`;
  if (mins < 1440) return `${Math.floor(mins / 60)}h ${mins % 60 ? `${mins % 60}m` : ''}`.trim();
  return `${Math.floor(mins / 1440)}d`;
}
type FoldGroup = 'views' | 'teams' | 'channels' | 'tags';
type ListSort = 'newest' | 'oldest' | 'waiting' | 'needs_reply';
const LIST_SORTS: { value: ListSort; label: string }[] = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'waiting', label: 'Waiting longest' },
  { value: 'needs_reply', label: 'Needs reply first' },
];
type ChannelFilter = 'all' | 'web' | 'instagram' | 'email' | 'whatsapp' | 'telegram';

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

// Time of a chat's last message for the list: "now", "5m", "3:45 PM", "Yesterday", "Mon", "12 Dec".
export function formatListTime(ms: number, now: number): string {
  const diff = now - ms;
  if (diff < 60_000) return 'now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  const at = new Date(ms);
  const today = new Date(now);
  const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (ms >= dayStart) return at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (ms >= dayStart - 86_400_000) return 'Yesterday';
  if (ms >= dayStart - 6 * 86_400_000) return at.toLocaleDateString([], { weekday: 'short' });
  return at.toLocaleDateString([], {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
}

const GROUP_MS = 2 * 60 * 1000; // same sender within 2 minutes: one group, one time
const GAP_MS = 15 * 60 * 1000; // 15+ minutes between messages: a centred time label

/** The server's reason for refusing (e.g. "Only an admin can…"), or a fallback. */
async function refusal(res: Response, fallback: string): Promise<string> {
  const data = await res.json().catch(() => null);
  return typeof data?.detail === 'string' ? data.detail : fallback;
}

function senderOf(m: MessageItem): string {
  if (m.role === 'lead') return 'lead';
  // Each teammate is their own sender, so two people's replies never stack into one group.
  return m.role === 'bot' || m.role === 'assistant' ? 'bot' : `agent:${m.author || ''}`;
}

function formatTime(ms: number): string {
  return CLOCK.format(ms);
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

const CHANNEL_NAMES: Record<string, string> = {
  web: 'Website',
  email: 'Email',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  instagram: 'Instagram',
};

/** "today", "yesterday" or the date, for the middle of a sentence. */
function firstSeen(ms: number): string {
  const day = formatDayLabel(ms);
  return day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day;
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

function getMessageAttachments(m: MessageItem): { type: string; url: string; name?: string; size?: number }[] {
  const out: { type: string; url: string; name?: string; size?: number }[] = [];
  if (Array.isArray(m.attachments)) {
    for (const att of m.attachments) {
      if (att?.type === 'source' || att?.type === 'actions' || att?.type === 'article') continue; // shown elsewhere
      const url = att?.url || att?.payload?.url;
      if (url) {
        const isDoc = /\.(pdf|docx?|xlsx?|pptx?|csv|txt|zip)(\?|$)/i.test(url);
        const isImg =
          !isDoc && (att.type === 'image' || /\.(png|jpe?g|gif|webp|avif)(\?|$)/i.test(url));
        out.push({
          type: isDoc ? 'file' : att.type || (isImg ? 'image' : 'file'),
          url,
          name: att.name,
          size: typeof att.size === 'number' ? att.size : undefined,
        });
      }
    }
  }
  return out;
}

const STAGE_OPTIONS = ['opener', 'new', 'interested', 'qualified', 'customer'];

const QUICK_REPLIES: { cmd: string; label: string; text: string }[] = [
  { cmd: '/hello', label: 'Warm greeting', text: 'Hi! Thanks for reaching out. How can I help you today?' },
  { cmd: '/pricing', label: 'Plans & pricing', text: 'You can view all our plans and pricing details on our website—let me know which tier fits your team best!' },
  { cmd: '/demo', label: 'Book a quick demo', text: 'Happy to walk you through a quick demo. What day and time works best for you?' },
  { cmd: '/followup', label: 'Friendly follow-up', text: 'Just checking in to see if you had any questions about what we shared earlier!' },
  { cmd: '/closing', label: 'Wrap up conversation', text: 'Glad I could help! Feel free to reach back out anytime if you need anything else.' },
];

const ATTACH_ACCEPT = 'image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.zip';

/** What to draw for a photo, file or article that isn't saved on the server yet. */
function outgoingAttachments(o: OutgoingReply): MessageAttachment[] | undefined {
  if (o.article) return [{ type: 'article', ...o.article }];
  if (!o.media) return undefined;
  const { kind, name, size, url } = o.media;
  const here = previewOf(o.cid) ?? url;
  // After a page reload the file itself is gone: only its name is left to show.
  return [{ type: here ? kind : 'file', url: here ?? '#', name, size }];
}

/** The chat list's line for a reply that is still on its way. */
function outgoingPreview(o: OutgoingReply): string {
  if (o.text) return o.text;
  if (o.article) return `📖 ${o.article.title || 'Article'}`;
  if (o.media) return o.media.kind === 'image' ? '📷 Photo' : `📄 ${o.media.name || 'File'}`;
  return '';
}

/** A photo's own size, read before it is shown so the chat doesn't jump when it appears. */
async function photoSize(file: File): Promise<{ width: number; height: number } | undefined> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    const known = await Promise.race([img.decode().then(() => true), new Promise<false>((r) => window.setTimeout(() => r(false), 400))]);
    return known && img.naturalWidth ? { width: img.naturalWidth, height: img.naturalHeight } : undefined;
  } catch {
    return undefined; // a kind of photo this browser can't draw
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** iMessage-style circular progress over an uploading photo. */
function ProgressRing({ value }: { value: number }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  return (
    <svg width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="22" fill="rgba(0,0,0,0.45)" />
      <circle cx="24" cy="24" r={r} fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="3" />
      <circle
        cx="24"
        cy="24"
        r={r}
        fill="none"
        stroke="#ffffff"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - value / 100)}
        transform="rotate(-90 24 24)"
        style={{ transition: 'stroke-dashoffset 150ms linear' }}
      />
    </svg>
  );
}

/** "245 KB", "1.2 MB" */
function formatBytes(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileExt(name: string): string {
  const ext = (name.split('.').pop() || '').toUpperCase();
  return ext && ext.length <= 5 && ext !== name.toUpperCase() ? ext : 'File';
}

const INBOX_TOUR: TourStep[] = [
  {
    title: 'Welcome to your Inbox',
    body: 'Every conversation from your website chat, Instagram and email lands here. The bot answers first, and when it can\'t, it hands the chat to your team. Here is a 1-minute tour.',
  },
  {
    target: 'inbox-filters',
    title: 'Folders and filters',
    body: 'Open shows chats waiting to be dealt with, Mine shows the ones assigned to you, and Overdue shows people waiting too long. Below, Views save filters you use often, and Teams, Channels and Tags narrow the list.',
  },
  {
    target: 'chat-list',
    title: 'Your chats',
    body: 'Each card shows who it is, their last message and how long ago. A blue dot means unread, and an amber "Needs reply" means the bot handed it to you.',
  },
  {
    target: 'list-tools',
    title: 'Sort and search',
    body: 'Sort by newest, oldest, waiting longest or needs reply first. Search looks through messages, notes, names and emails. Select lets you close or assign many chats at once.',
  },
  {
    target: 'reply-box',
    title: 'Reply here',
    body: 'Your reply goes to the customer on the channel they used. Once you reply, the bot pauses in this chat so you and the bot don\'t talk over each other.',
  },
  {
    target: 'note',
    title: 'Internal notes',
    body: 'Switch to a note to write something only your team can see. Type @ and a name to mention a teammate.',
  },
  {
    target: 'quick-replies',
    title: 'Quick replies',
    body: 'Saved answers you send often. You can also type / in the reply box to pick one.',
  },
  {
    target: 'ai',
    title: 'AI helpers',
    body: 'Suggest a reply from your Knowledge, rewrite your draft, or summarize a long chat before you jump in.',
  },
  {
    target: 'bot-toggle',
    title: 'Bot on or off',
    body: 'A green dot means the bot replies here automatically. Click to pause it while you handle the chat yourself, and click again to let it reply.',
  },
  {
    target: 'close-chat',
    title: 'Close when done',
    body: 'Close marks the chat as done and moves it out of Open. The ••• menu has snooze, chat theme and download. On a phone, Close is in there too.',
  },
  {
    target: 'details-toggle',
    title: 'Customer details',
    body: 'Show or hide the details panel: email, location, the pages they visited, tags, notes and tickets.',
  },
  {
    target: 'actions-section',
    title: 'Link to a ticket & Merge',
    body: 'Open Actions to link this chat to an existing ticket (handy when several customers hit the same issue) or merge duplicate chats from the same person into one.',
  },
  {
    target: 'profile-status',
    title: 'Available or Away',
    body: 'Click your avatar to switch between Available and Away. While Away, you get no new chats, and if everyone is Away the website chat tells visitors when you\'ll reply.',
  },
  {
    target: 'tour-button',
    title: 'Need this again?',
    body: 'Click "Take a tour" (the compass button) any time to replay this guide.',
  },
];

interface ScheduledItem {
  id: number;
  text: string;
  cc: string[] | null;
  bcc: string[];
  send_at_ms: number;
  status: 'scheduled' | 'sending' | 'failed';
  error: string | null;
  author: string;
  created_at_ms: number;
}

/** A time `days` from today at `hour`:00, in the teammate's own timezone. */
function dayAt(days: number, hour: number): number {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

function nextMondayAt(hour: number): number {
  const d = new Date();
  d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7));
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

function scheduleLabel(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const REWRITE_STYLES = [
  ['friendly', 'Friendlier'],
  ['shorter', 'Shorter'],
  ['formal', 'More formal'],
  ['fix', 'Fix grammar'],
] as const;

/** Rows of the chat list drawn at first, and added each time the end comes near. */
const ROWS = 40;
/** That many at a time while scrolling: small enough to fit between two frames. */
const MORE_ROWS = 20;

/** Rows in blocks (.list-block): a block far from the screen rests, so more rows don't slow it down. */
function inBlocks(rows: ReactNode[]): ReactNode[] {
  const blocks: ReactNode[] = [];
  for (let i = 0; i < rows.length; i += MORE_ROWS) {
    const some = rows.slice(i, i + MORE_ROWS);
    blocks.push(
      <div key={i} role="presentation" className="list-block" style={{ '--rows': some.length, '--row': '76px' } as CSSProperties}>
        {some}
      </div>,
    );
  }
  return blocks;
}
/** One for all messages: making a formatter takes longer than using it. */
const CLOCK = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' });
/** Messages of a long chat drawn at first, and added each time its top comes near. */
const DRAWN = 100;
/** This close to the top, older ones are added at the next pause in scrolling, or at once. */
const OLDER_SOON_PX = 3500;
const OLDER_NOW_PX = 1200;
const SEARCH_HINTS = ['Messages', 'Customer names', 'Email addresses', 'Internal notes'];
const ARTICLE_HINTS = ['Article titles', 'Words in articles'];
const MERGE_HINTS = ['Customer names', 'Email addresses', 'Last messages'];
const LINK_HINTS = ['Ticket numbers', 'Subjects', 'Customer names', 'Email addresses'];

export function LiveInbox({ projectId, initialSubscriberId = null, startList = null, startPerson = null, initialContact = null, backTo = null, onBackToList, onOpenHelpArticle, onConnectChannel }: LiveInboxProps) {
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(true);
  /** The list has come in at least once, so an empty one really is empty. */
  const [threadsLoaded, setThreadsLoaded] = useState(false);
  const [articleBusy, setArticleBusy] = useState(false);
  const [articleNote, setArticleNote] = useState<string | null>(null);
  const [filter, setFilter] = useKeptState<InboxFilter>('inbox.filter', startList ?? 'open');
  const [channelFilter, setChannelFilter] = useKeptState<ChannelFilter>('inbox.channel', 'all');
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [snoozeMounted, setSnoozeMounted] = useState(false);
  const [snoozeClosing, setSnoozeClosing] = useState(false);
  useEffect(() => {
    if (snoozeOpen) {
      setSnoozeMounted(true);
      setSnoozeClosing(false);
      return;
    }
    if (!snoozeMounted) return;
    setSnoozeClosing(true);
    const t = window.setTimeout(() => {
      setSnoozeMounted(false);
      setSnoozeClosing(false);
    }, 180);
    return () => window.clearTimeout(t);
  }, [snoozeOpen, snoozeMounted]);
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [views, setViews] = useState<InboxViewItem[]>([]);
  const viewKey = `instaflow:inbox_view:${projectId}`;
  const [person, setPerson] = useKeptState<PersonRef | null>('inbox.person', startPerson);
  const [activeViewId, setActiveViewId] = useState<number | null>(() => {
    if (person) return PERSON_VIEW;
    if (startList) return null;
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(`instaflow:inbox_view:${projectId}`) : null;
    return raw ? Number(raw) || null : null;
  });
  const [viewDraft, setViewDraft] = useState<ViewDraft | null>(null);
  const [viewSaving, setViewSaving] = useState(false);
  const [viewError, setViewError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<SearchHit[] | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  // Which groups in the Inbox's left column are folded closed (remembered in this browser).
  const [folded, setFolded] = useState<Record<FoldGroup, boolean>>(() => {
    const base: Record<FoldGroup, boolean> = { views: false, teams: false, channels: false, tags: true };
    try {
      const raw = window.localStorage.getItem('instaflow:inbox_folds');
      return raw ? { ...base, ...(JSON.parse(raw) as Partial<Record<FoldGroup, boolean>>) } : base;
    } catch {
      return base;
    }
  });
  const toggleFold = (group: FoldGroup) => {
    setFolded((cur) => {
      const next = { ...cur, [group]: !cur[group] };
      try {
        window.localStorage.setItem('instaflow:inbox_folds', JSON.stringify(next));
      } catch {
        // Private mode: the choice just isn't remembered.
      }
      return next;
    });
  };
  const [listSort, setListSort] = useState<ListSort>(() => {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem('instaflow:inbox_sort') : null;
    return LIST_SORTS.some((o) => o.value === saved) ? (saved as ListSort) : 'newest';
  });
  const changeListSort = (next: ListSort) => {
    setListSort(next);
    try {
      window.localStorage.setItem('instaflow:inbox_sort', next);
    } catch {
      // Private mode: the choice just isn't remembered.
    }
  };
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const [searching, setSearching] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const selectAnim = useAnimatedOpen(selectMode, 240);
  useStillRows(selectMode);
  useEffect(warmEmoji, []);
  const [selectedSubs, setSelectedSubs] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [activeSubId, setActiveSubId] = useState<string | null>(initialSubscriberId);
  // A chat that was deleted, or that this person isn't allowed to open (team-only access).
  const [missingChat, setMissingChat] = useState(false);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [leadDetails, setLeadDetails] = useState<LeadDetails | null>(null);
  const { fields: customFields } = useCustomFields(projectId);
  const chatFields = customFields.filter((f) => f.applies_to === 'chat');
  const chatFieldIds = new Set(chatFields.map((f) => f.id));
  const { teams, reload: reloadTeams } = useInboxTeams(projectId);
  const myTeamIds = new Set(teams.filter((t) => t.mine).map((t) => t.id));
  const [replyText, setReplyText] = useState('');
  // Voice typing: spoken words are added to the reply box, never sent by themselves.
  const dictation = useDictation(replyText, setReplyText);
  const stopDictation = dictation.cancel;
  const finishDictation = dictation.stop;
  const discardDictation = dictation.discard;
  // Words for one chat never land in another: switching chats stops listening.
  useEffect(() => {
    stopDictation();
  }, [activeSubId, stopDictation]);
  useEffect(() => {
    if (!dictation.listening) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const done = e.key === 'Enter' && e.target === textareaRef.current;
      if (e.key !== 'Escape' && !done) return;
      e.preventDefault();
      e.stopPropagation();
      if (done) finishDictation(); // Enter keeps the words; a second Enter sends them
      else discardDictation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dictation.listening, finishDictation, discardDictation]);
  // Email conversations: who is copied on the next reply (sent only when the teammate edits it).
  const [ccList, setCcList] = useState<string[]>([]);
  const [ccEdited, setCcEdited] = useState(false);
  const [ccInput, setCcInput] = useState('');
  const [ccOpen, setCcOpen] = useState(false);
  // Hidden copies (BCC) are for one reply only.
  const [bccList, setBccList] = useState<string[]>([]);
  const [bccInput, setBccInput] = useState('');
  const [bccOpen, setBccOpen] = useState(false);
  const [emailExpanded, setEmailExpanded] = useState(false);
  const [fmtOpen, setFmtOpen] = useState(false);
  const [scheduled, setScheduled] = useState<ScheduledItem[]>([]);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [sendError, setSendError] = useState('');
  useEffect(() => {
    setSendError('');
  }, [activeSubId]);
  const [scheduledBusyId, setScheduledBusyId] = useState<number | null>(null);
  const scheduleRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!scheduleOpen) return;
    const close = (e: MouseEvent) => {
      if (!scheduleRef.current?.contains(e.target as Node)) setScheduleOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [scheduleOpen]);
  const [suggesting, setSuggesting] = useState(false);
  const [summary, setSummary] = useState<
    { subId: string; loading: boolean; problem?: string; done?: string; waiting?: string; note?: string } | null
  >(null);
  const [suggestNote, setSuggestNote] = useState<string | null>(null);
  const draftsRef = useRef<Record<string, string>>({});
  // Chats where the website visitor is typing right now (never what they type).
  const [typingSubs, setTypingSubs] = useState<Record<string, true>>({});
  const typingTimersRef = useRef<Record<string, number>>({});
  // Other teammates currently viewing or typing in each thread (collision detection).
  const [peerPresence, setPeerPresence] = useState<
    Record<string, Record<string, { username: string; name: string; avatar_url?: string | null; typing: boolean }>>
  >({});
  const peerViewTimersRef = useRef<Record<string, number>>({});
  const peerTypeTimersRef = useRef<Record<string, number>>({});
  const currentUserRef = useRef<string | null>(null);
  // How many new customer messages each chat has that you haven't read. The server keeps
  // this per person, so it's the same on every device; live messages bump it in between.
  const [unreadSubs, setUnreadSubs] = useState<Record<string, number>>({});
  const markUnread = (subId: string, isUnread: boolean) => {
    setUnreadSubs((cur) => {
      if (!isUnread && !cur[subId]) return cur;
      const next = { ...cur };
      if (isUnread) next[subId] = (cur[subId] || 0) + 1;
      else delete next[subId];
      return next;
    });
  };
  const activeSubRef = useRef<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  type MacroStatus = 'open' | 'closed' | 'snoozed_1h' | 'snoozed_24h';
  interface QuickReplyMacro {
    id?: number;
    cmd: string;
    label: string;
    text: string;
    add_tags?: string[];
    assign_to?: string | null;
    set_status?: MacroStatus | null;
    auto_send?: boolean;
  }
  const [savedReplies, setSavedReplies] = useState<QuickReplyMacro[]>([]);
  // "Send a help article": a searchable list of published Help Center articles.
  const [articleOpen, setArticleOpen] = useState(false);
  /** Phones: the menu with the reply tools that don't fit next to the box. */
  const [toolsOpen, setToolsOpen] = useState(false);
  const [listsOpen, setListsOpen] = useState(false); // phones: the title's menu of lists and teams
  const articleAnim = useAnimatedOpen(articleOpen);
  const [articleQuery, setArticleQuery] = useState('');
  const [articleChoices, setArticleChoices] = useState<HelpArticleChoice[] | null>(null);
  useEffect(() => {
    if (!articleOpen) return;
    const t = setTimeout(() => {
      api(`/api/inbox/help-articles?q=${encodeURIComponent(articleQuery.trim())}`)
        .then((r) => (r.ok ? r.json() : []))
        .then((list: HelpArticleChoice[]) => setArticleChoices(list))
        .catch(() => setArticleChoices([]));
    }, 180);
    return () => clearTimeout(t);
  }, [articleOpen, articleQuery]);
  const [pendingMacro, setPendingMacro] = useState<QuickReplyMacro | null>(null);
  const [newTag, setNewTag] = useState('');
  const [confirmAction, setConfirmAction] = useState<'delete' | 'bulk_delete' | 'block' | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const emojiAnim = useAnimatedOpen(emojiOpen);
  const [editingNote, setEditingNote] = useState<{ id: string; text: string; saving?: boolean; error?: string } | null>(null);
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const [chatSearchIdx, setChatSearchIdx] = useState(0);
  const chatSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const prependRef = useRef<{ height: number; top: number } | null>(null);
  // "Merge into another chat" and "Link to a ticket" pickers.
  const [picker, setPicker] = useState<'merge' | 'ticket' | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState('');
  const [ticketHits, setTicketHits] = useState<LinkedTicket[] | null>(null);
  const [mergeTarget, setMergeTarget] = useState<ThreadItem | null>(null);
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
  const [isInternalNote, setIsInternalNote] = useState(false);
  const lastTypingSentRef = useRef(0);
  const [teamMembers, setTeamMembers] = useState<InboxTeamMember[]>([]);
  const [currentUser, setCurrentUser] = useState<string | null>(null);
  type SectionKey =
    | 'activity'
    | 'actions'
    | 'info'
    | 'tags'
    | 'attachments'
    | 'pages'
    | 'notes'
    | 'conversations';
  const [openSections, setOpenSections] = useState<Record<SectionKey, boolean>>(() => {
    const defaults: Record<SectionKey, boolean> = {
      activity: true,
      actions: false,
      info: false,
      tags: false,
      attachments: false,
      pages: false,
      notes: false,
      conversations: false,
    };
    try {
      const saved = localStorage.getItem('instaflow_inbox_sections');
      return saved ? { ...defaults, ...JSON.parse(saved) } : defaults;
    } catch {
      return defaults;
    }
  });
  const [showDetails, setShowDetails] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1024);
  // Chat + details open on a laptop screen: fold the folder column into the chips above the
  // list (as on smaller screens) so the conversation keeps its width.
  const compactFolders = Boolean(activeSubId && showDetails);
  const detailsLoading = Boolean(activeSubId && showDetails && !leadDetails);
  // Once its place was held, the Details card fills in there instead of sliding in again.
  const detailsHeldRef = useRef(false);
  if (detailsLoading) detailsHeldRef.current = window.innerWidth >= 1024;
  else if (!showDetails) detailsHeldRef.current = false;
  const cardsWillMove = useChatCards(activeSubId, showDetails, leadDetails !== null);
  const toggleDetails = (on: boolean) => {
    cardsWillMove();
    setShowDetails(on);
  };
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messagesBoxRef = useRef<HTMLDivElement | null>(null);
  const filtersColRef = useRef<HTMLDivElement | null>(null);
  const threadListRef = useRef<HTMLDivElement | null>(null);
  const detailsScrollRef = useRef<HTMLDivElement | null>(null);
  // This person's chat theme for the open chat (its own one, or the all-chats one); null keeps
  // the default look.
  const chatLook = useChatThemeStyle(activeSubId);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const headerMenuRef = useRef<HTMLDivElement | null>(null);
  const headerMenuListRef = useRef<HTMLDivElement | null>(null);
  // The ⋯ menu is drawn over the whole page (not inside the chat column, which can be narrow
  // and would cut it off), placed under the button and kept inside the window.
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    if (!snoozeOpen) {
      if (!snoozeMounted) setMenuPos(null);
      return;
    }
    const place = () => {
      const btn = headerMenuRef.current?.getBoundingClientRect();
      if (!btn) return;
      const width = 240;
      const left = Math.min(Math.max(8, btn.right - width), window.innerWidth - width - 8);
      const top = btn.bottom + 8;
      setMenuPos({ top, left, maxHeight: Math.max(160, window.innerHeight - top - 12) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [snoozeOpen, snoozeMounted]);

  useEffect(() => {
    if (!snoozeOpen || window.innerWidth < 768) return; // on phones the sheet closes itself
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        headerMenuRef.current &&
        !headerMenuRef.current.contains(target) &&
        !headerMenuListRef.current?.contains(target)
      ) {
        setSnoozeOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSnoozeOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [snoozeOpen]);

  // Resizable panel widths
  const [listWidth, setListWidth] = useState(280);
  const [detailsWidth, setDetailsWidth] = useState(290);
  const draggingRef = useRef<'list' | 'details' | null>(null);

  /** Answers can arrive out of order: requests are numbered, and an older one never wins. */
  const listRequests = useRef({ last: 0, full: 0, fullAt: 0, chats: new Map<string, number>() });

  const loadThreads = async () => {
    const asked = listRequests.current;
    const nr = ++asked.last;
    const show = (data: ThreadItem[]) => {
      if (nr < asked.full) return;
      asked.full = nr;
      asked.fullAt = Date.now();
      // Chats that were fetched on their own since this was asked for are newer than this.
      asked.chats.forEach((n, id) => n < nr && asked.chats.delete(id));
      const newer = new Set(asked.chats.keys());
      setThreads((cur) =>
        newer.size
          ? [...cur.filter((t) => newer.has(t.subscriber_id)), ...data.filter((t) => !newer.has(t.subscriber_id))]
          : data,
      );
      const counts: Record<string, number> = {};
      for (const t of data) {
        if (t.unread_count && t.subscriber_id !== activeSubRef.current) counts[t.subscriber_id] = t.unread_count;
      }
      setUnreadSubs((cur) => {
        newer.forEach((id) => {
          delete counts[id];
          if (cur[id]) counts[id] = cur[id];
        });
        return counts;
      });
      const cu = data.find((t) => t.current_user)?.current_user;
      if (cu) setCurrentUser(cu);
      setLoadingThreads(false);
      setThreadsLoaded(true);
    };
    let loaded = false;
    void takePreloadedList()?.then((d) => {
      if (Array.isArray(d) && !loaded) show(d as ThreadItem[]);
    });
    try {
      let res: Response;
      try {
        res = await api('/api/inbox/threads');
      } catch {
        return; // offline: the live connection catches up when it reconnects
      }
      if (res.ok) {
        const data: ThreadItem[] = await res.json();
        loaded = true;
        show(data);
      }
    } finally {
      setLoadingThreads(false);
    }
  };

  /** Refresh only these chats in the list. One that no longer comes back was deleted or merged. */
  const loadChats = async (ids: string[]) => {
    const asked = listRequests.current;
    const nr = ++asked.last;
    let data: ThreadItem[];
    try {
      const res = await api(`/api/inbox/threads?${ids.map((id) => `ids=${encodeURIComponent(id)}`).join('&')}`);
      if (!res.ok) return;
      data = await res.json();
    } catch {
      return; // offline: the live connection catches up when it reconnects
    }
    if (nr < asked.full) return;
    const mine = new Set(ids.filter((id) => (asked.chats.get(id) ?? 0) < nr));
    mine.forEach((id) => asked.chats.set(id, nr));
    const fresh = data.filter((t) => mine.has(t.subscriber_id));
    setThreads((cur) => [...fresh, ...cur.filter((t) => !mine.has(t.subscriber_id))]);
    setUnreadSubs((cur) => {
      const next = { ...cur };
      mine.forEach((id) => delete next[id]);
      for (const t of fresh) {
        if (t.unread_count && t.subscriber_id !== activeSubRef.current) next[t.subscriber_id] = t.unread_count;
      }
      return next;
    });
  };

  const loadTeam = async () => {
    const res = await api('/api/inbox/team');
    if (res.ok) setTeamMembers(await res.json());
  };

  const suggestReply = async () => {
    if (!activeSubId) return;
    setSuggesting(true);
    setSuggestNote(null);
    try {
      const res = await api('/api/tickets/suggest-reply', {
        method: 'POST',
        ...jsonBody({ subscriber_id: activeSubId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        setSuggestNote(typeof data?.detail === 'string' ? data.detail : 'Could not suggest a reply. Try again.');
      } else if (data.status === 'ok') {
        setIsInternalNote(false);
        setReplyText(data.text);
        setSuggestNote(
          data.source === 'ai'
            ? 'Drafted by AI from your Knowledge. Check it before sending.'
            : `From your Q&A “${data.matched_question}”. Edit it if needed, then send.`,
        );
        requestAnimationFrame(() => textareaRef.current?.focus());
      } else if (data.status === 'no_knowledge') {
        setSuggestNote('Your Knowledge is empty. Add Q&As on the Knowledge page to get suggestions.');
      } else if (data.status === 'no_question') {
        setSuggestNote("The customer hasn't asked anything yet.");
      } else {
        setSuggestNote('No answer in your Knowledge for this question. Add one on the Knowledge page.');
      }
    } catch {
      // Offline or the server didn't answer: say so instead of leaving the box silently empty.
      setSuggestNote("Couldn't reach the server to suggest a reply. Try again.");
    } finally {
      setSuggesting(false);
    }
  };

  const [rewriteOpen, setRewriteOpen] = useState(false);
  const rewriteAnim = useAnimatedOpen(rewriteOpen);
  const [rewriting, setRewriting] = useState(false);
  const [rewriteUndo, setRewriteUndo] = useState<string | null>(null);
  const rewrite = async (style: 'friendly' | 'shorter' | 'formal' | 'fix') => {
    setRewriteOpen(false);
    const draft = replyText;
    if (!draft.trim()) return;
    setRewriting(true);
    setSuggestNote(null);
    try {
      const res = await api('/api/inbox/rewrite', { method: 'POST', ...jsonBody({ text: draft, style }) });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.status === 'ok') {
        setReplyText(data.text);
        setRewriteUndo(draft);
        requestAnimationFrame(() => textareaRef.current?.focus());
      } else if (data?.status === 'no_ai') {
        setSuggestNote('AI is not set up on this server.');
      } else {
        setSuggestNote(typeof data?.detail === 'string' ? data.detail : "Couldn't rewrite this. Try again.");
      }
    } finally {
      setRewriting(false);
    }
  };

  const summarize = async () => {
    const subId = activeSubId;
    if (!subId) return;
    setSummary({ subId, loading: true });
    let res: Response;
    try {
      res = await api(`/api/inbox/threads/${subId}/summary`, { method: 'POST' });
    } catch {
      setSummary((cur) => (cur?.subId === subId ? { subId, loading: false, note: "Couldn't reach the server. Try again." } : cur));
      return;
    }
    const data = await res.json().catch(() => null);
    let next: NonNullable<typeof summary> = { subId, loading: false };
    if (res.ok && data?.status === 'ok') {
      next = { ...next, problem: data.problem, done: data.done, waiting: data.waiting };
    } else if (data?.status === 'too_short') {
      next.note = "The customer hasn't written anything yet.";
    } else if (data?.status === 'no_ai') {
      next.note = 'AI is not set up on this server.';
    } else {
      next.note = typeof data?.detail === 'string' ? data.detail : "Couldn't summarise this chat. Try again.";
    }
    setSummary((cur) => (cur?.subId === subId ? next : cur));
  };

  const openThread = async (subId: string) => {
    if (activeSubId !== subId) {
      if (!activeSubId) cardsWillMove();
      // Each chat keeps its own half-written reply, so a draft never goes to the wrong person.
      if (activeSubId) draftsRef.current[activeSubId] = replyText;
      setReplyText(draftsRef.current[subId] ?? '');
      setSuggestNote(null);
      setRewriteUndo(null);
      // Never show the previous chat under the new one while it loads: a reply typed
      // against that screen would go to this customer.
      setMessages([]);
      setScheduled([]);
      setLeadDetails(null);
    }
    activeSubRef.current = subId;
    setActiveSubId(subId);
    setMissingChat(false);
    markUnread(subId, false);
    // A background tab loads the chat without telling the customer it was seen.
    const seen = document.visibilityState === 'visible' ? '' : '&seen=false';
    // Reloading the same chat keeps the older messages already loaded on screen.
    const limit = activeSubId === subId ? Math.max(100, messages.length) : 100;
    if (activeSubId !== subId) setHasOlder(false);
    const show = (d: any) => {
      setHasOlder(Boolean(d.has_more));
      const page: MessageItem[] = d.messages || [];
      const first = page[0];
      const reading = activeSubId === subId && first && latestRef.current && !latestRef.current.following();
      // Reading further up: the oldest ones don't drop out from under you when new ones come in.
      setMessages((cur) =>
        reading ? [...cur.filter((m) => m.id < first.id && m.created_at_ms <= first.created_at_ms), ...page] : page,
      );
      setScheduled(d.scheduled || []);
      setLeadDetails(d.lead || null);
      if (d.current_user || d.lead?.current_user) {
        setCurrentUser(d.current_user || d.lead.current_user);
      }
    };
    // Opened from Contacts: show what was loaded during the press while the real load runs.
    let loaded = false;
    void takePreloadedChat(subId)?.then((d) => {
      if (d && !loaded && activeSubRef.current === subId) show(d);
    });
    let res: Response;
    try {
      res = await api(`/api/inbox/threads/${subId}?limit=${limit}${seen}`);
    } catch {
      return; // offline: the live connection reloads it when it's back
    }
    // The agent moved to another chat while this one loaded: drop the stale answer.
    if (activeSubRef.current !== subId) return;
    if (res.status === 404) {
      setActiveSubId((cur) => (cur === subId ? null : cur));
      setMissingChat(true);
      return;
    }
    if (res.ok) {
      const d = await res.json();
      loaded = true;
      show(d);
    }
  };

  const loadViews = async () => {
    const res = await api('/api/inbox/views');
    if (!res.ok) return;
    const list: InboxViewItem[] = await res.json();
    setViews(list);
    // A view that was deleted (or unshared) since last time: fall back to the folders.
    // (Negative ids are team folders; they're checked against the teams list instead.)
    setActiveViewId((cur) => (cur !== null && cur > 0 && !list.some((v) => v.id === cur) ? null : cur));
  };

  // A refresh opens this chat again (App passes it back in).
  useEffect(() => keepValue('inbox.chat', () => activeSubRef.current), []);

  const teamsLoaded = useRef(false);
  useEffect(() => {
    if (!teams.length && !teamsLoaded.current) return;
    teamsLoaded.current = true;
    setActiveViewId((cur) =>
      cur !== null && cur < 0 && cur !== PERSON_VIEW && !teams.some((t) => t.id === -cur) ? null : cur,
    );
  }, [teams]);

  useEffect(() => {
    if (activeViewId === PERSON_VIEW) return; // only for this visit
    setPerson(null);
    if (activeViewId === null) window.localStorage.removeItem(viewKey);
    else window.localStorage.setItem(viewKey, String(activeViewId));
  }, [activeViewId, viewKey]);

  useEffect(() => {
    void loadThreads();
    void loadTeam();
    void loadViews();
    if (initialSubscriberId) void openThread(initialSubscriberId);
    api(`/api/saved-replies?project_id=${projectId}`)
      .then((r) => r.ok ? r.json() : [])
      .then((list: {
        id: number;
        title: string;
        text: string;
        add_tags?: string[];
        assign_to?: string | null;
        set_status?: MacroStatus | null;
        auto_send?: boolean;
      }[]) =>
        setSavedReplies(
          list.map((r) => ({
            id: r.id,
            cmd: `/${r.title.toLowerCase().replace(/\s+/g, '-')}`,
            label: r.title,
            text: r.text,
            add_tags: r.add_tags ?? [],
            assign_to: r.assign_to ?? null,
            set_status: r.set_status ?? null,
            auto_send: Boolean(r.auto_send),
          })),
        ),
      );
  }, [initialSubscriberId]);

  const stopTyping = (subId: string) => {
    window.clearTimeout(typingTimersRef.current[subId]);
    delete typingTimersRef.current[subId];
    setTypingSubs((cur) => {
      if (!cur[subId]) return cur;
      const next = { ...cur };
      delete next[subId];
      return next;
    });
    };

  // Live updates come in bursts (a message, then status, then a ticket change): one refresh
  // a quarter-second later covers them all. The open chat reloads only when it changed.
  const refreshTimerRef = useRef(0);
  const refreshChatRef = useRef(false);
  const refreshIdsRef = useRef<Set<string> | null>(new Set());
  const loadThreadsRef = useRef(loadThreads);
  loadThreadsRef.current = loadThreads;
  const openThreadRef = useRef(openThread);
  openThreadRef.current = openThread;
  /** `ids`: the chats that changed. None: something wider did, so the whole list reloads. */
  const scheduleRefresh = (reloadChat: boolean, ids: string[]) => {
    refreshChatRef.current = refreshChatRef.current || reloadChat;
    if (!ids.length) refreshIdsRef.current = null;
    ids.forEach((id) => refreshIdsRef.current?.add(id));
    if (refreshTimerRef.current) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = 0;
      const chat = refreshChatRef.current;
      refreshChatRef.current = false;
      const changed = refreshIdsRef.current;
      refreshIdsRef.current = new Set();
      // Now and then the whole list anyway, in case an update never arrived.
      const recent = Date.now() - listRequests.current.fullAt < 5 * 60_000;
      if (changed && changed.size <= 50 && recent) void loadChats(Array.from(changed));
      else void loadThreadsRef.current();
      const sub = activeSubRef.current;
      if (chat && sub) void openThreadRef.current(sub);
    }, 250);
  };

  const liveEventRef = useRef<(e: MessageEvent) => void>(() => {});
  liveEventRef.current = (e: MessageEvent) => {
      let event: { type?: string; subscriber_id?: string; data?: { role?: string } } = {};
      try {
        event = JSON.parse(String(e.data));
      } catch {
        /* unknown frame: just refresh */
      }
      const subId = event.subscriber_id || '';
      // Typing signals arrive every few seconds: show "typing…" without reloading anything.
      if (event.type === 'visitor.typing' && subId) {
        window.clearTimeout(typingTimersRef.current[subId]);
        typingTimersRef.current[subId] = window.setTimeout(() => stopTyping(subId), 5000);
        setTypingSubs((cur) => (cur[subId] ? cur : { ...cur, [subId]: true }));
        return;
      }
      if (event.type === 'agent.viewing' && subId) {
        const d = event.data as
          | { username?: string; name?: string; avatar_url?: string | null; viewing?: boolean }
          | undefined;
        const uname = d?.username || '';
        if (uname && uname !== currentUserRef.current) {
          const key = `${subId}:${uname}`;
          if (d?.viewing === false) {
            window.clearTimeout(peerViewTimersRef.current[key]);
            window.clearTimeout(peerTypeTimersRef.current[key]);
            delete peerViewTimersRef.current[key];
            delete peerTypeTimersRef.current[key];
            setPeerPresence((cur) => {
              if (!cur[subId]?.[uname]) return cur;
              const nextSub = { ...cur[subId] };
              delete nextSub[uname];
              const next = { ...cur };
              if (Object.keys(nextSub).length === 0) delete next[subId];
              else next[subId] = nextSub;
              return next;
            });
          } else {
            window.clearTimeout(peerViewTimersRef.current[key]);
            peerViewTimersRef.current[key] = window.setTimeout(() => {
              setPeerPresence((cur) => {
                if (!cur[subId]?.[uname]) return cur;
                const nextSub = { ...cur[subId] };
                delete nextSub[uname];
                const next = { ...cur };
                if (Object.keys(nextSub).length === 0) delete next[subId];
                else next[subId] = nextSub;
                return next;
              });
            }, 16_000);
            setPeerPresence((cur) => ({
              ...cur,
              [subId]: {
                ...(cur[subId] || {}),
                [uname]: {
                  username: uname,
                  name: d?.name || uname,
                  avatar_url: d?.avatar_url,
                  typing: cur[subId]?.[uname]?.typing ?? false,
                },
              },
            }));
          }
        }
        return;
      }
      if (event.type === 'agent.typing' && subId) {
        const d = event.data as
          | { username?: string; name?: string; team_name?: string; avatar_url?: string | null }
          | undefined;
        const uname = d?.username || '';
        if (uname && uname !== currentUserRef.current) {
          const key = `${subId}:${uname}`;
          window.clearTimeout(peerViewTimersRef.current[key]);
          peerViewTimersRef.current[key] = window.setTimeout(() => {
            setPeerPresence((cur) => {
              if (!cur[subId]?.[uname]) return cur;
              const nextSub = { ...cur[subId] };
              delete nextSub[uname];
              const next = { ...cur };
              if (Object.keys(nextSub).length === 0) delete next[subId];
              else next[subId] = nextSub;
              return next;
            });
          }, 16_000);
          window.clearTimeout(peerTypeTimersRef.current[key]);
          peerTypeTimersRef.current[key] = window.setTimeout(() => {
            setPeerPresence((cur) => {
              if (!cur[subId]?.[uname]?.typing) return cur;
              return {
                ...cur,
                [subId]: {
                  ...cur[subId],
                  [uname]: { ...cur[subId][uname], typing: false },
                },
              };
            });
          }, 5000);
          setPeerPresence((cur) => ({
            ...cur,
            [subId]: {
              ...(cur[subId] || {}),
              [uname]: {
                username: uname,
                name: d?.team_name || d?.name || uname,
                avatar_url: d?.avatar_url,
                typing: true,
              },
            },
          }));
        }
        return;
      }
      if (event.type === 'conversation.fields' && subId) {
        const values = ((event.data as { fields?: Record<string, FieldValue> } | undefined)?.fields) ?? {};
        setThreads((cur) => cur.map((t) => (t.subscriber_id === subId ? { ...t, fields: values } : t)));
        if (subId === activeSubId) setLeadDetails((cur) => (cur ? { ...cur, fields: values } : cur));
        return;
      }
      if (event.type === 'conversation.rated' && subId) {
        if (subId === activeSubId && event.data) {
          const rated = event.data as unknown as NonNullable<LeadDetails['conversation_rating']>;
          setLeadDetails((cur) => (cur ? { ...cur, conversation_rating: rated } : cur));
        }
        return;
      }
      if ((event.type === 'visitor.seen' || event.type === 'visitor.delivered') && subId) {
        const atMs = Number((event as { data?: { at_ms?: number } }).data?.at_ms || 0);
        if (!atMs) return;
        const key = event.type === 'visitor.seen' ? 'visitor_seen_at_ms' : 'visitor_delivered_at_ms';
        // Live ticks in the chat list: grey double tick when delivered, blue when seen.
        setThreads((cur) =>
          cur.map((t) => (t.subscriber_id === subId ? { ...t, [key]: Math.max(t[key] || 0, atMs) } : t)),
        );
        if (key === 'visitor_seen_at_ms' && subId === activeSubId) {
          setLeadDetails((cur) =>
            cur ? { ...cur, visitor_seen_at_ms: Math.max(cur.visitor_seen_at_ms || 0, atMs) } : cur,
          );
        }
        return;
      }
      if (event.type === 'contact.photo' && subId) {
        const url = (event as { data?: { profile_pic_url?: string | null } }).data?.profile_pic_url;
        if (url === undefined) return; // null: the photo was removed
        setThreads((cur) => cur.map((t) => (t.subscriber_id === subId ? { ...t, profile_pic_url: url } : t)));
        if (subId === activeSubId) setLeadDetails((cur) => (cur ? { ...cur, profile_pic_url: url } : cur));
        return;
      }
      if ((event.type === 'email.bounced' || event.type === 'email.clicked') && subId) {
        const data = (event as { data?: EmailBounce }).data;
        if (!data?.at_ms) return;
        const patch = event.type === 'email.bounced' ? { email_bounce: data } : { email_clicked_at_ms: data.at_ms };
        setThreads((cur) => cur.map((t) => (t.subscriber_id === subId ? { ...t, ...patch } : t)));
        if (subId === activeSubId) setLeadDetails((cur) => (cur ? { ...cur, ...patch } : cur));
        return;
      }
      if (event.type === 'message.created' && subId) {
        stopTyping(subId);
        if (event.data?.role === 'agent') {
          setPeerPresence((cur) => {
            const subPeers = cur[subId];
            if (!subPeers) return cur;
            let changed = false;
            const nextSub = { ...subPeers };
            for (const u of Object.keys(nextSub)) {
              if (nextSub[u].typing) {
                nextSub[u] = { ...nextSub[u], typing: false };
                changed = true;
              }
            }
            return changed ? { ...cur, [subId]: nextSub } : cur;
          });
        }
        if (event.data?.role === 'lead') {
          if (subId === activeSubId && document.visibilityState === 'visible') {
            void api(`/api/inbox/threads/${encodeURIComponent(subId)}/seen`, { method: 'POST' });
            window.setTimeout(() => {
              void api(`/api/inbox/threads/${encodeURIComponent(subId)}/mentions/seen`, {
                method: 'POST',
              }).then(() => window.dispatchEvent(new Event(NOTIFICATIONS_REFRESH_EVENT)));
            }, 1500);
          } else {
            markUnread(subId, true);
          }
        }
      }
      // Another teammate opening a chat changes nothing on this screen.
      if (event.type === 'agent.seen') return;
      if (event.type === 'agent.away') {
        void loadTeam();
        return;
      }
      const merged = (event.data as { merged?: string } | undefined)?.merged;
      scheduleRefresh(!subId || subId === activeSubRef.current, [subId, merged ?? ''].filter(Boolean));
  };

  // One live connection per project. It reconnects on its own (server restart, Wi-Fi drop,
  // laptop sleep) and catches up on whatever it missed while it was away.
  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws: WebSocket | null = null;
    let stopped = false;
    let retries = 0;
    let retryTimer = 0;
    let everOpen = false;
    const catchUp = () => {
      void loadThreadsRef.current();
      const sub = activeSubRef.current;
      if (sub) void openThreadRef.current(sub);
    };
    const connect = () => {
      ws = new WebSocket(`${proto}//${window.location.host}/ws/inbox?project_id=${projectId}`);
      ws.onopen = () => {
        if (everOpen) catchUp();
        everOpen = true;
        retries = 0;
      };
      ws.onmessage = (e: MessageEvent) => liveEventRef.current(e);
      ws.onclose = (e: CloseEvent) => {
        if (stopped) return;
        if (e.code === 4401 || e.code === 4403 || e.code === 4404) return; // signed out / no access
        retries += 1;
        retryTimer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(retries, 5)));
      };
    };
    connect();
    // Back to the tab: mark the open chat seen (it may have been skipped while hidden), and
    // reconnect at once if the connection dropped while the laptop slept.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const sub = activeSubRef.current;
      if (sub) void api(`/api/inbox/threads/${encodeURIComponent(sub)}/seen`, { method: 'POST' }).catch(() => {});
      if (ws && ws.readyState === WebSocket.CLOSED) {
        window.clearTimeout(retryTimer);
        retries = 0;
        connect();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      stopped = true;
      window.clearTimeout(retryTimer);
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = 0;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      ws?.close();
    };
  }, [projectId]);

  // Opening a chat (or being mentioned in the one you're reading) clears your yellow dot
  // and that chat's entries in the notification bell.
  const activeMentioned = Boolean(
    activeSubId && threads.find((t) => t.subscriber_id === activeSubId)?.mentioned_me,
  );
  useEffect(() => {
    if (!activeSubId) return;
    if (activeMentioned) {
      setThreads((cur) =>
        cur.map((t) => (t.subscriber_id === activeSubId ? { ...t, mentioned_me: false } : t)),
      );
    }
    void api(`/api/inbox/threads/${encodeURIComponent(activeSubId)}/mentions/seen`, {
      method: 'POST',
    }).then(() => window.dispatchEvent(new Event(NOTIFICATIONS_REFRESH_EVENT)));
  }, [activeSubId, activeMentioned]);

  // Searching looks through every chat on the server: messages, notes and contact details.
  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    let stale = false;
    const timer = window.setTimeout(() => {
      void api(`/api/inbox/search?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : []))
        .then((hits: SearchHit[]) => {
          if (stale) return;
          setSearchResults(hits);
          setSearching(false);
        })
        .catch(() => {
          if (stale) return;
          setSearchResults([]);
          setSearching(false);
        });
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [search, projectId]);

  // Tell the notification listener which chat is open (no alert for the chat you're reading).
  useEffect(() => {
    inboxView.activeSubId = activeSubId;
    return () => {
      inboxView.activeSubId = null;
    };
  }, [activeSubId]);

  useEffect(() => {
    const timers = typingTimersRef.current;
    return () => Object.values(timers).forEach((t) => window.clearTimeout(t));
  }, []);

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

  const effectiveCurrentUser = currentUser || leadDetails?.current_user || null;
  const [openReply, setOpenReply] = useState<string | null>(null);
  const shownChatRef = useRef<ShownChat | null>(null);
  const latestRef = useRef<LatestHandle | null>(null);
  const outbox = useOutbox().filter((o) => o.project === projectId && (!o.author || o.author === effectiveCurrentUser));
  const { arrived, waiting } = matchReplies(
    messages,
    leadDetails ? outbox.filter((o) => o.chat === activeSubId) : [],
  );
  /** Per chat, its newest reply that hasn't gone out: the list shows that one, like WhatsApp. */
  const unsentIn = new Map(outbox.filter((o) => o.status !== 'sent').map((o) => [o.chat, o]));
  const bubbleKey = (m: MessageItem) => {
    const cid = m.outgoing?.cid ?? arrived.get(m.id) ?? shownAsReply(m.id);
    return cid ? `out-${cid}` : `msg-${m.id}`;
  };
  const myAgent = messages.filter((m) => m.role === 'agent' && m.author === effectiveCurrentUser && m.agent).pop()?.agent;
  const shownMessages: MessageItem[] = [
    ...messages,
    ...waiting.map((o, i) => ({
      id: -1 - i,
      role: 'agent',
      text: o.text,
      created_at_ms: o.createdAt,
      author: o.author,
      agent: myAgent ?? { name: o.author ?? 'You', initials: initialsOf(o.author) },
      outgoing: o,
      attachments: outgoingAttachments(o),
    })),
  ];
  const arrivedKey = Array.from(arrived.keys()).join();
  useEffect(() => {
    settleReplies(arrived);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrivedKey]);
  const chatMatchIds = useMemo(() => {
    const q = chatSearchOpen ? chatSearchQuery.trim().toLowerCase() : '';
    if (!q) return [] as number[];
    return messages.filter((m) => (m.text || '').toLowerCase().includes(q)).map((m) => m.id);
  }, [chatSearchOpen, chatSearchQuery, messages]);

  const activeChatMatchId =
    chatMatchIds.length > 0 ? chatMatchIds[Math.min(chatSearchIdx, chatMatchIds.length - 1)] : null;

  // Only the end of a long chat is drawn, and more as you scroll up: with a thousand messages
  // every key press would otherwise redraw them all. Steps of 50, so it rarely moves.
  // Kept outside React's state: only remembering it must not draw this whole page again, which was
  // felt as a hitch on the first turn of the wheel.
  const drawnFromRef = useRef<{ chat: string | null; at: number } | null>(null);
  const [, drawAgain] = useState(0);
  const drawnFrom = drawnFromRef.current;
  const isLongChat = shownMessages.length > DRAWN;
  const newestFrom = isLongChat ? shownMessages[Math.floor((shownMessages.length - DRAWN) / 50) * 50].created_at_ms : 0;
  let drawFrom = newestFrom;
  if (drawnFrom && drawnFrom.chat === activeSubId) drawFrom = Math.min(drawFrom, drawnFrom.at);
  if (isLongChat && activeChatMatchId !== null) {
    const match = shownMessages.findIndex((m) => m.id === activeChatMatchId);
    // With enough above it that going there doesn't draw more, which would stop the scroll halfway.
    if (match >= 0) drawFrom = Math.min(drawFrom, shownMessages[Math.max(0, match - DRAWN)].created_at_ms);
  }
  const firstDrawn = isLongChat ? Math.max(0, shownMessages.findIndex((m) => m.created_at_ms >= drawFrom)) : 0;
  const longChatRef = useRef<(box: HTMLElement) => void>(() => {});
  const trimTimer = useRef(0);
  const olderTimer = useRef(0);
  const drawOlder = (box: HTMLElement, count: number) => {
    prependRef.current = { height: box.scrollHeight, top: box.scrollTop };
    drawnFromRef.current = { chat: activeSubId, at: shownMessages[Math.max(0, firstDrawn - count)].created_at_ms };
    flushSync(() => drawAgain((n) => n + 1));
  };
  const olderSoonRef = useRef<(box: HTMLElement) => void>(() => {});
  olderSoonRef.current = (box) => {
    if (box.scrollTop > OLDER_SOON_PX || box.scrollHeight - box.scrollTop - box.clientHeight < 64) return;
    if (firstDrawn > 0) drawOlder(box, DRAWN);
    else if (hasOlder) void loadOlder();
  };
  longChatRef.current = (box) => {
    window.clearTimeout(trimTimer.current);
    window.clearTimeout(olderTimer.current);
    // Adding messages takes a moment, so it is done while the scrolling pauses.
    olderTimer.current = window.setTimeout(() => olderSoonRef.current(box), 120);
    if (!isLongChat) return;
    const kept = drawnFromRef.current;
    if (box.scrollHeight - box.scrollTop - box.clientHeight < 64) {
      // Back at the newest message for a moment: the old ones aren't needed any more.
      if (kept) {
        trimTimer.current = window.setTimeout(() => {
          drawnFromRef.current = null;
          if (kept.at < newestFrom) drawAgain((n) => n + 1);
        }, 600);
      }
    } else if (firstDrawn > 0 && box.scrollTop < OLDER_NOW_PX) {
      drawOlder(box, 40); // no pause so far, and the top is close: a few now
    } else if (!kept || kept.chat !== activeSubId || kept.at > drawFrom) {
      drawnFromRef.current = { chat: activeSubId, at: drawFrom }; // reading: nothing may go away above
    }
  };
  useEffect(() => {
    const box = messagesBoxRef.current;
    if (!box) return;
    const onScroll = () => longChatRef.current(box);
    box.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.clearTimeout(trimTimer.current);
      window.clearTimeout(olderTimer.current);
      box.removeEventListener('scroll', onScroll);
    };
  }, [activeSubId]);
  useSpringyMessages(messagesBoxRef, activeSubId);
  const newestShown = shownMessages.length ? bubbleKey(shownMessages[shownMessages.length - 1]) : '';
  // Before the browser paints, so a new message and the scroll to it show as one movement.
  useLayoutEffect(() => {
    const box = messagesBoxRef.current;
    const kept = prependRef.current;
    prependRef.current = null;
    if (box && kept) {
      // Older messages were added above: stay on the message you were looking at.
      box.scrollTop = box.scrollHeight - kept.height + kept.top;
      shownChatRef.current = moveNewMessages(box, null, activeSubId, 0);
      return;
    }
    if (!box) return;
    const shown = shownChatRef.current;
    if (!leadDetails || shown?.chat !== activeSubId) {
      latestRef.current?.follow(); // just opened: at its newest message
    } else {
      const fresh = shownMessages.filter((m) => m.created_at_ms >= drawFrom && !shown.keys.has(bubbleKey(m)));
      const mine = (m: MessageItem) =>
        Boolean(m.outgoing) || (m.role === 'agent' && Boolean(m.author) && m.author === effectiveCurrentUser);
      const myNote = leadDetails.notes?.some(
        (n) => n.kind !== 'system' && n.author_username === effectiveCurrentUser && !shown.keys.has(`note-${n.id}`),
      );
      if (myNote || fresh.some(mine)) latestRef.current?.follow();
      else if (latestRef.current && !latestRef.current.following()) {
        // Reading further up: stay there, and count what arrives on the button.
        latestRef.current.missed(fresh.length);
        shownChatRef.current = moveNewMessages(box, null, activeSubId, 0);
        return;
      }
    }
    const from = box.scrollTop;
    box.scrollTop = box.scrollHeight;
    shownChatRef.current = leadDetails
      ? moveNewMessages(box, shownChatRef.current, activeSubId, box.scrollTop - from)
      : null;
  }, [activeSubId, Boolean(leadDetails), newestShown, shownMessages.length, drawFrom, leadDetails?.notes?.length, activeSubId ? typingSubs[activeSubId] : undefined]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (emailExpanded) {
      el.style.height = '';
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, Math.max(40, el.scrollHeight))}px`;
    if (dictation.listening) el.scrollTop = el.scrollHeight; // keep the newest spoken words in view
  }, [replyText, emailExpanded, dictation.listening, dictation.interim]);

  /** After a send: clear the box only if the agent is still on that chat. If they moved on,
   * what's in the box now is a new draft for someone else: keep it, and drop the sent one. */
  const finishSend = (subId: string) => {
    if (activeSubRef.current === subId) {
      setReplyText('');
      setRewriteUndo(null);
    }
    delete draftsRef.current[subId];
  };

  const sendReply = async () => {
    if (isInternalNote) {
      if (!activeSubId || !replyText.trim() || savingNote) return;
      setSavingNote(true);
      setSendError('');
      try {
        const res = await api(`/api/inbox/threads/${activeSubId}/notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: replyText.trim() }),
        });
        if (res.ok) {
          finishSend(activeSubId);
          if (activeSubRef.current === activeSubId) await openThread(activeSubId);
        } else {
          const err = (await res.json().catch(() => null)) as { detail?: unknown } | null;
          setSendError(typeof err?.detail === 'string' ? err.detail : 'Could not save internal note.');
        }
      } catch {
        setSendError('Network error — could not save internal note.');
      } finally {
        setSavingNote(false);
      }
      return;
    }
    if (!activeSubId || !replyText.trim()) return;
    const email = leadDetails?.channel === 'email';
    const macro = pendingMacro;
    const text = replyText.trim();
    finishSend(activeSubId);
    setPendingMacro(null);
    setCcEdited(false);
    setCcInput('');
    setCcOpen(false);
    setBccList([]);
    setBccInput('');
    setBccOpen(false);
    setEmailExpanded(false);
    queueReply(text, macro, {
      cc: email && ccEdited ? ccList : undefined,
      bcc: email && bccList.length ? bccList : undefined,
    });
  };

  /** Show the reply in the chat right away, and send it. */
  const queueReply = (
    text: string,
    macro: QuickReplyMacro | null,
    extra: Pick<OutgoingReply, 'cc' | 'bcc' | 'article'> = {},
  ) => {
    if (!activeSubId) return;
    void deliver(
      addReply({
        project: projectId,
        chat: activeSubId,
        text,
        author: effectiveCurrentUser,
        macro: macro ?? undefined,
        ...extra,
        createdAt: Math.max(Date.now(), (messages[messages.length - 1]?.created_at_ms ?? 0) + 1),
        afterId: messages.reduce((top, m) => Math.max(top, m.id), 0),
      }),
    );
  };

  // Replies that a page reload or signing out cut off carry on, for the person who wrote them.
  useEffect(() => {
    outbox
      .filter((o) => o.status === 'sending' && o.author && o.author === effectiveCurrentUser && !isUnderWay(o.cid))
      .forEach((o) => void deliver(o));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveCurrentUser, projectId]);

  const deliver = async (reply: OutgoingReply) => {
    const sent = await deliverReply(reply);
    const here = getProjectId() === reply.project;
    if (!sent) {
      // If it got through after all, the reload finds it and it stops showing as not sent.
      if (here && activeSubRef.current === reply.chat) void openThreadRef.current(reply.chat);
      return;
    }
    if (reply.macro && here) await executeMacroActions(reply.chat, reply.macro as QuickReplyMacro);
    else if (here && activeSubRef.current === reply.chat) await openThreadRef.current(reply.chat);
    else if (here) void loadChats([reply.chat]);
    // Normally replaced by the saved message by now.
    window.setTimeout(() => discardReply(reply.cid), 1500);
  };

  /** Take a reply that wasn't sent back into the box. */
  const editReply = (reply: OutgoingReply) => {
    discardReply(reply.cid);
    setIsInternalNote(false);
    setReplyText((cur) => (cur.trim() ? `${reply.text}\n${cur}` : reply.text));
    if (reply.macro) setPendingMacro(reply.macro as QuickReplyMacro);
    if (reply.cc) {
      setCcList(reply.cc);
      setCcEdited(true);
    }
    if (reply.bcc) setBccList(reply.bcc);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const sendArticle = (article: HelpArticleChoice) => {
    if (!activeSubId) return;
    // Whatever is typed goes along with the article, like Intercom.
    const text = replyText.trim();
    finishSend(activeSubId);
    setArticleOpen(false);
    setArticleQuery('');
    queueReply(text, null, { article: { id: article.id, title: article.title, description: article.description } });
  };

  useEffect(() => {
    activeSubRef.current = activeSubId;
    setScheduleOpen(false);
    setScheduleError('');
    setPendingMacro(null);
    setCcEdited(false);
    setBccList([]);
    setBccInput('');
    setBccOpen(false);
    setEmailExpanded(false);
  }, [activeSubId]);

  // Load who is copied whenever an email conversation opens or reloads (unless being edited).
  const ccKey = `${leadDetails?.subscriber_id ?? ''}|${(leadDetails?.email_cc ?? []).join(',')}`;
  useEffect(() => {
    if (ccEdited) return;
    setCcList(leadDetails?.email_cc ?? []);
    setCcOpen(false);
    setCcInput('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ccKey]);

  const addCc = () => {
    const parts = ccInput.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const valid = parts.filter((x) => /^[^@\s<>"(),;:]+@[^@\s.]+(\.[^@\s.]+)+$/.test(x));
    if (!valid.length) return;
    setCcList((cur) => [...cur, ...valid.filter((x) => !cur.includes(x))].slice(0, 10));
    setCcEdited(true);
    setCcInput(parts.filter((x) => !valid.includes(x)).join(', '));
  };
  const removeCc = (addr: string) => {
    setCcList((cur) => cur.filter((x) => x !== addr));
    setCcEdited(true);
  };
  const addBcc = () => {
    const parts = bccInput.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const valid = parts.filter((x) => /^[^@\s<>"(),;:]+@[^@\s.]+(\.[^@\s.]+)+$/.test(x));
    if (!valid.length) return;
    setBccList((cur) => [...cur, ...valid.filter((x) => !cur.includes(x))].slice(0, 10));
    setBccInput(parts.filter((x) => !valid.includes(x)).join(', '));
  };
  const removeBcc = (addr: string) => setBccList((cur) => cur.filter((x) => x !== addr));

  // Email formatting buttons: they write the same light Markdown the timeline and email use.
  const applyFormat = (kind: 'bold' | 'italic' | 'ul' | 'ol' | 'link') => {
    const el = textareaRef.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b, value } = el;
    const sel = value.slice(a, b);
    let next: string;
    let selA: number;
    let selB: number;
    if (kind === 'bold' || kind === 'italic') {
      const m = kind === 'bold' ? '**' : '_';
      const word = sel || (kind === 'bold' ? 'bold text' : 'italic text');
      next = value.slice(0, a) + m + word + m + value.slice(b);
      selA = a + m.length;
      selB = selA + word.length;
    } else if (kind === 'link') {
      const word = sel || 'link text';
      next = `${value.slice(0, a)}[${word}](https://)${value.slice(b)}`;
      selA = a + word.length + 3;
      selB = selA + 8; // "https://" is selected, ready to paste the address over it
    } else {
      const start = value.lastIndexOf('\n', a - 1) + 1;
      const lines = value.slice(start, b).split('\n');
      const out = lines.map((l, n) => (kind === 'ul' ? `- ${l}` : `${n + 1}. ${l}`)).join('\n');
      next = value.slice(0, start) + out + value.slice(b);
      selA = sel ? start : start + out.length;
      selB = start + out.length;
    }
    setReplyText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(selA, selB);
    });
  };

  const clearEmailComposer = () => {
    setCcEdited(false);
    setCcInput('');
    setCcOpen(false);
    setBccList([]);
    setBccInput('');
    setBccOpen(false);
    setEmailExpanded(false);
    setReplyText('');
    setRewriteUndo(null);
  };

  const scheduleReply = async (sendAtMs: number) => {
    if (!activeSubId || !replyText.trim() || scheduleBusy) return;
    setScheduleBusy(true);
    setScheduleError('');
    try {
      const res = await api(`/api/inbox/threads/${encodeURIComponent(activeSubId)}/scheduled`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: replyText.trim(),
          send_at_ms: sendAtMs,
          ...(ccEdited ? { cc: ccList } : {}),
          ...(bccList.length ? { bcc: bccList } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        setScheduleError(typeof err?.detail === 'string' ? err.detail : 'Could not schedule it.');
        return;
      }
      setScheduleOpen(false);
      clearEmailComposer();
      await openThread(activeSubId);
    } finally {
      setScheduleBusy(false);
    }
  };

  const scheduledAction = async (item: ScheduledItem, action: 'cancel' | 'send' | 'edit') => {
    if (!activeSubId || scheduledBusyId !== null) return;
    setScheduledBusyId(item.id);
    try {
      const res = await api(
        action === 'send' ? `/api/inbox/scheduled/${item.id}/send` : `/api/inbox/scheduled/${item.id}`,
        { method: action === 'send' ? 'POST' : 'DELETE' },
      );
      if (res.ok && action === 'edit') {
        // Back into the composer, ready to change and send or schedule again.
        setIsInternalNote(false);
        setReplyText((cur) => (cur.trim() ? `${cur.trimEnd()}\n\n${item.text}` : item.text));
        if (item.bcc.length) setBccList(item.bcc);
        requestAnimationFrame(() => textareaRef.current?.focus());
      }
      await openThread(activeSubId);
    } finally {
      setScheduledBusyId(null);
    }
  };

  // Esc shrinks the big email window back (unless a quick-reply or mention list used it).
  useEffect(() => {
    if (!emailExpanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) setEmailExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [emailExpanded]);

  /** Photos and files show in the chat at once, and go out in the order they were picked. */
  const sendFiles = async (picked: File[]) => {
    if (!activeSubId || !picked.length) return;
    const chat = activeSubId;
    const afterId = messages.reduce((top, m) => Math.max(top, m.id), 0);
    const newest = messages[messages.length - 1]?.created_at_ms ?? 0;
    const sizes = await Promise.all(picked.map((f) => (f.type.startsWith('image/') ? photoSize(f) : undefined)));
    picked.forEach((file, i) => {
      const kind = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : 'file';
      const reply = addReply(
        {
          project: projectId,
          chat,
          text: '',
          author: effectiveCurrentUser,
          media: { kind, name: file.name, size: file.size, ...sizes[i] },
          createdAt: Math.max(Date.now(), newest + 1) + i,
          afterId,
        },
        file,
      );
      if (reply.status === 'sending') void deliver(reply);
    });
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

  /** Give the open chat to a team (or to no team). */
  const saveTeam = async (teamId: number | null) => {
    if (!activeSubId) return;
    const sid = activeSubId;
    const res = await api(`/api/inbox/threads/${encodeURIComponent(sid)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ team_id: teamId }),
    });
    if (!res.ok) return;
    setThreads((cur) => cur.map((t) => (t.subscriber_id === sid ? { ...t, team_id: teamId } : t)));
    setLeadDetails((cur) => (cur && cur.subscriber_id === sid ? { ...cur, team_id: teamId } : cur));
  };

  /** Fill in (or clear) a custom field on the open chat. Returns an error message or null. */
  const saveChatField = async (fieldId: string, value: FieldValue | null): Promise<string | null> => {
    if (!activeSubId) return 'No chat open';
    const sid = activeSubId;
    const res = await api(`/api/inbox/threads/${encodeURIComponent(sid)}/fields`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: { [fieldId]: value } }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) return typeof data?.detail === 'string' ? data.detail : 'Couldn’t save. Try again.';
    const values = (data?.fields ?? {}) as Record<string, FieldValue>;
    setThreads((cur) => cur.map((t) => (t.subscriber_id === sid ? { ...t, fields: values } : t)));
    setLeadDetails((cur) => (cur && cur.subscriber_id === sid ? { ...cur, fields: values } : cur));
    return null;
  };

  /** Star or unstar the open chat as priority. Shows at once; undone if the server says no. */
  const togglePriority = async (subId = activeSubId) => {
    if (!subId) return;
    const current =
      leadDetails?.subscriber_id === subId
        ? Boolean(leadDetails.priority)
        : Boolean(threads.find((t) => t.subscriber_id === subId)?.priority);
    const set = (v: boolean) => {
      setThreads((cur) => cur.map((t) => (t.subscriber_id === subId ? { ...t, priority: v } : t)));
      setLeadDetails((cur) => (cur && cur.subscriber_id === subId ? { ...cur, priority: v } : cur));
    };
    set(!current);
    try {
      const res = await api(`/api/inbox/threads/${encodeURIComponent(subId)}`, {
        method: 'PATCH',
        ...jsonBody({ priority: !current }),
      });
      if (!res.ok) set(current);
    } catch {
      set(current);
    }
  };

  /** Put an emoji where the cursor is in the reply box. */
  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? replyText.length;
    const end = el?.selectionEnd ?? start;
    setReplyText((cur) => cur.slice(0, start) + emoji + cur.slice(end));
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      const box = textareaRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const saveNoteEdit = async () => {
    if (!activeSubId || !editingNote || editingNote.saving) return;
    const text = editingNote.text.trim();
    if (!text) {
      setEditingNote({ ...editingNote, error: 'A note can’t be empty. Delete it instead.' });
      return;
    }
    setEditingNote({ ...editingNote, saving: true, error: '' });
    let res: Response;
    try {
      res = await api(`/api/inbox/threads/${activeSubId}/notes/${editingNote.id}`, {
        method: 'PATCH',
        ...jsonBody({ text }),
      });
    } catch {
      setEditingNote((cur) => (cur ? { ...cur, saving: false, error: "Couldn't reach the server." } : cur));
      return;
    }
    if (!res.ok) {
      const msg = await refusal(res, "Couldn't save the note.");
      setEditingNote((cur) => (cur ? { ...cur, saving: false, error: msg } : cur));
      return;
    }
    setEditingNote(null);
    await openThread(activeSubId);
  };

  /** The note text, or the box to change it while it's being edited. */
  const noteBody = (n: LeadNote, tone: 'amber' | 'plain') => {
    if (editingNote?.id !== n.id) return null;
    return (
      <div className="space-y-1.5">
        <textarea
          autoFocus
          value={editingNote.text}
          onChange={(e) => setEditingNote({ ...editingNote, text: e.target.value, error: '' })}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setEditingNote(null);
            } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void saveNoteEdit();
            }
          }}
          rows={Math.min(8, Math.max(2, editingNote.text.split('\n').length))}
          aria-label="Edit note"
          className={`w-full rounded-lg px-2.5 py-1.5 text-[13px] leading-relaxed outline-none resize-y ${
            tone === 'amber'
              ? 'bg-black/30 border border-amber-500/40 text-amber-50 focus:border-amber-400'
              : 'bg-black/30 border border-white/[0.12] text-zinc-100 focus:border-sky-500'
          }`}
        />
        {editingNote.error && <div className="text-[11px] text-rose-400">{editingNote.error}</div>}
        <div className="flex items-center justify-end gap-1.5">
          <span className="mr-auto text-[10px] text-zinc-500">Ctrl+Enter to save · Esc to cancel</span>
          <button
            type="button"
            onClick={() => setEditingNote(null)}
            className="px-2.5 py-1 rounded-md text-[11.5px] text-zinc-300 hover:bg-white/[0.08]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={editingNote.saving}
            onClick={() => void saveNoteEdit()}
            className="px-2.5 py-1 rounded-md text-[11.5px] font-medium bg-amber-500 text-black hover:bg-amber-400 disabled:opacity-60"
          >
            {editingNote.saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    );
  };
  const canEditNote = (n: LeadNote) => Boolean(n.author_username && n.author_username === effectiveCurrentUser);

  // Every photo in the open chat, oldest first: the viewer steps through them.
  const chatImages = messages.flatMap((m) =>
    getMessageAttachments(m)
      .filter((a) => a.type === 'image' && a.url)
      .map((a) => ({ url: a.url, name: a.name, at: m.created_at_ms })),
  );
  /** Open a photo in the viewer (Ctrl/Cmd-click still opens it in a new tab). */
  const viewPhoto = (e: React.MouseEvent, url: string, name?: string) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    const at = chatImages.findIndex((i) => i.url === url);
    setViewer(at >= 0 ? { images: chatImages, index: at } : { images: [{ url, name }], index: 0 });
  };

  const saveTranscript = async () => {
    setSnoozeOpen(false);
    if (!activeSubId) return;
    const error = await downloadFile(
      `/api/exports/transcript/${encodeURIComponent(activeSubId)}.txt?tz_offset_min=${TZ_OFFSET_MIN}`,
    );
    if (error) window.alert(error);
  };

  /** AI writes a draft help article from the open chat. */
  const writeArticle = async () => {
    setSnoozeOpen(false);
    if (!activeSubId || !onOpenHelpArticle) return;
    setArticleBusy(true);
    setArticleNote(null);
    try {
      const res = await api('/api/help/articles/from-chat', {
        method: 'POST',
        ...jsonBody({ subscriber_id: activeSubId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.id) {
        setArticleNote(typeof data?.detail === 'string' ? data.detail : 'Could not write the article. Try again.');
      } else {
        onOpenHelpArticle(data.id);
      }
    } finally {
      setArticleBusy(false);
    }
  };

  // Keyboard shortcuts (like Intercom). They never fire while typing in a box.
  const shortcutRef = useRef<(e: KeyboardEvent) => void>(() => {});
  shortcutRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.target as HTMLElement | null;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    if (viewer || confirmAction || emojiOpen || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    if (shortcutsOpen) {
      if (e.key === 'Escape' || e.key === '?' || (e.shiftKey && e.code === 'Slash')) setShortcutsOpen(false);
      return;
    }
    // Shift + the "/" key is "?" (some keyboards and tools don't report the "?" itself).
    const key = e.shiftKey && e.code === 'Slash' ? '?' : e.key;
    const go = (step: number) => {
      if (filteredThreads.length === 0 || searchResults !== null) return;
      const at = filteredThreads.findIndex((t) => t.subscriber_id === activeSubId);
      const next = at < 0 ? 0 : Math.min(filteredThreads.length - 1, Math.max(0, at + step));
      const sub = filteredThreads[next]?.subscriber_id;
      if (sub && sub !== activeSubId) void openThread(sub);
    };
    const focusBox = (note: boolean) => {
      setIsInternalNote(note);
      requestAnimationFrame(() => textareaRef.current?.focus());
    };
    const actions: Record<string, () => void> = {
      '?': () => setShortcutsOpen(true),
      j: () => go(1),
      k: () => go(-1),
      '/': () => document.querySelector<HTMLInputElement>('[data-tour="list-tools"] input')?.focus(),
    };
    if (activeSubId) {
      Object.assign(actions, {
        r: () => focusBox(false),
        n: () => focusBox(true),
        p: () => void togglePriority(),
        c: () => activeStatus !== 'closed' && void setConversationStatus('closed'),
        o: () => activeStatus !== 'open' && void setConversationStatus('open'),
        s: () => activeStatus === 'open' && setSnoozeOpen(true),
        a: () => effectiveCurrentUser && leadDetails?.assigned_to !== effectiveCurrentUser && void saveAssignedTo(effectiveCurrentUser),
      });
    }
    const run = actions[key] ?? actions[key.toLowerCase()];
    if (!run || (key.length === 1 && key !== key.toLowerCase())) return;
    e.preventDefault();
    run();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => shortcutRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** "Load older messages": the next page above the oldest one on screen. */
  const loadOlder = async () => {
    const sub = activeSubId;
    const oldest = messages[0]?.id;
    if (!sub || !oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await api(`/api/inbox/threads/${sub}?seen=false&limit=100&before_id=${oldest}`);
      if (!res.ok || activeSubRef.current !== sub) return;
      const d = await res.json();
      const box = messagesBoxRef.current;
      if (box) prependRef.current = { height: box.scrollHeight, top: box.scrollTop };
      const older = (d.messages || []) as MessageItem[];
      if (older.length) drawnFromRef.current = { chat: sub, at: older[0].created_at_ms };
      setMessages((cur) => {
        const have = new Set(cur.map((m) => m.id));
        return [...older.filter((m) => !have.has(m.id)), ...cur];
      });
      setHasOlder(Boolean(d.has_more));
    } catch {
      /* offline: the button stays, try again */
    } finally {
      setLoadingOlder(false);
    }
  };

  const openPicker = (kind: 'merge' | 'ticket') => {
    setPicker(kind);
    setMergeTarget(null);
    setPickerQuery('');
    setPickerError('');
    setTicketHits(null);
  };

  /** Merge the open chat into another one (it closes; its history shows there). */
  const mergeInto = async (targetSub: string) => {
    const from = activeSubId;
    if (!from || pickerBusy) return;
    setPickerBusy(true);
    setPickerError('');
    try {
      const res = await api(`/api/inbox/threads/${encodeURIComponent(targetSub)}/merge`, {
        method: 'POST',
        ...jsonBody({ from_subscriber_id: from }),
      });
      if (!res.ok) {
        setPickerError(await refusal(res, "Couldn't merge these chats."));
        return;
      }
      setPicker(null);
      await loadThreads();
      await openThread(targetSub);
    } catch {
      setPickerError("Couldn't reach the server.");
    } finally {
      setPickerBusy(false);
    }
  };

  const linkTicket = async (ticketId: number) => {
    const sub = activeSubId;
    if (!sub || pickerBusy) return;
    setPickerBusy(true);
    setPickerError('');
    try {
      const res = await api(`/api/inbox/threads/${encodeURIComponent(sub)}/ticket-links`, {
        method: 'POST',
        ...jsonBody({ ticket_id: ticketId }),
      });
      if (!res.ok) {
        setPickerError(await refusal(res, "Couldn't link the ticket."));
        return;
      }
      const linked: LinkedTicket[] = await res.json();
      setLeadDetails((cur) => (cur && cur.subscriber_id === sub ? { ...cur, linked_tickets: linked } : cur));
      setPicker(null);
    } catch {
      setPickerError("Couldn't reach the server.");
    } finally {
      setPickerBusy(false);
    }
  };

  const unlinkTicket = async (ticketId: number) => {
    const sub = activeSubId;
    if (!sub) return;
    const res = await api(`/api/inbox/threads/${encodeURIComponent(sub)}/ticket-links/${ticketId}`, {
      method: 'DELETE',
    }).catch(() => null);
    if (res?.ok) {
      const linked: LinkedTicket[] = await res.json();
      setLeadDetails((cur) => (cur && cur.subscriber_id === sub ? { ...cur, linked_tickets: linked } : cur));
    }
  };

  // Ticket search for the "Link to a ticket" picker (number, subject, name or email).
  useEffect(() => {
    if (picker !== 'ticket') return;
    let stale = false;
    const t = window.setTimeout(() => {
      const q = pickerQuery.trim();
      void api(`/api/tickets?status=active${q ? `&q=${encodeURIComponent(q)}` : ''}`)
        .then((r) => (r.ok ? r.json() : []))
        .then((rows: LinkedTicket[]) => {
          if (!stale) setTicketHits(rows.filter((r) => r.subscriber_id !== activeSubRef.current).slice(0, 30));
        })
        .catch(() => !stale && setTicketHits([]));
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(t);
    };
  }, [picker, pickerQuery]);

  const saveAssignedTo = async (assignedTo: string) => {
    if (!activeSubId) return;
    const res = await api(`/api/inbox/threads/${activeSubId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assigned_to: assignedTo || null }),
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
    else setSuggestNote(await refusal(res, "Couldn't delete this note."));
  };

  const copyValue = (key: string, val: string) => {
    void navigator.clipboard?.writeText(val);
    setCopiedField(key);
    setTimeout(() => setCopiedField((cur) => (cur === key ? null : cur)), 1600);
  };

  const toggleSection = (key: SectionKey) => {
    setOpenSections((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem('instaflow_inbox_sections', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // Phones: a chat swiped in the list. Shown at once, and taken back if it couldn't be saved.
  const phone = usePhone();
  const [snoozeSub, setSnoozeSub] = useState<string | null>(null);
  const setChatStatus = async (t: ThreadItem, next: ConversationStatus, until?: number) => {
    const show = (status: ThreadItem['conversation_status'], at: number | null | undefined) =>
      setThreads((cur) =>
        cur.map((c) =>
          c.subscriber_id === t.subscriber_id ? { ...c, conversation_status: status, snoozed_until: at } : c,
        ),
      );
    show(next, until ?? null);
    const res = await api(`/api/inbox/threads/${t.subscriber_id}/status`, {
      method: 'POST',
      ...jsonBody({ status: next, snoozed_until: until ?? null }),
    }).catch(() => null);
    if (res?.ok) void loadChats([t.subscriber_id]);
    else show(t.conversation_status, t.snoozed_until);
  };
  const setChatUnread = async (subId: string, unread: boolean) => {
    const before = unreadSubs[subId] || 0;
    const show = (n: number) => setUnreadSubs((cur) => ({ ...cur, [subId]: n }));
    show(unread ? 1 : 0);
    const res = await api(`/api/inbox/threads/${subId}/unread`, {
      method: 'POST',
      ...jsonBody({ unread }),
    }).catch(() => null);
    show(res?.ok ? (await res.json()).unread_count : before);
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
      // Shown at once; the reload below brings the rest.
      setThreads((cur) =>
        cur.map((t) => (t.subscriber_id === activeSubId ? { ...t, conversation_status: next } : t)),
      );
      await loadThreads();
      await openThread(activeSubId);
    }
  };

  useEffect(() => {
    setChatSearchOpen(false);
    setChatSearchQuery('');
    setChatSearchIdx(0);
  }, [activeSubId]);

  useEffect(() => {
    setChatSearchIdx(0);
  }, [chatSearchQuery]);

  useEffect(() => {
    if (!chatSearchOpen) return;
    const id = window.requestAnimationFrame(() => chatSearchInputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [chatSearchOpen]);

  useEffect(() => {
    if (activeChatMatchId == null || !messagesBoxRef.current) return;
    const el = messagesBoxRef.current.querySelector<HTMLElement>(`[data-chat-msg-id="${activeChatMatchId}"]`);
    if (!el) return;
    const box = messagesBoxRef.current;
    const away = Math.abs(el.getBoundingClientRect().top - box.getBoundingClientRect().top);
    // Gliding past hundreds of messages takes long and can't be smooth: far ones are just there.
    el.scrollIntoView({ behavior: away > box.clientHeight * 4 ? 'instant' : 'smooth', block: 'center' });
  }, [activeChatMatchId]);

  const jumpChatMatch = (delta: number) => {
    if (chatMatchIds.length === 0) return;
    setChatSearchIdx((cur) => (cur + delta + chatMatchIds.length) % chatMatchIds.length);
  };

  const deleteConversation = async () => {
    if (!activeSubId) return;
    setConfirmBusy(true);
    const res = await api(`/api/inbox/threads/${activeSubId}`, { method: 'DELETE' });
    setConfirmBusy(false);
    setConfirmAction(null);
    if (!res.ok) setSuggestNote(await refusal(res, "Couldn't delete this conversation."));
    if (res.ok) {
      cardsWillMove();
      setActiveSubId(null);
      setLeadDetails(null);
      setMessages([]);
      setScheduled([]);
      setShowDetails(false);
      await loadThreads();
    }
  };

  const bulkDeleteConversations = async () => {
    if (selectedSubs.length === 0) {
      setConfirmAction(null);
      return;
    }
    setConfirmBusy(true);
    const targets = [...selectedSubs];
    let lastError: string | null = null;
    const deleted: string[] = [];
    for (const sid of targets) {
      const res = await api(`/api/inbox/threads/${sid}`, { method: 'DELETE' });
      if (res.ok) {
        deleted.push(sid);
      } else {
        lastError = await refusal(res, "Couldn't delete one or more conversations.");
        if (res.status === 403) break;
      }
    }
    setConfirmBusy(false);
    setConfirmAction(null);
    if (lastError) setSuggestNote(lastError);
    if (deleted.length > 0) {
      setSelectedSubs((cur) => cur.filter((id) => !deleted.includes(id)));
      if (activeSubId && deleted.includes(activeSubId)) {
        cardsWillMove();
        setActiveSubId(null);
        setLeadDetails(null);
        setMessages([]);
        setScheduled([]);
        setShowDetails(false);
      }
      if (deleted.length === targets.length) setSelectMode(false);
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
      `Channel: ${leadDetails.channel === 'web' ? 'Website' : leadDetails.channel === 'email' ? 'Email' : leadDetails.channel === 'whatsapp' ? 'WhatsApp' : leadDetails.channel === 'telegram' ? 'Telegram' : 'Instagram'}`,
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

  currentUserRef.current = effectiveCurrentUser;

  useEffect(() => {
    if (!activeSubId) return;
    const subId = activeSubId;
    const sendViewing = (viewing: boolean) => {
      void api(`/api/inbox/threads/${encodeURIComponent(subId)}/viewing`, {
        method: 'POST',
        ...jsonBody({ viewing }),
        keepalive: !viewing,
      });
    };
    sendViewing(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') sendViewing(true);
    }, 10_000);
    const onVis = () => {
      sendViewing(document.visibilityState === 'visible');
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
      sendViewing(false);
    };
  }, [activeSubId]);

  const activePeers = activeSubId ? Object.values(peerPresence[activeSubId] || {}) : [];
  const typingPeers = activePeers.filter((p) => p.typing);
  const viewingPeers = activePeers.filter((p) => !p.typing);
  const formatPeerNames = (names: string[]) => {
    if (names.length === 1) return names[0];
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    return `${names[0]}, ${names[1]} and ${names.length - 2} ${names.length - 2 === 1 ? 'other' : 'others'}`;
  };
  const collisionInfo =
    typingPeers.length > 0
      ? {
          typing: true,
          text: `${formatPeerNames(typingPeers.map((p) => p.name))} ${typingPeers.length === 1 ? 'is' : 'are'} typing a reply...`,
        }
      : viewingPeers.length > 0
        ? {
            typing: false,
            text: `${formatPeerNames(viewingPeers.map((p) => p.name))} ${viewingPeers.length === 1 ? 'is' : 'are'} viewing`,
          }
        : null;

  const needsReply = (t: ThreadItem) => t.status !== 'blocked' && statusOf(t) === 'open' && Boolean(t.needs_human);
  const inStatusFilter = (t: ThreadItem) => {
    if (filter === 'mine') {
      const owner = t.current_user || effectiveCurrentUser;
      return t.status !== 'blocked' && Boolean(owner) && t.assigned_to === owner;
    }
    if (filter === 'overdue') {
      return t.status !== 'blocked' && Boolean(waitOf(t, nowTick)?.overdue);
    }
    if (filter === 'priority') {
      return t.status !== 'blocked' && statusOf(t) !== 'closed' && Boolean(t.priority);
    }
    if (filter === 'needs_reply') return needsReply(t);
    if (filter === 'unassigned') {
      return t.status !== 'blocked' && statusOf(t) === 'open' && !t.assigned_to;
    }
    return filter === 'blocked' ? t.status === 'blocked' : t.status !== 'blocked' && statusOf(t) === filter;
  };
  const channelOf = (t: { channel?: string }): ChannelFilter =>
    t.channel === 'web' ? 'web' : t.channel === 'email' ? 'email' : t.channel === 'whatsapp' ? 'whatsapp' : t.channel === 'telegram' ? 'telegram' : 'instagram';
  const inChannel = (t: ThreadItem) => channelFilter === 'all' || channelOf(t) === channelFilter;

  // With thousands of chats, counting and sorting them takes a while, and this whole page is drawn
  // again for every letter typed. So it is only done when the chats, or what is picked, change.
  const minute = nowTick; // waiting times count on
  const allTags = useMemo(() => {
    const { compare } = new Intl.Collator();
    return Array.from(new Set(threads.flatMap((t) => t.tags ?? []))).sort(compare);
  }, [threads]);

  /** Each team is shown as a folder: a built-in view of its open chats (id = -team id). */
  const teamViews: InboxViewItem[] = [...teams]
    .sort((a, b) => Number(b.mine) - Number(a.mine))
    .map((t) => ({
      id: -t.id,
      name: t.name,
      shared: true,
      owner: '',
      mine: t.mine,
      can_edit: false,
      filters: { ...EMPTY_FILTERS, team: String(t.id) },
    }));
  // Everything of theirs that isn't closed: the same chats their card on the Team page counts.
  const personView: InboxViewItem | null = person && {
    id: PERSON_VIEW,
    name: person.you ? 'Your chats' : `${person.name}’s chats`,
    shared: false,
    owner: '',
    mine: false,
    can_edit: false,
    filters: { ...EMPTY_FILTERS, status: 'any', assignee: person.username },
  };
  const builtInViews = personView ? [personView, ...teamViews] : teamViews;
  const activeView = [...views, ...builtInViews].find((v) => v.id === activeViewId) ?? null;
  const inView = (t: ThreadItem, f: ViewFilters) =>
    !(f === personView?.filters && statusOf(t) === 'closed') &&
    matchesView(t, f, {
      me: effectiveCurrentUser,
      channelOf,
      statusOf,
      overdue: (x) => Boolean(waitOf(x, nowTick)?.overdue),
      fieldIds: chatFieldIds,
      myTeamIds,
    });
  const viewCounts = useMemo(
    () => new Map<string, number>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [threads, minute, effectiveCurrentUser, teams, customFields],
  );
  const viewCount = (f: ViewFilters) => {
    const key = `${f === personView?.filters} ${JSON.stringify(f)}`;
    let n = viewCounts.get(key);
    if (n === undefined) {
      n = threads.filter((t) => inView(t, f)).length;
      viewCounts.set(key, n);
    }
    return n;
  };

  /** The folder/channel/tag picked right now, as view conditions (for "Save as view"). */
  const currentAsFilters = (): ViewFilters => {
    const f: ViewFilters = { ...EMPTY_FILTERS };
    if (filter === 'mine') Object.assign(f, { status: 'any', assignee: '__me__' });
    else if (filter === 'needs_reply') Object.assign(f, { status: 'open', needs_human: true });
    else if (filter === 'unassigned') Object.assign(f, { status: 'open', assignee: '__none__' });
    else if (filter === 'overdue') Object.assign(f, { status: 'any', waiting: 'overdue' });
    else if (filter === 'snoozed' || filter === 'closed') f.status = filter;
    if (channelFilter !== 'all') f.channels = [channelFilter];
    if (tagFilter) f.tags = [tagFilter];
    return f;
  };

  const saveView = async (d: ViewDraft) => {
    setViewSaving(true);
    setViewError(null);
    const body = { name: d.name, shared: d.shared, filters: d.filters };
    const res = d.id
      ? await api(`/api/inbox/views/${d.id}`, { method: 'PATCH', ...jsonBody(body) })
      : await api('/api/inbox/views', { method: 'POST', ...jsonBody(body) });
    setViewSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setViewError(typeof data?.detail === 'string' ? data.detail : 'Couldn’t save the view. Try again.');
      return;
    }
    const saved: InboxViewItem = await res.json();
    setViewDraft(null);
    await loadViews();
    setActiveViewId(saved.id);
  };

  const deleteView = async (id: number) => {
    setViewSaving(true);
    const res = await api(`/api/inbox/views/${id}`, { method: 'DELETE' });
    setViewSaving(false);
    if (!res.ok && res.status !== 404) {
      setViewError('Couldn’t delete the view. Try again.');
      return;
    }
    setViewDraft(null);
    if (activeViewId === id) setActiveViewId(null);
    await loadViews();
  };

  const openViewEditor = (v: InboxViewItem | null) => {
    setViewError(null);
    setViewDraft(
      v
        ? { id: v.id, name: v.name, shared: v.shared, filters: v.filters, canDelete: v.can_edit }
        : { name: '', shared: false, filters: currentAsFilters() },
    );
  };

  const pickedView = activeView && `${activeView.id} ${JSON.stringify(activeView.filters)}`;
  const filteredThreads = useMemo(() => {
    const picked = threads.filter((t) => {
      if (activeView) {
        if (!inView(t, activeView.filters)) return false;
      } else {
        if (!inStatusFilter(t) || !inChannel(t)) return false;
        if (tagFilter && !(t.tags ?? []).includes(tagFilter)) return false;
      }
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        (t.username || '').toLowerCase().includes(q) ||
        (t.first_name || '').toLowerCase().includes(q) ||
        t.subscriber_id.toLowerCase().includes(q)
      );
    });
    // Order the list the way the person picked. Ties fall back to the newest message.
    const lastAt = (t: (typeof threads)[number]) => t.last_message_at ?? 0;
    const waitMins = (t: (typeof threads)[number]) => waitOf(t, nowTick)?.mins ?? -1;
    return picked.sort((a, b) => {
      // Starred (priority) chats always come first, like Intercom.
      const starred = Number(Boolean(b.priority)) - Number(Boolean(a.priority));
      if (starred !== 0) return starred;
      if (listSort === 'oldest') return lastAt(a) - lastAt(b);
      if (listSort === 'waiting') {
        const diff = waitMins(b) - waitMins(a);
        if (diff !== 0) return diff;
      }
      if (listSort === 'needs_reply') {
        const diff = Number(Boolean(b.needs_human)) - Number(Boolean(a.needs_human));
        if (diff !== 0) return diff;
      }
      return lastAt(b) - lastAt(a);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, pickedView, filter, channelFilter, tagFilter, search, listSort, minute, effectiveCurrentUser, teams, customFields]);
  // The same visitor can start several chats that share a name: number them "Chat 2", "Chat 3".
  const chatNumberOf = useMemo(() => {
    const numbers: Record<string, number> = {};
    const byName: Record<string, (typeof threads)[number][]> = {};
    for (const t of threads) {
      const key = `${t.channel || ''}|${t.username || t.first_name || ''}`;
      if (!t.username && !t.first_name) continue;
      (byName[key] ||= []).push(t);
    }
    for (const group of Object.values(byName)) {
      if (group.length < 2) continue;
      [...group]
        .sort((a, b) => (a.started_at_ms ?? 0) - (b.started_at_ms ?? 0))
        .forEach((t, i) => {
          if (i > 0) numbers[t.subscriber_id] = i + 1;
        });
    }
    return numbers;
  }, [threads]);
  // Only the first rows are drawn, and more as you scroll towards the end: with thousands of
  // chats every key press would otherwise redraw them all.
  const listView = JSON.stringify([filter, channelFilter, tagFilter, activeViewId, listSort, search]);
  const [drawn, setDrawn] = useState({ view: listView, count: ROWS });
  const drawnCount = drawn.view === listView ? drawn.count : ROWS;
  const hasMoreRows = searchResults === null && drawnCount < filteredThreads.length;
  useEffect(() => {
    const list = threadListRef.current;
    if (!list) return;
    const fit = () => {
      const left = list.scrollHeight - list.scrollTop - list.clientHeight;
      // As a transition: the scrolling goes on while the next rows are made.
      if (hasMoreRows && left < 1200) {
        startTransition(() => setDrawn({ view: listView, count: drawnCount + MORE_ROWS }));
      }
      else if (drawnCount > ROWS && list.scrollTop < 100) setDrawn({ view: listView, count: ROWS });
    };
    // Not right away when back at the top: that is only noticed while scrolling.
    if (hasMoreRows && list.scrollHeight - list.scrollTop - list.clientHeight < 1200) fit();
    list.addEventListener('scroll', fit, { passive: true });
    return () => list.removeEventListener('scroll', fit);
  }, [listView, drawnCount, hasMoreRows]);
  // A chat's row is only made again when something in it changes: otherwise every letter typed and
  // every batch of rows while scrolling would redraw all the others too. What a row does is looked
  // up when it is used, so a kept row never works with old values.
  const madeRows = useRef(new Map<string, { of: unknown[]; row: ReactNode }>());
  useListEntry(threadListRef, threadsLoaded);
  useListMotion(
    threadListRef,
    searchResults === null ? filteredThreads.map((t) => t.subscriber_id) : [],
    JSON.stringify([filter, channelFilter, tagFilter, activeViewId, listSort, search]),
  );

  // The reply tools only exist inside a chat, so the tour opens the newest one (not on phones,
  // where opening a chat hides the list).
  const tour = useTour('inbox', true);
  const firstSubId = filteredThreads[0]?.subscriber_id;
  useEffect(() => {
    if (tour.open && !activeSubId && firstSubId && window.innerWidth >= 768) void openThread(firstSubId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tour.open, activeSubId, firstSubId]);
  const startTour = () => tour.start();

  const toggleSelectSub = (subId: string) => {
    setSelectedSubs((cur) =>
      cur.includes(subId) ? cur.filter((id) => id !== subId) : [...cur, subId],
    );
  };

  const runBulk = async (
    action: 'close' | 'open' | 'assign' | 'unassign' | 'team',
    assignedTo?: string,
    teamId?: number | null,
  ) => {
    if (selectedSubs.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const res = await api('/api/inbox/threads/bulk', {
        method: 'POST',
        ...jsonBody({
          subscriber_ids: selectedSubs,
          action,
          ...(assignedTo ? { assigned_to: assignedTo } : {}),
          ...(action === 'team' ? { team_id: teamId ?? null } : {}),
        }),
      });
      if (res.ok) {
        if (action === 'team') void reloadTeams();
        setSelectedSubs([]);
        setSelectMode(false);
        await loadThreads();
        if (activeSubId && selectedSubs.includes(activeSubId)) {
          await openThread(activeSubId);
        }
      }
    } finally {
      setBulkBusy(false);
    }
  };

  const who = leadDetails ?? (initialContact?.subscriber_id === activeSubId ? initialContact : null);
  const displayName = who?.username ? `@${who.username}` : who?.first_name || activeSubId || 'Conversation';

  const counts = useMemo(() => {
    const status: Record<string, number> = {};
    const channel: Record<string, number> = { all: 0 };
    const tag = new Map<string, number>();
    const n = { mine: 0, priority: 0, overdue: 0, unassigned: 0, needsReply: 0, blocked: 0 };
    for (const t of threads) {
      const here = inChannel(t);
      // Channel counts follow the selected status (e.g. "Open" chats from the chatbot).
      if (inStatusFilter(t)) {
        channel.all += 1;
        channel[channelOf(t)] = (channel[channelOf(t)] ?? 0) + 1;
        if (here) for (const tg of new Set(t.tags ?? [])) tag.set(tg, (tag.get(tg) ?? 0) + 1);
      }
      if (!here) continue;
      if (t.status === 'blocked') {
        n.blocked += 1;
        continue;
      }
      const st = statusOf(t);
      status[st] = (status[st] ?? 0) + 1;
      const owner = t.current_user || effectiveCurrentUser;
      if (owner && t.assigned_to === owner) n.mine += 1;
      if (st !== 'closed' && t.priority) n.priority += 1;
      if (waitOf(t, minute)?.overdue) n.overdue += 1;
      if (st === 'open' && !t.assigned_to) n.unassigned += 1;
      if (needsReply(t)) n.needsReply += 1;
    }
    return { status, channel, tag, ...n };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, filter, channelFilter, minute, effectiveCurrentUser]);
  const countIn = (st: ConversationStatus) => counts.status[st] ?? 0;
  const channelCount = (c: ChannelFilter) => counts.channel[c] ?? 0;
  const tagPicked = activeView ? null : tagFilter;
  const tagRows = useMemo(
    () =>
      allTags.map((tg) => {
        const cnt = counts.tag.get(tg) ?? 0;
        return (
          <button
            key={tg}
            type="button"
            onClick={() => {
              setActiveViewId(null);
              setTagFilter((cur) => (cur === tg ? null : tg));
            }}
            className={`w-full flex items-center justify-between gap-2 px-2 py-[7px] rounded-md transition-colors ${
              tagPicked === tg ? 'bg-sky-500/[0.16] text-white' : 'text-zinc-300 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Hash className="w-4 h-4 shrink-0 text-sky-400" />
              <span className="truncate">{tg}</span>
            </span>
            {cnt > 0 && (
              <span className="text-[12px] tabular-nums text-zinc-500">{cnt}</span>
            )}
          </button>
        );
      }),
    [allTags, counts, tagPicked],
  );
  const channelOptions: { id: ChannelFilter; label: string; icon: ReactNode; soon?: boolean }[] = [
    { id: 'all', label: 'All channels', icon: <Inbox className="w-4 h-4 text-sky-400" /> },
    { id: 'web', label: 'Chatbot', icon: <BotGlyph className="w-4 h-4 shrink-0" /> },
    { id: 'instagram', label: 'Instagram', icon: <InstagramGlyph className="w-4 h-4" /> },
    { id: 'email', label: 'Email', icon: <Mail className="w-4 h-4 text-sky-400" /> },
    { id: 'whatsapp', label: 'WhatsApp', icon: <WhatsAppGlyph className="w-4 h-4" /> },
    // Telegram switched off for now:
    // { id: 'telegram', label: 'Telegram', icon: <TelegramGlyph className="w-4 h-4" /> },
  ];
  const FOLDER_ICONS: Record<string, ReactNode> = {
    open: <Inbox className="w-4 h-4" />,
    needs_reply: <MessageCircleReply className="w-4 h-4" />,
    mine: <User className="w-4 h-4" />,
    unassigned: <CircleDashed className="w-4 h-4" />,
    overdue: <Clock className="w-4 h-4" />,
    priority: <Star className="w-4 h-4" />,
    snoozed: <AlarmClock className="w-4 h-4" />,
    closed: <CheckCircle2 className="w-4 h-4" />,
    blocked: <Ban className="w-4 h-4" />,
  };
  const filterOptions: { id: InboxFilter; label: string; shortLabel: string; count: number }[] = [
    { id: 'open', label: 'Open', shortLabel: 'Open', count: countIn('open') },
    { id: 'needs_reply', label: 'Needs reply', shortLabel: 'Needs reply', count: counts.needsReply },
    { id: 'mine', label: 'Mine', shortLabel: 'Mine', count: counts.mine },
    { id: 'priority', label: 'Priority', shortLabel: 'Priority', count: counts.priority },
    { id: 'unassigned', label: 'Unassigned', shortLabel: 'Unassigned', count: counts.unassigned },
    { id: 'overdue', label: 'Overdue', shortLabel: 'Overdue', count: counts.overdue },
    { id: 'snoozed', label: 'Snoozed', shortLabel: 'Snoozed', count: countIn('snoozed') },
    { id: 'closed', label: 'Closed', shortLabel: 'Closed', count: countIn('closed') },
    {
      id: 'blocked',
      label: 'Blocked',
      shortLabel: 'Blocked',
      count: counts.blocked,
    },
  ];
  const activeStatus: ConversationStatus = leadDetails ? statusOf(leadDetails) : 'open';
  const slashQuery = replyText.startsWith('/') ? replyText.slice(1).trim().toLowerCase() : '';
  const slashOpen = replyText.startsWith('/') && !replyText.includes('\n');
  const allReplies: QuickReplyMacro[] = [...savedReplies, ...QUICK_REPLIES];
  const slashMatches = slashOpen
    ? allReplies.filter(
        (q) =>
          q.cmd.toLowerCase().includes(slashQuery) ||
          q.label.toLowerCase().includes(slashQuery) ||
          q.text.toLowerCase().includes(slashQuery)
      )
    : [];

  const mentionMatch = isInternalNote && !slashOpen ? /(?:^|\s)@([\w.\-]*)$/.exec(replyText) : null;
  const mentionQuery = mentionMatch ? mentionMatch[1].toLowerCase() : '';
  const mentionMatches = mentionMatch
    ? teamMembers
        .filter((tm) => tm.username !== effectiveCurrentUser)
        .filter(
          (tm) =>
            tm.username.toLowerCase().startsWith(mentionQuery) ||
            tm.display_name.toLowerCase().split(/\s+/).some((w) => w.startsWith(mentionQuery)),
        )
        .slice(0, 6)
    : [];
  const mentionOpen = mentionMatches.length > 0;

  const applyMention = (uname: string) => {
    setReplyText((cur) => cur.replace(/@[\w.\-]*$/, `@${uname} `));
    setSlashIndex(0);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const interpolateMacroText = (raw: string) => {
    const fullName = leadDetails?.first_name?.trim() || leadDetails?.username?.trim() || 'there';
    const firstName = fullName.split(/\s+/)[0] || 'there';
    const email = leadDetails?.email?.trim() || '';
    return raw
      .replace(/\{\{\s*first_name\s*\}\}/gi, firstName)
      .replace(/\{\{\s*name\s*\}\}/gi, fullName)
      .replace(/\{\{\s*email\s*\}\}/gi, email);
  };

  const executeMacroActions = async (subId: string, macro: QuickReplyMacro) => {
    const existingTags = new Set(leadDetails?.tags ?? []);
    const ops: Promise<unknown>[] = [];
    for (const tag of macro.add_tags ?? []) {
      if (!existingTags.has(tag)) {
        ops.push(
          api(`/api/inbox/threads/${subId}/tags`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tag }),
          }),
        );
      }
    }
    if (macro.assign_to !== undefined && macro.assign_to !== null) {
      const targetUser =
        macro.assign_to === '__me__' ? effectiveCurrentUser || null : macro.assign_to || null;
      ops.push(
        api(`/api/inbox/threads/${subId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assigned_to: targetUser }),
        }),
      );
    }
    if (macro.set_status) {
      const statusMap: Record<MacroStatus, { status: ConversationStatus; snoozed_until: number | null }> = {
        open: { status: 'open', snoozed_until: null },
        closed: { status: 'closed', snoozed_until: null },
        snoozed_1h: { status: 'snoozed', snoozed_until: Date.now() + 3600_000 },
        snoozed_24h: { status: 'snoozed', snoozed_until: Date.now() + 86400_000 },
      };
      const payload = statusMap[macro.set_status];
      ops.push(
        api(`/api/inbox/threads/${subId}/status`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      );
    }
    if (ops.length > 0) await Promise.all(ops);
    await loadThreads();
    if (activeSubRef.current === subId) await openThread(subId);
  };

  const hasMacroActions = (q: QuickReplyMacro) =>
    Boolean((q.add_tags && q.add_tags.length > 0) || (q.assign_to !== undefined && q.assign_to !== null) || q.set_status);

  const formatMacroBadges = (q: QuickReplyMacro): string[] => {
    const out: string[] = [];
    if (q.add_tags?.length) out.push(...q.add_tags.map((t) => `+${t}`));
    if (q.assign_to !== undefined && q.assign_to !== null) {
      out.push(q.assign_to === '' ? 'Unassign' : q.assign_to === '__me__' ? 'Assign me' : `@${q.assign_to}`);
    }
    if (q.set_status) {
      out.push(
        q.set_status === 'closed'
          ? 'Close'
          : q.set_status === 'open'
            ? 'Reopen'
            : q.set_status === 'snoozed_1h'
              ? 'Snooze 1h'
              : 'Snooze 24h',
      );
    }
    return out;
  };

  const applyQuickReply = async (q: QuickReplyMacro) => {
    const text = interpolateMacroText(q.text);
    setSlashIndex(0);
    if (q.auto_send && activeSubId && !isInternalNote && text.trim()) {
      setReplyText('');
      setRewriteUndo(null);
      setPendingMacro(null);
      queueReply(text.trim(), q);
      return;
    }
    setReplyText(text);
    setPendingMacro(hasMacroActions(q) ? q : null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const rowDo = { openThread, toggleSelectSub, setChatStatus, setChatUnread };
  const rowDoRef = useRef(rowDo);
  rowDoRef.current = rowDo;

  return (
    <div className="flex-1 flex min-w-0 min-h-0 h-full overflow-hidden select-none">
      <ReplySheet
        reply={outbox.find((o) => o.cid === openReply && o.status !== 'sent') ?? null}
        onClose={() => setOpenReply(null)}
        onRetry={(o) => void deliver(o)}
        onEdit={editReply}
        onDelete={(o) => discardReply(o.cid)}
      />
      {viewDraft && (
        <ViewEditor
          draft={viewDraft}
          tags={allTags}
          people={teamMembers}
          customFields={chatFields}
          teams={teams}
          count={viewCount}
          saving={viewSaving}
          error={viewError}
          onSave={(d) => void saveView(d)}
          onDelete={viewDraft.id && viewDraft.canDelete ? () => void deleteView(viewDraft.id!) : null}
          onClose={() => setViewDraft(null)}
        />
      )}
      <PageTour steps={INBOX_TOUR} open={tour.open} onClose={tour.close} />
      {/* Pane 1: Inbox Filter Sub-Sidebar (Desktop lg+) */}
      <div data-tour="inbox-filters" data-vt="folders" className={`hidden ${compactFolders ? '2xl:flex' : 'lg:flex'} w-52 shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex-col p-1.5 mr-1.5 min-h-0 overflow-y-auto overscroll-contain no-scrollbar relative`} ref={filtersColRef}>
        {/* Thin overlay scrollbar: never takes width, so folding groups doesn't squeeze the column. */}
        <OverlayScrollbar scrollRef={filtersColRef} />
        {/* Title the same size as the chat list's header, with the open count beside it */}
        <div className="flex items-center gap-2 pl-2 pr-0.5 pt-1.5 mb-2 min-h-[32px]">
          <span className="flex-1 min-w-0 text-[15px] font-semibold tracking-tight text-white truncate">Inbox</span>
          <span className="shrink-0 text-[12px] text-zinc-500 tabular-nums">
            {(() => {
              const open = filterOptions.find((f) => f.id === 'open')?.count ?? 0;
              return open > 0 ? `${open} open` : 'All caught up';
            })()}
          </span>
          <span className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Keyboard shortcuts"
              className="group relative w-7 h-7 rounded-full flex items-center justify-center text-zinc-500 hover:text-white hover:bg-white/[0.08]"
            >
              <Keyboard className="w-4 h-4" />
              <ToolTip side="bottom" align="right">Keyboard shortcuts (?)</ToolTip>
            </button>
            <TourButton compact={tour.seen} onClick={startTour} />
          </span>
        </div>
        <div className="space-y-px text-[13px]">
          {filterOptions
            .filter((f) => f.id !== 'blocked' || f.count > 0 || (!activeView && filter === 'blocked'))
            .map((f) => (
            <button
              key={f.id}
              onClick={() => {
                setActiveViewId(null);
                setFilter(f.id);
              }}
              className={`w-full flex items-center justify-between gap-2 px-2 py-[7px] rounded-md transition-colors ${
                !activeView && filter === f.id ? 'bg-sky-500/[0.16] text-white' : 'text-zinc-300 hover:bg-white/[0.05] hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <span className={(f.id === 'overdue' || f.id === 'priority' || f.id === 'needs_reply') && f.count > 0 ? 'text-amber-400' : 'text-sky-400'}>
                  {FOLDER_ICONS[f.id]}
                </span>
                <span className="truncate">{f.label}</span>
              </span>
              {f.count > 0 && (
                <span
                  className={`text-[12px] tabular-nums ${
                    f.id === 'overdue' ? 'text-amber-400 font-semibold' : 'text-zinc-500'
                  }`}
                >
                  {f.count}
                </span>
              )}
            </button>
          ))}
          {personView && (
            <button
              type="button"
              onClick={() => setActiveViewId(null)}
              title={`Stop showing only ${personView.name}`}
              className="group w-full flex items-center gap-2.5 px-2 py-[7px] rounded-md bg-sky-500/[0.16] text-white"
            >
              <User className="w-4 h-4 shrink-0 text-sky-400" />
              <span className="flex-1 min-w-0 truncate text-left">{personView.name}</span>
              <X className="w-3.5 h-3.5 shrink-0 text-zinc-400 group-hover:text-white" />
            </button>
          )}
        </div>
        <div className="flex items-center justify-between px-1 mt-5 mb-2">
          <FoldTitle
            label="Views"
            open={!folded.views}
            onToggle={() => toggleFold('views')}
            summary={folded.views ? views.find((v) => v.id === activeViewId)?.name : undefined}
            info="Views are saved shortcuts for the Inbox. Pick the chats you want to see (status, channel, who they're assigned to, waiting for a reply, tags), give them a name, and they're one click away. Keep a view to yourself or share it with your team. Click + to make one; hover over a view and click the pencil to change or delete it."
          />
          <span className="flex items-center gap-0.5 -mr-1">
            <button
              type="button"
              onClick={() => openViewEditor(null)}
              title="Save the current filters as a view"
              aria-label="New view"
              className="p-1 rounded-md text-zinc-500 hover:text-white hover:bg-[#1c1c1f]"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </span>
        </div>
        <Fold open={!folded.views} follow={false}>
        <div className="space-y-px text-[13px]">
          {views.length === 0 && (
            <button
              type="button"
              onClick={() => openViewEditor(null)}
              className="w-full text-left px-2 py-1.5 rounded-md text-[12px] text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-300 leading-snug"
            >
              Save filters you use often, like “Refunds waiting”.
            </button>
          )}
          {views.map((v) => (
            <div
              key={v.id}
              className={`group relative flex items-center rounded-md transition-colors ${
                activeViewId === v.id ? 'bg-sky-500/[0.16]' : 'hover:bg-white/[0.05]'
              }`}
            >
              <button
                type="button"
                onClick={() => setActiveViewId((cur) => (cur === v.id ? null : v.id))}
                title={describeFilters(v.filters, teamMembers, chatFields, teams)}
                className={`flex-1 min-w-0 flex items-center justify-between gap-2 px-2 py-[7px] ${
                  activeViewId === v.id ? 'text-white' : 'text-zinc-300 group-hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  {v.shared ? (
                    <Users className="w-4 h-4 shrink-0 text-sky-400" aria-label="Shared with the team" />
                  ) : (
                    <Bookmark className="w-4 h-4 shrink-0 text-sky-400" />
                  )}
                  <span className="truncate">{v.name}</span>
                </span>
                {viewCount(v.filters) > 0 && (
                  <span className={`text-[12px] tabular-nums text-zinc-500 ${v.can_edit ? 'group-hover:opacity-0' : ''}`}>
                    {viewCount(v.filters)}
                  </span>
                )}
              </button>
              {v.can_edit && (
                <button
                  type="button"
                  onClick={() => openViewEditor(v)}
                  aria-label={`Edit view ${v.name}`}
                  className="absolute right-1.5 p-1 rounded-md text-zinc-500 hover:text-white opacity-0 group-hover:opacity-100 focus:opacity-100"
                >
                  <Pencil className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
        </div>
        </Fold>
        {teamViews.length > 0 && (
          <>
            <div className="flex items-center justify-between px-1 mt-5 mb-2">
              <FoldTitle
                label="Teams"
                open={!folded.teams}
                onToggle={() => toggleFold('teams')}
                summary={folded.teams ? teamViews.find((v) => v.id === activeViewId)?.name : undefined}
                info="Open chats given to each team. Give a chat to a team from its details panel (Information → Team); everyone in that team is notified. Admins set up teams in Settings → General & Setup."
              />
            </div>
            <Fold open={!folded.teams} follow={false}>
            <div className="space-y-px text-[13px]">
              {teamViews.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setActiveViewId((cur) => (cur === v.id ? null : v.id))}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-[7px] rounded-md transition-colors ${
                    activeViewId === v.id ? 'bg-sky-500/[0.16] text-white' : 'text-zinc-300 hover:bg-white/[0.05] hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {(() => {
                      const team = teams.find((t) => t.id === -v.id);
                      return team ? <TeamIcon team={team} className="-mx-0.5" /> : <UsersRound className="w-4 h-4 shrink-0 text-sky-400" />;
                    })()}
                    <span className="truncate">{v.name}</span>
                    {v.mine && <span className="shrink-0 text-[9px] uppercase tracking-wide text-sky-300/80">You</span>}
                  </span>
                  {viewCount(v.filters) > 0 && (
                    <span className="text-[12px] tabular-nums text-zinc-500">{viewCount(v.filters)}</span>
                  )}
                </button>
              ))}
            </div>
            </Fold>
          </>
        )}
        <div className="flex items-center px-1 mt-5 mb-2">
          <FoldTitle
            label="Channels"
            open={!folded.channels}
            onToggle={() => toggleFold('channels')}
            summary={
              folded.channels && channelFilter !== 'all'
                ? channelOptions.find((c) => c.id === channelFilter)?.label
                : undefined
            }
          />
        </div>
        <Fold open={!folded.channels} follow={false}>
        <div className="space-y-px text-[13px]">
          {channelOptions.map((c) => (
            <button
              key={c.id}
              onClick={() => {
                if (c.soon) return;
                setActiveViewId(null);
                setChannelFilter(c.id);
              }}
              disabled={c.soon}
              title={c.soon ? 'WhatsApp is coming soon' : undefined}
              className={`w-full flex items-center justify-between gap-2 px-2 py-[7px] rounded-md transition-colors ${
                !activeView && channelFilter === c.id && c.id !== 'all'
                  ? 'bg-sky-500/[0.16] text-white'
                  : c.soon
                    ? 'text-zinc-600 cursor-default'
                    : !activeView && channelFilter === c.id
                      ? 'text-white'
                      : 'text-zinc-300 hover:bg-white/[0.05] hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                {c.icon}
                <span className={`truncate ${c.soon ? 'opacity-50' : ''}`}>{c.label}</span>
              </span>
              {c.soon ? (
                <span className="text-[11px] text-zinc-600">Soon</span>
              ) : (
                channelCount(c.id) > 0 && (
                  <span className="text-[12px] tabular-nums text-zinc-500">{channelCount(c.id)}</span>
                )
              )}
            </button>
          ))}
        </div>
        </Fold>
        {allTags.length > 0 && (
          <div className="mt-5 space-y-px text-[13px]">
            <div className="flex items-center justify-between px-1 mb-2">
              <FoldTitle
                label="Tags"
                open={!folded.tags}
                onToggle={() => toggleFold('tags')}
                summary={folded.tags && tagFilter ? `#${tagFilter}` : undefined}
              />
              {tagFilter && (
                <button
                  type="button"
                  onClick={() => setTagFilter(null)}
                  className="text-[10px] text-sky-400 hover:underline"
                >
                  Clear
                </button>
              )}
            </div>
            <Fold open={!folded.tags} follow={false}>
            <div className="space-y-px">
            {tagRows}
            </div>
            </Fold>
          </div>
        )}
      </div>

      {/* Pane 2: Resizable Thread List */}
      <div
        style={{ '--list-w': `${listWidth}px` } as CSSProperties}
        className={`${
          activeSubId ? 'hidden md:flex' : 'flex'
        } w-full md:w-[var(--list-w)] shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex-col overflow-hidden`}
        data-tour="chat-list"
        data-vt="list"
      >
        <div className="px-3 pt-3 pb-2.5 border-b border-white/[0.06] space-y-2.5" data-tour="list-tools">
          <div className="flex items-center justify-between gap-2">
            {/* Phones: the title is a menu with every list, team and view. */}
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={listsOpen}
              onClick={() => setListsOpen(true)}
              className="md:hidden apple-press min-w-0 min-h-[40px] flex items-center gap-1.5 text-[19px] font-semibold tracking-tight text-white"
            >
              <span className="truncate">
                {searchResults !== null
                  ? 'Search'
                  : activeView
                    ? activeView.name
                    : filterOptions.find((f) => f.id === filter)?.label || 'Open'}
              </span>
              {searchResults === null && (
                <span className="shrink-0 text-[15px] font-medium tabular-nums text-zinc-500">{filteredThreads.length}</span>
              )}
              <ChevronDown className="w-4 h-4 shrink-0 text-zinc-400" />
            </button>
            <span className="max-md:hidden min-w-0 truncate text-[15px] font-semibold tracking-tight text-white">
              {searchResults !== null ? (
                'Search'
              ) : (
                <>
                  {filteredThreads.length}{' '}
                  {activeViewId === PERSON_VIEW ? (filteredThreads.length === 1 ? 'chat' : 'chats') : activeView ? activeView.name : filterOptions.find((f) => f.id === filter)?.label || 'Open'}
                  {!activeView && tagFilter ? ` · #${tagFilter}` : ''}
                </>
              )}
            </span>
            <span className="inbox-tools flex items-center gap-2 shrink-0">
              <TourButton compact className={compactFolders ? '2xl:hidden' : 'lg:hidden'} onClick={startTour} />
              <DarkSelect
                ariaLabel="Sort chats"
                align="right"
                icon={<ArrowDownUp className="w-3 h-3 text-zinc-400" />}
                className="[&>button]:py-1 [&>button]:px-2 [&>button]:text-[11px] max-md:[&>button>span>span]:hidden max-md:[&>button>svg]:hidden"
                value={listSort}
                onChange={(v) => changeListSort(v as ListSort)}
                options={LIST_SORTS}
              />
              <button
                type="button"
                onClick={() => {
                  setSelectMode((v) => !v);
                  setSelectedSubs([]);
                }}
                aria-label={selectMode ? 'Done selecting' : 'Select conversations'}
                className={
                  selectMode
                    ? 'text-[11.5px] font-medium text-[#0a84ff] hover:opacity-80 px-1 transition-opacity'
                    : 'group relative w-7 h-7 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors'
                }
              >
                {selectMode ? (
                  <span className="pick-done">Done</span>
                ) : (
                  <>
                    <CheckSquare className="w-3.5 h-3.5" />
                    <ToolTip side="bottom" align="right">Select chats</ToolTip>
                  </>
                )}
              </button>
            </span>
          </div>
          {selectAnim.mounted && (
            <div className={`pick-panel !mb-0 ${selectAnim.closing ? 'pick-panel-out' : ''}`}>
              <div className="pick-panel-in">
                <div className="rounded-[14px] bg-[#1c1c1f] border border-[#262629] p-2 space-y-2 text-[11px]">
                  <div className="flex items-center justify-between px-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedSubs(
                          selectedSubs.length === filteredThreads.length
                            ? []
                            : filteredThreads.map((t) => t.subscriber_id),
                        )
                      }
                      className="font-medium text-[#0a84ff] hover:opacity-80 transition-opacity"
                    >
                      {selectedSubs.length === filteredThreads.length && filteredThreads.length > 0
                        ? 'Clear all'
                        : 'Select all'}
                    </button>
                    <span className="text-zinc-400 tabular-nums">{selectedSubs.length} selected</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DarkSelect
                      ariaLabel="Bulk assign"
                      placeholder="Assign…"
                      align="left"
                      disabled={selectedSubs.length === 0 || bulkBusy}
                      value=""
                      className="flex-1 min-w-0 [&>button]:w-full [&>button]:justify-between [&>button]:py-1 [&>button]:px-2.5 [&>button]:text-[11px] [&>button]:rounded-[8px]"
                      onChange={(val) => {
                        if (val === '__unassign__') void runBulk('unassign');
                        else void runBulk('assign', val);
                      }}
                      options={[
                        { value: '__unassign__', label: 'Unassign' },
                        ...(effectiveCurrentUser
                          ? [{ value: effectiveCurrentUser, label: effectiveCurrentUser }]
                          : []),
                        ...teamMembers
                          .filter((m) => m.username !== effectiveCurrentUser)
                          .map((m) => ({ value: m.username, label: m.display_name })),
                      ]}
                    />
                    {teams.length > 0 && (
                      <DarkSelect
                        ariaLabel="Bulk send to team"
                        placeholder="Team…"
                        align="right"
                        disabled={selectedSubs.length === 0 || bulkBusy}
                        value=""
                        className="flex-1 min-w-0 [&>button]:w-full [&>button]:justify-between [&>button]:py-1 [&>button]:px-2.5 [&>button]:text-[11px] [&>button]:rounded-[8px]"
                        onChange={(val) =>
                          void runBulk('team', undefined, val === '__none__' ? null : Number(val))
                        }
                        options={[
                          { value: '__none__', label: 'No team' },
                          ...teams.map((t) => ({ value: String(t.id), label: t.name, icon: <TeamIcon team={t} size="xs" /> })),
                        ]}
                      />
                    )}
                    <button
                      type="button"
                      disabled={selectedSubs.length === 0 || bulkBusy}
                      onClick={() => setConfirmAction('bulk_delete')}
                      aria-label="Delete selected conversations"
                      className="group relative w-7 h-7 rounded-[8px] flex items-center justify-center shrink-0 bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 disabled:opacity-40 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <ToolTip side="bottom" align="right">Delete selected (admins)</ToolTip>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
          <MobileBottomSheet open={listsOpen && window.innerWidth < 768} onClose={() => setListsOpen(false)}>
            <div className="px-2 pt-1 pb-2 space-y-3">
              <SheetGroup title="Chats">
                {filterOptions
                  .filter((f) => f.id !== 'blocked' || f.count > 0 || (!activeView && filter === 'blocked'))
                  .map((f) => (
                    <SheetRow
                      key={f.id}
                      icon={<span className="block text-sky-400 [&>svg]:w-[18px] [&>svg]:h-[18px]">{FOLDER_ICONS[f.id]}</span>}
                      label={f.label}
                      detail={String(f.count)}
                      active={!activeView && filter === f.id}
                      onClick={() => {
                        setActiveViewId(null);
                        setFilter(f.id);
                        setListsOpen(false);
                      }}
                    />
                  ))}
                {personView && (
                  <SheetRow
                    icon={<User className="w-[18px] h-[18px] text-sky-400" />}
                    label={personView.name}
                    detail={String(viewCount(personView.filters))}
                    active
                    onClick={() => setListsOpen(false)}
                  />
                )}
              </SheetGroup>
              {teamViews.length > 0 && (
                <SheetGroup title="Teams">
                  {teamViews.map((v) => {
                    const team = teams.find((t) => t.id === -v.id);
                    return (
                      <SheetRow
                        key={v.id}
                        icon={team ? <TeamIcon team={team} /> : <UsersRound className="w-[18px] h-[18px] text-sky-400" />}
                        label={v.name}
                        detail={String(viewCount(v.filters))}
                        active={activeViewId === v.id}
                        onClick={() => {
                          setActiveViewId(v.id);
                          setListsOpen(false);
                        }}
                      />
                    );
                  })}
                </SheetGroup>
              )}
              <SheetGroup title="Views">
                {views.map((v) => (
                  <SheetRow
                    key={v.id}
                    icon={<Star className="w-[18px] h-[18px] text-sky-400" />}
                    label={v.name}
                    detail={String(viewCount(v.filters))}
                    active={activeViewId === v.id}
                    onClick={() => {
                      setActiveViewId(v.id);
                      setListsOpen(false);
                    }}
                  />
                ))}
                {activeView?.can_edit && (
                  <SheetRow
                    icon={<Pencil className="w-[18px] h-[18px] text-zinc-400" />}
                    label={`Edit “${activeView.name}”`}
                    onClick={() => {
                      setListsOpen(false);
                      openViewEditor(activeView);
                    }}
                  />
                )}
                <SheetRow
                  icon={<Plus className="w-[18px] h-[18px] text-zinc-400" />}
                  label="New view"
                  onClick={() => {
                    setListsOpen(false);
                    openViewEditor(null);
                  }}
                />
              </SheetGroup>
            </div>
          </MobileBottomSheet>
          {/* Phones: channels as logos only. */}
          <div className="md:hidden flex items-center gap-1.5" role="group" aria-label="Channels">
            {channelOptions
              .filter((c) => !c.soon)
              .map((c) => {
                const on = !activeView && channelFilter === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-label={c.label}
                    aria-pressed={on}
                    onClick={() => {
                      setActiveViewId(null);
                      setChannelFilter(c.id);
                    }}
                    className={`apple-press flex-1 h-[38px] rounded-[10px] flex items-center justify-center transition-colors [&>svg]:w-5 [&>svg]:h-5 ${
                      on ? 'bg-sky-500/[0.16] ring-1 ring-inset ring-sky-400/40' : 'bg-white/[0.05]'
                    }`}
                  >
                    {c.icon}
                  </button>
                );
              })}
          </div>
          {/* Views (Tablet < lg) */}
          {views.length + builtInViews.length > 0 && (
          <div className={`max-md:hidden flex ${compactFolders ? '2xl:hidden' : 'lg:hidden'} items-center gap-1.5 overflow-x-auto no-scrollbar`}>
            {(personView ? [personView, ...views, ...teamViews] : [...views, ...teamViews]).map((v) => (
              <button
                key={v.id}
                onClick={() => setActiveViewId((cur) => (cur === v.id ? null : v.id))}
                onDoubleClick={() => v.can_edit && openViewEditor(v)}
                className={`shrink-0 min-h-[32px] px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 transition-colors ${
                  activeViewId === v.id
                    ? 'bg-sky-500/15 text-sky-200 font-medium'
                    : 'bg-[#1c1c1f] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {v.id === PERSON_VIEW ? <User className="w-3 h-3" /> : v.id < 0 ? <UsersRound className="w-3 h-3" /> : v.shared && <Users className="w-3 h-3" />}
                <span className="max-w-[9rem] truncate">{v.name}</span>
                <span className="text-[10px] text-zinc-400">{viewCount(v.filters)}</span>
              </button>
            ))}
            {activeView?.can_edit && (
              <button
                type="button"
                onClick={() => openViewEditor(activeView)}
                aria-label={`Edit view ${activeView.name}`}
                className="shrink-0 min-h-[32px] px-2 rounded-lg bg-[#1c1c1f] text-zinc-400 hover:text-zinc-200"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => openViewEditor(null)}
              className="shrink-0 min-h-[32px] px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 bg-[#1c1c1f] text-zinc-400 hover:text-zinc-200"
            >
              <Plus className="w-3.5 h-3.5" /> View
            </button>
          </div>
          )}
          {/* Compact Filter Pills (Tablet < lg) */}
          <div className={`max-md:hidden flex ${compactFolders ? '2xl:hidden' : 'lg:hidden'} items-center gap-1.5 overflow-x-auto no-scrollbar`}>
            {filterOptions.map((f) => (
              <button
                key={f.id}
                onClick={() => {
                setActiveViewId(null);
                setFilter(f.id);
              }}
                className={`shrink-0 min-h-[32px] px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 transition-colors ${
                  !activeView && filter === f.id
                    ? 'bg-[#262629] text-white font-medium'
                    : 'bg-[#1c1c1f] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <span>{f.shortLabel}</span>
                <span className="text-[10px] text-zinc-400">{f.count}</span>
              </button>
            ))}
            {views.length === 0 && (
              <button
                type="button"
                onClick={() => openViewEditor(null)}
                className="shrink-0 min-h-[32px] px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 bg-[#1c1c1f] text-zinc-400 hover:text-zinc-200"
              >
                <Plus className="w-3.5 h-3.5" /> View
              </button>
            )}
          </div>
          <div className={`max-md:hidden flex ${compactFolders ? '2xl:hidden' : 'lg:hidden'} items-center gap-1.5 overflow-x-auto no-scrollbar`}>
            {channelOptions
              .filter((c) => !c.soon)
              .map((c) => (
                <button
                  key={c.id}
                  onClick={() => {
                    setActiveViewId(null);
                    setChannelFilter(c.id);
                  }}
                  className={`shrink-0 min-h-[32px] px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 transition-colors ${
                    !activeView && channelFilter === c.id
                      ? 'bg-[#262629] text-white font-medium'
                      : 'bg-[#1c1c1f] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {c.icon}
                  <span>{c.id === 'all' ? 'All' : c.label}</span>
                </button>
              ))}
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search messages, notes, names and emails"
              className="peer w-full h-[34px] md:h-[30px] bg-white/[0.06] border border-transparent rounded-[10px] md:rounded-lg pl-8 pr-2.5 md:pr-16 py-0 text-base md:text-[13px] text-white placeholder-zinc-500 focus:outline-none focus:bg-white/[0.08] focus:ring-2 focus:ring-[#0a84ff]/40"
            />
            {!search && (
              <>
                <SearchHints words={SEARCH_HINTS} className="left-[33px] text-[14px] md:text-[13px]" />
                <button
                  type="button"
                  onClick={openQuickSearch}
                  aria-label="Quick search: pages and customers"
                  className="quick-key max-md:hidden group"
                >
                  {QUICK_KEYS}
                  <ToolTip side="bottom" align="right">Go to any page or customer</ToolTip>
                </button>
              </>
            )}
          </div>
        </div>
        <div className={`flex-1 overflow-y-auto no-scrollbar relative py-1 ${searchResults !== null ? 'divide-y divide-[#262629]' : ''}`} ref={threadListRef} style={{ overflowAnchor: 'none' }}>
          {searchResults !== null && (
            <>
              <div className="px-3 py-2 text-[10px] uppercase tracking-wider text-zinc-500">
                {searching
                  ? 'Searching…'
                  : `${searchResults.length}${searchResults.length === 30 ? '+' : ''} result${searchResults.length === 1 ? '' : 's'} in all chats`}
              </div>
              {searchResults.map((r) => {
                const label = r.username ? `@${r.username}` : r.first_name || r.subscriber_id;
                return (
                  <div
                    key={r.subscriber_id}
                    onClick={() => openThread(r.subscriber_id)}
                    className={`mx-1 px-2 py-2.5 rounded-lg cursor-pointer flex gap-2 items-start transition-colors ${
                      activeSubId === r.subscriber_id ? 'bg-sky-500/[0.16]' : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="relative w-8 h-8 shrink-0">
                      <div className={`w-8 h-8 rounded-full border flex items-center justify-center text-[11px] font-semibold ${avatarTint(r.subscriber_id)}`}>
                        {initialsOf(r.username || r.first_name)}
                      </div>
                      <ChannelDot channel={r.channel === 'instagram' ? 'instagram' : r.channel === 'email' ? 'email' : r.channel === 'whatsapp' ? 'whatsapp' : r.channel === 'telegram' ? 'telegram' : 'web'} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-white truncate">{label}</span>
                        {r.at_ms ? (
                          <span className="text-[10px] text-zinc-500 shrink-0">{formatDayLabel(r.at_ms)}</span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className={`text-[9.5px] font-medium ${r.match === 'note' ? 'text-amber-300' : 'text-zinc-500'}`}>
                          {MATCH_LABEL[r.match]}
                        </span>
                        {r.conversation_status === 'closed' && (
                          <span className="text-[9.5px] text-zinc-600">· Closed</span>
                        )}
                      </div>
                      <div className="text-xs text-zinc-400 mt-0.5 line-clamp-2 break-words">
                        <Highlight text={plainPreview(r.snippet).replace(/\*\*/g, '')} query={search} />
                      </div>
                    </div>
                  </div>
                );
              })}
              {!searching && searchResults.length === 0 && (
                <div className="flex flex-col items-center justify-center p-6 text-center text-zinc-500">
                  <Search className="w-6 h-6 mb-2 text-zinc-600" />
                  <div className="text-xs font-medium text-zinc-400">Nothing matches “{search.trim()}”</div>
                  <div className="text-[11px] text-zinc-600 mt-0.5">Searched every message, note and contact</div>
                </div>
              )}
            </>
          )}
          {searchResults === null && inBlocks(filteredThreads.slice(0, drawnCount).map((t, rowNr) => {
            const label = t.username ? `@${t.username}` : t.first_name || t.subscriber_id;
            const initials = initialsOf(t.username || t.first_name);
            const unreadCount = unreadSubs[t.subscriber_id] || 0;
            const isUnread = unreadCount > 0;
            const unsent = unsentIn.get(t.subscriber_id);
            const wait = waitOf(t, nowTick);
            const tint = avatarTint(t.subscriber_id);
            const chatNo = chatNumberOf[t.subscriber_id];
            const ch = channelOf(t);
            const tags = t.tags ?? [];
            const teamReplied = t.last_message_role != null && t.last_message_role !== 'lead';
            const peers = Object.values(peerPresence[t.subscriber_id] || {});
            const anyTyping = peers.some((p) => p.typing);
            const windowLow = t.channel !== 'web' && t.channel !== 'whatsapp' && t.channel !== 'telegram' && t.window_remaining_ms < 4 * 3_600_000;
            const hasChips = Boolean(t.needs_human || wait || windowLow || tags.length || peers.length);
            const status = statusOf(t);
            const hint = rowNr === 0 && !tour.open && !activeSubId && !selectMode;
            const isPicked = activeSubId === t.subscriber_id;
            const of = [
              t, unreadCount, unsent, chatNo, wait?.mins, wait?.overdue, isPicked, hint, phone, selectMode,
              selectedSubs.includes(t.subscriber_id), peerPresence[t.subscriber_id], typingSubs[t.subscriber_id],
              channelFilter, filter, pickedView, effectiveCurrentUser,
              t.last_message_at ? formatListTime(t.last_message_at, nowTick) : '',
            ];
            const made = madeRows.current.get(t.subscriber_id);
            if (made && made.of.every((v, i) => v === of[i])) return made.row;
            const leavesAs = (next: ConversationStatus) => {
              const then = { ...t, conversation_status: next };
              return activeView ? !inView(then, activeView.filters) : !inStatusFilter(then);
            };
            const icon = 'w-[19px] h-[19px]';
            const close = {
              label: 'Close',
              icon: <CheckCircle2 className={icon} />,
              color: '#1f9d55',
              leaves: leavesAs('closed'),
              onPress: () => void rowDoRef.current.setChatStatus(t, 'closed'),
            };
            const reopen = {
              label: 'Reopen',
              icon: <RotateCcw className={icon} />,
              color: '#0a84ff',
              leaves: leavesAs('open'),
              onPress: () => void rowDoRef.current.setChatStatus(t, 'open'),
            };
            const snooze = {
              label: 'Snooze',
              icon: <AlarmClock className={icon} />,
              color: '#5e5ce6',
              onPress: () => setSnoozeSub(t.subscriber_id),
            };
            const row = (
              <SwipeChatRow
                key={t.subscriber_id}
                id={t.subscriber_id}
                swipe={phone}
                locked={selectMode}
                hint={hint}
                lead={{
                  label: isUnread ? 'Read' : 'Unread',
                  icon: isUnread ? <MailOpen className={icon} /> : <Mail className={icon} />,
                  color: '#0a84ff',
                  onPress: () => void rowDoRef.current.setChatUnread(t.subscriber_id, !isUnread),
                }}
                actions={status === 'closed' ? [reopen] : status === 'snoozed' ? [reopen, close] : [snooze, close]}
                onPress={() => {
                  if (!selectMode && !isPicked) preloadChat(t.subscriber_id, false);
                }}
                onClick={() =>
                  selectMode ? rowDoRef.current.toggleSelectSub(t.subscriber_id) : rowDoRef.current.openThread(t.subscriber_id)
                }
                className={`group/row relative mx-1 px-2 py-2.5 rounded-lg cursor-pointer flex gap-2.5 items-center transition-colors ${
                  activeSubId === t.subscriber_id ? 'bg-sky-500/[0.16]' : 'hover:bg-white/[0.04]'
                }`}
              >
                {/* Like Mail: a hairline from where the text starts, hidden around the picked row. */}
                {activeSubId !== t.subscriber_id && (
                  <span aria-hidden className="pick-line absolute -bottom-px right-2 h-px bg-white/[0.06] group-hover/row:opacity-0" data-on={selectMode || undefined} />
                )}
                <span className="pick" data-on={selectMode || undefined}>
                  <button
                    type="button"
                    aria-pressed={selectedSubs.includes(t.subscriber_id)}
                    aria-label={`Select ${label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      rowDoRef.current.toggleSelectSub(t.subscriber_id);
                    }}
                    className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors border ${
                      selectedSubs.includes(t.subscriber_id)
                        ? 'bg-[#0a84ff] border-[#0a84ff] text-white'
                        : 'border-zinc-500/60 hover:border-zinc-300 bg-transparent'
                    }`}
                  >
                    {selectedSubs.includes(t.subscriber_id) && <Check className="pick-tick w-3 h-3" strokeWidth={2.75} />}
                  </button>
                </span>
                <div className="pick-go relative w-9 h-9 shrink-0">
                  <ListAvatar key={t.profile_pic_url || ''} url={t.profile_pic_url} initials={initials} tint={tint} />
                  {channelFilter === 'all' && <ChannelDot channel={ch === 'web' && t.on_email ? 'email' : ch} />}
                </div>
                <div className="pick-go pick-end flex-1 min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex items-baseline gap-1.5 min-w-0">
                      <span className={`text-[13.5px] leading-[18px] text-white truncate ${isUnread ? 'font-bold' : 'font-semibold'}`}>
                        {label}
                      </span>
                      {t.priority && (
                        <Star aria-label="Priority" className="w-3 h-3 shrink-0 self-center text-amber-400 fill-amber-400" />
                      )}
                      {chatNo ? (
                        <span title="Another chat from the same person" className="shrink-0 text-[10.5px] text-zinc-500">
                          Chat {chatNo}
                        </span>
                      ) : null}
                    </span>
                    {t.last_message_at ? (
                      <time
                        dateTime={new Date(t.last_message_at).toISOString()}
                        title={`Last message ${new Date(t.last_message_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`}
                        className={`shrink-0 text-[12px] tabular-nums ${isUnread ? 'text-[#0a84ff] font-semibold' : 'text-zinc-500'}`}
                      >
                        {formatListTime(t.last_message_at, nowTick)}
                      </time>
                    ) : null}
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-0.5">
                    {typingSubs[t.subscriber_id] ? (
                      <div className="text-xs leading-[18px] text-emerald-400 truncate">typing…</div>
                    ) : (
                      <div
                        className={`flex items-center gap-1 min-w-0 text-[13px] leading-[18px] ${isUnread ? 'text-zinc-100 font-medium' : 'text-zinc-400'}`}
                      >
                        {unsent?.status === 'failed' ? (
                          <span
                            title="Not sent"
                            aria-label="Not sent"
                            className="shrink-0 w-3.5 h-3.5 rounded-full bg-[#ff3b30] text-[10px] font-bold leading-none flex items-center justify-center"
                          >
                            <span style={{ color: '#fff' }}>!</span>
                          </span>
                        ) : unsent ? (
                          <span
                            title="Sending"
                            aria-label="Sending"
                            className={`shrink-0 inline-flex text-[#8696a0] ${unsent.waiting ? '' : 'late-clock'}`}
                          >
                            <Clock className="w-3 h-3" />
                          </span>
                        ) : (
                          teamReplied && <ReplyTicks thread={t} />
                        )}
                        <span className="truncate">{plainPreview(unsent ? outgoingPreview(unsent) : t.last_message)}</span>
                      </div>
                    )}
                    {(t.mentioned_me || isUnread) && (
                    <span className="flex items-center gap-1.5 shrink-0">
                      {t.mentioned_me && (
                        <span
                          aria-label="You were mentioned in a note"
                          title="You were mentioned in a note"
                          className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
                        />
                      )}
                      {isUnread && (
                        <span
                          aria-label={`${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'}`}
                          title={`${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'}`}
                          className="min-w-[16px] h-4 px-1 rounded-full bg-[#0a84ff] text-white text-[10px] font-semibold flex items-center justify-center tabular-nums"
                        >
                          {unreadCount > 99 ? '99+' : unreadCount}
                        </span>
                      )}
                    </span>
                    )}
                  </div>
                  {(hasChips || t.assigned_to) && (() => {
                    const rowChips: { key: string; inline: ReactNode; pop: ReactNode }[] = [];
                    if (t.needs_human) {
                      rowChips.push({
                        key: 'needs_human',
                        inline: (
                          <span title="The bot handed this chat to your team" className="shrink-0 px-2 rounded-full bg-amber-950 text-[10.5px] leading-[18px] font-semibold text-amber-300">
                            Needs reply
                          </span>
                        ),
                        pop: (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-300">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                            <span>Needs reply</span>
                          </span>
                        ),
                      });
                    }
                    if (t.assigned_to) {
                      rowChips.push({
                        key: 'assigned',
                        inline: (
                          <span
                            title={`Assigned to ${t.assigned_to}`}
                            className="shrink-0 max-w-[90px] truncate px-2 rounded-full bg-white/[0.06] text-[10.5px] leading-[18px] text-zinc-300"
                          >
                            @{t.assigned_to}
                          </span>
                        ),
                        pop: (
                          <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-200">
                            <User className="w-3 h-3 text-zinc-400 shrink-0" />
                            <span className="truncate">@{t.assigned_to}</span>
                          </span>
                        ),
                      });
                    }
                    if (wait) {
                      const waitTitle =
                        (wait.overdue
                          ? `Waiting ${formatWait(wait.mins)} for a reply (target ${t.reply_target_min} min)`
                          : `Waiting ${formatWait(wait.mins)} for a reply`) +
                        (wait.paused ? ' (clock paused outside working hours)' : '');
                      rowChips.push({
                        key: 'wait',
                        inline: (
                          <span
                            title={waitTitle}
                            className={`shrink-0 inline-flex items-center gap-1 px-2 rounded-full text-[10.5px] leading-[18px] font-semibold tabular-nums ${
                              wait.overdue ? 'bg-rose-950 text-rose-300' : 'bg-white/[0.06] text-zinc-400'
                            }`}
                          >
                            <Clock className="w-2.5 h-2.5" />
                            {formatWait(wait.mins)}
                          </span>
                        ),
                        pop: (
                          <span className={`inline-flex items-center gap-1.5 text-[11px] font-medium tabular-nums ${wait.overdue ? 'text-rose-300' : 'text-zinc-300'}`}>
                            <Clock className="w-3 h-3 shrink-0" />
                            <span>Waiting {formatWait(wait.mins)}</span>
                          </span>
                        ),
                      });
                    }
                    if (windowLow) {
                      const winText =
                        t.window_remaining_ms > 0
                          ? `${Math.max(1, Math.ceil(t.window_remaining_ms / 3_600_000))}h left`
                          : 'Expired';
                      rowChips.push({
                        key: 'window',
                        inline: (
                          <span
                            title={
                              t.window_remaining_ms > 0
                                ? `${formatWindow(t.window_remaining_ms)} left to reply on this channel`
                                : 'The reply window on this channel has closed'
                            }
                            className={`shrink-0 text-[10px] font-medium ${t.window_remaining_ms > 0 ? 'text-amber-300' : 'text-rose-300'}`}
                          >
                            {winText}
                          </span>
                        ),
                        pop: (
                          <span className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${t.window_remaining_ms > 0 ? 'text-amber-300' : 'text-rose-300'}`}>
                            <Clock className="w-3 h-3 shrink-0" />
                            <span>{winText}</span>
                          </span>
                        ),
                      });
                    }
                    for (const tg of tags) {
                      rowChips.push({
                        key: `tag-${tg}`,
                        inline: (
                          <span className="shrink-0 inline-flex items-center gap-1 max-w-[96px] px-2 rounded-full bg-white/[0.06] text-[10.5px] leading-[18px] text-zinc-300">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tagDot(tg)}`} />
                            <span className="truncate">{tg}</span>
                          </span>
                        ),
                        pop: (
                          <span className="flex items-center gap-1.5 text-[11px] text-zinc-200">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tagDot(tg)}`} />
                            <span className="truncate">{tg}</span>
                          </span>
                        ),
                      });
                    }
                    if (peers.length > 0) {
                      rowChips.push({
                        key: 'peers',
                        inline: (
                          <span
                            title={anyTyping ? `${peers.map((p) => p.name).join(', ')} typing a reply` : `${peers.map((p) => p.name).join(', ')} viewing`}
                            className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-px rounded-md border text-[10px] font-medium ${
                              anyTyping
                                ? 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                                : 'bg-white/[0.05] border-white/[0.08] text-zinc-300'
                            }`}
                          >
                            {anyTyping ? (
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                            ) : (
                              <Eye className="w-2.5 h-2.5 text-zinc-400" />
                            )}
                            <span className="truncate max-w-[60px]">{peers[0].name.split(' ')[0]}</span>
                          </span>
                        ),
                        pop: (
                          <span className={`inline-flex items-center gap-1.5 text-[11px] ${anyTyping ? 'text-amber-300' : 'text-zinc-200'}`}>
                            <Eye className="w-3 h-3 shrink-0" />
                            <span className="truncate">
                              {peers.map((p) => p.name).join(', ')} {anyTyping ? 'typing' : 'viewing'}
                            </span>
                          </span>
                        ),
                      });
                    }

                    const visibleChips = rowChips.slice(0, 2);
                    const extraChips = rowChips.slice(2);
                    return (
                      <div className="flex items-center gap-1 flex-nowrap mt-1.5 min-w-0">
                        {visibleChips.map((c) => (
                          <span key={c.key} className="inline-flex shrink-0">
                            {c.inline}
                          </span>
                        ))}
                        {extraChips.length > 0 && (
                          <span className="group/tags relative inline-flex items-center shrink-0">
                            <span className="px-1.5 rounded-full bg-white/[0.06] group-hover/tags:bg-white/[0.12] text-[10px] leading-[18px] text-zinc-400 group-hover/tags:text-white transition-colors tabular-nums">
                              +{extraChips.length}
                            </span>
                            <span
                              role="tooltip"
                              className="tag-overflow-pop pointer-events-none opacity-0 scale-95 group-hover/tags:opacity-100 group-hover/tags:scale-100 transition-all duration-150 origin-bottom-right absolute bottom-full right-0 mb-1.5 z-30 min-w-[120px] max-w-[210px] rounded-xl border border-[#262629] bg-[#18181b]/95 backdrop-blur-xl px-2.5 py-2 shadow-xl space-y-1.5"
                            >
                              {extraChips.map((c) => (
                                <span key={c.key} className="block">
                                  {c.pop}
                                </span>
                              ))}
                            </span>
                          </span>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </SwipeChatRow>
            );
            madeRows.current.set(t.subscriber_id, { of, row });
            return row;
          }))}
          {searchResults === null && filteredThreads.length === 0 && loadingThreads && (
            <div className="bones p-3 space-y-2.5" aria-label="Loading conversations">
              {[0, 1, 2, 3].map((n) => (
                <div key={n} className="flex items-start gap-2.5 p-2 rounded-lg">
                  <div className="w-8 h-8 rounded-full bg-zinc-800 shrink-0" />
                  <div className="flex-1 space-y-1.5 pt-0.5">
                    <div className="h-3 w-28 rounded bg-zinc-800" />
                    <div className="h-2.5 w-40 rounded bg-zinc-800/70" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {searchResults === null && filteredThreads.length === 0 && !loadingThreads && (
            <div className="h-full flex flex-col justify-center">
              {!threadsLoaded ? (
                <EmptyState small icon={Inbox} title="Couldn’t load your chats" action={{ label: 'Try again', onClick: () => void loadThreads() }} />
              ) : threads.length === 0 ? (
                <EmptyState
                  small
                  icon={MessageCircle}
                  title="No chats yet"
                  text="When a customer writes to you, the chat shows up here."
                  action={onConnectChannel && { label: 'Connect a channel', onClick: onConnectChannel }}
                />
              ) : personView && !search.trim() ? (
                <EmptyState
                  small
                  icon={Inbox}
                  title={person?.you ? 'You have no open chats' : `${person?.name} has no open chats`}
                  action={{ label: 'Show open chats', onClick: () => { setActiveViewId(null); setFilter('open'); } }}
                />
              ) : channelFilter === 'all' && !tagFilter && !activeView && !search.trim() ? (
                <EmptyState
                  small
                  icon={Inbox}
                  title={EMPTY_LIST[filter]}
                  text={filter === 'open' ? 'You’re all caught up.' : undefined}
                  action={filter === 'open' ? undefined : { label: 'Show open chats', onClick: () => setFilter('open') }}
                />
              ) : (
                <EmptyState
                  small
                  icon={ListFilter}
                  title="No chats match"
                  text="Your filters are hiding the rest."
                  action={{
                    label: 'Clear filters',
                    onClick: () => {
                      setActiveViewId(null);
                      setFilter('open');
                      setChannelFilter('all');
                      setTagFilter(null);
                      setSearch('');
                    },
                  }}
                />
              )}
            </div>
          )}
        {/* Last child, so the search results' row dividers never touch it. */}
        <OverlayScrollbar scrollRef={threadListRef} topInset={0} keep="chats" />
        </div>
      </div>

      <MobileBottomSheet open={phone && snoozeSub !== null} onClose={() => setSnoozeSub(null)} title="Snooze until">
        <SheetGroup>
          {snoozeOptions().map((o) => (
            <SheetRow
              key={o.label}
              icon={<AlarmClock className="w-[18px] h-[18px] text-sky-400" />}
              label={o.label}
              detail={formatWhen(o.until)}
              onClick={() => {
                const t = threads.find((c) => c.subscriber_id === snoozeSub);
                setSnoozeSub(null);
                if (t) void setChatStatus(t, 'snoozed', o.until);
              }}
            />
          ))}
        </SheetGroup>
      </MobileBottomSheet>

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
        data-vt="chat"
        data-chat={activeSubId ?? undefined}
        data-loaded={leadDetails !== null}
        className={`${
          activeSubId ? 'flex' : 'hidden md:flex'
        } flex-1 min-w-0 md:min-w-[280px] bg-[#0f1012] border border-white/[0.07] rounded-xl flex-col overflow-hidden select-text`}
      >
        {activeSubId ? (
          <>
            {/* Messages-style header: blends into the chat, hairline underneath */}
            <div className="px-2 md:px-4 py-2.5 border-b border-white/[0.06] bg-[#0f1012] flex justify-between items-center gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  aria-label={backTo ? `Back to ${backTo.label}` : 'Back to conversations'}
                  title={backTo ? `Back to ${backTo.label}` : 'Back to conversations'}
                  onClick={() => {
                    setShowDetails(false);
                    if (backTo) {
                      backTo.go();
                      return;
                    }
                    setActiveSubId(null);
                    onBackToList?.();
                  }}
                  // The tap area reaches a little past the circle.
                  className="md:hidden relative apple-press w-8 h-8 shrink-0 rounded-full border bg-white/[0.06] active:bg-white/[0.14] border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] flex items-center justify-center text-zinc-200 before:absolute before:-inset-1.5 before:content-['']"
                >
                  <ChevronLeft className="w-5 h-5 -ml-0.5" strokeWidth={2.2} />
                </button>
                <div data-vt="face" className={`relative w-9 h-9 rounded-full border flex items-center justify-center text-[13px] font-semibold shrink-0 ${avatarTint(activeSubId)}`}>
                  {initialsOf(who?.username || who?.first_name)}
                  <FaceImg url={who?.profile_pic_url} />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span data-vt="name" className="text-[15px] font-semibold tracking-tight text-white truncate">{displayName}</span>
                    <span
                      title={activeStatus === 'closed' ? 'Closed' : activeStatus === 'snoozed' ? 'Snoozed' : 'Open'}
                      className={`chat-late shrink-0 inline-flex items-center gap-1.5 text-[10.5px] p-1 sm:px-2 sm:py-0.5 rounded-full font-medium ${
                        activeStatus === 'closed'
                          ? 'bg-white/[0.06] text-zinc-400'
                          : activeStatus === 'snoozed'
                            ? 'bg-sky-950 text-sky-300'
                            : 'bg-emerald-950 text-emerald-300'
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
                      <span className="hidden sm:inline">
                        {activeStatus === 'closed'
                          ? 'Closed'
                          : activeStatus === 'snoozed'
                            ? `Snoozed${leadDetails?.snoozed_until ? ` until ${formatWhen(leadDetails.snoozed_until)}` : ''}`
                            : 'Open'}
                      </span>
                    </span>
                    {leadDetails?.priority && (
                      <Star aria-label="Priority" className="md:hidden w-3.5 h-3.5 shrink-0 text-amber-400 fill-amber-400" />
                    )}
                    {leadDetails?.conversation_rating && (
                      <span
                        title={
                          leadDetails.conversation_rating.comment
                            ? `Rated ${leadDetails.conversation_rating.rating}/5: ${leadDetails.conversation_rating.comment}`
                            : `Rated ${leadDetails.conversation_rating.rating}/5`
                        }
                        className="shrink-0 inline-flex items-center gap-1 text-[10.5px] px-2 py-0.5 rounded-full font-medium bg-amber-950 text-amber-300"
                      >
                        ★ {leadDetails.conversation_rating.rating}/5
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[12px] text-zinc-500 truncate mt-px">
                    {who?.channel === 'web' ? (
                      <>
                        <BotGlyph className="w-3 h-3 shrink-0" />
                        {leadDetails?.used_email && (
                          <span title="This chat also used email" className="inline-flex shrink-0">
                            <Mail className="w-3 h-3" style={{ color: '#007aff' }} strokeWidth={2.25} />
                          </span>
                        )}
                      </>
                    ) : who?.channel === 'email' ? (
                      <Mail className="w-3 h-3 text-sky-400 shrink-0" />
                    ) : who?.channel === 'whatsapp' ? (
                      <WhatsAppGlyph className="w-3.5 h-3.5" />
                    ) : who?.channel === 'telegram' ? (
                      <TelegramGlyph className="w-3.5 h-3.5" />
                    ) : (
                      <InstagramGlyph className="w-3.5 h-3.5" />
                    )}
                    <span className="truncate">
                      {who?.email || (who?.channel === 'web' ? 'Website visitor' : who?.channel === 'email' ? 'Email' : who?.channel === 'whatsapp' ? 'WhatsApp' : who?.channel === 'telegram' ? 'Telegram' : 'Instagram DM')}
                    </span>
                    {leadDetails?.ended_by_visitor && activeStatus === 'closed' && (
                      <span className="shrink-0">· Ended by visitor</span>
                    )}
                    {leadDetails?.assigned_to && (
                      <span className="hidden sm:inline shrink-0 text-zinc-500">
                        · Assigned to {teamMembers.find((m) => m.username === leadDetails.assigned_to)?.display_name || leadDetails.assigned_to}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="relative flex items-center gap-1.5 shrink-0">
                {collisionInfo && (
                  <span
                    title={collisionInfo.text}
                    className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium ${
                      collisionInfo.typing
                        ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                        : 'bg-white/[0.05] border-white/[0.08] text-zinc-300'
                    }`}
                  >
                    {collisionInfo.typing ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0" />
                    ) : (
                      <Eye className="w-3 h-3 text-zinc-400 shrink-0" />
                    )}
                    <span className="max-w-[190px] truncate">{collisionInfo.text}</span>
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (chatSearchOpen) {
                      setChatSearchOpen(false);
                      setChatSearchQuery('');
                      setChatSearchIdx(0);
                    } else {
                      setChatSearchOpen(true);
                    }
                  }}
                  aria-pressed={chatSearchOpen}
                  aria-label="Search in this chat"
                  className={`group relative apple-press w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                    chatSearchOpen
                      ? 'bg-[#0a84ff]/15 text-[#0a84ff]'
                      : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
                  }`}
                >
                  <Search className="w-4 h-4" />
                  <ToolTip side="bottom">Search in this chat</ToolTip>
                </button>
                <button
                  type="button"
                  onClick={() => void togglePriority()}
                  aria-pressed={Boolean(leadDetails?.priority)}
                  aria-label={leadDetails?.priority ? 'Remove priority' : 'Mark as priority'}
                  className={`max-md:hidden group relative apple-press w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                    leadDetails?.priority
                      ? 'bg-amber-500/15 text-amber-400 hover:bg-amber-500/25'
                      : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
                  }`}
                >
                  <Star className={`w-4 h-4 ${leadDetails?.priority ? 'fill-amber-400' : ''}`} />
                  <ToolTip side="bottom">{leadDetails?.priority ? 'Remove priority (P)' : 'Mark priority (P)'}</ToolTip>
                </button>
                {activeStatus === 'closed' ? (
                  <button
                    onClick={() => setConversationStatus('open')}
                    className="max-md:hidden chat-late group relative apple-press flex items-center gap-1.5 min-h-[32px] text-xs px-3 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white font-medium transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Reopen</span>
                    <ToolTip side="bottom">Reopen conversation</ToolTip>
                  </button>
                ) : (
                  <button
                    onClick={() => setConversationStatus('closed')}
                    data-tour="close-chat"
                    className="max-md:hidden chat-late group relative apple-press flex items-center justify-center gap-1.5 min-h-[32px] min-w-[32px] text-xs px-2 sm:px-3.5 py-1.5 rounded-full bg-emerald-500/90 hover:bg-emerald-500 text-white font-medium shadow-sm transition-colors"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Close</span>
                    <ToolTip side="bottom">Mark as done</ToolTip>
                  </button>
                )}

                {articleBusy && (
                  <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] text-violet-200 bg-violet-500/15">
                    <Loader2 className="w-3 h-3 animate-spin" /> Writing article…
                  </span>
                )}
                {articleNote && !articleBusy && (
                  <div className="absolute right-0 top-full mt-2 z-30 w-[260px] flex items-start gap-2 rounded-xl border border-white/[0.1] bg-[#1b1c21]/95 backdrop-blur-xl shadow-2xl px-3 py-2 text-xs text-zinc-200 apple-enter">
                    <Sparkles className="w-3.5 h-3.5 mt-0.5 shrink-0 text-violet-300" />
                    <span className="flex-1">{articleNote}</span>
                    <button type="button" aria-label="Dismiss" onClick={() => setArticleNote(null)} className="text-zinc-500 hover:text-white">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                <div ref={headerMenuRef} className="relative">
                  <button
                    type="button"
                    data-tour="close-chat"
                    onClick={() => setSnoozeOpen((v) => !v)}
                    aria-haspopup="menu"
                    aria-expanded={snoozeOpen}
                    aria-label="More conversation actions"
                    className={`group relative apple-press w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                      snoozeOpen
                        ? 'bg-white/[0.14] text-white'
                        : 'bg-white/[0.06] hover:bg-white/[0.1] text-zinc-300 hover:text-white'
                    }`}
                  >
                    <MoreHorizontal className="w-4 h-4" />
                    {!snoozeOpen && <ToolTip side="bottom" align="right">Snooze, chat theme, download</ToolTip>}
                  </button>

                  {snoozeMounted && menuPos && createPortal(
                    <div
                      ref={headerMenuListRef}
                      role="menu"
                      style={{ top: menuPos.top, left: menuPos.left, maxHeight: menuPos.maxHeight }}
                      className={`max-md:hidden ios-menu-list ${snoozeClosing ? 'ios-menu-exit' : 'ios-menu-enter'} fixed z-[80] w-60 rounded-[16px] border border-white/[0.1] bg-[#16171b]/95 backdrop-blur-2xl shadow-2xl overflow-y-auto no-scrollbar overflow-x-hidden divide-y divide-white/[0.06]`}
                    >
                      {activeStatus !== 'closed' && (
                        <div className="py-1.5">
                          <div className="px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                            <AlarmClock className="w-3 h-3 text-sky-400" /> Snooze
                          </div>
                          {snoozeOptions().map((o) => (
                            <button
                              key={o.label}
                              type="button"
                              role="menuitem"
                              onClick={() => setConversationStatus('snoozed', o.until)}
                              className="w-full text-left px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/[0.06] flex items-center justify-between gap-2"
                            >
                              <span>{o.label}</span>
                              <span className="text-[10px] text-zinc-500">{formatWhen(o.until)}</span>
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="py-1.5">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSnoozeOpen(false);
                            if (activeSubId) openChatThemePicker({ id: activeSubId, name: displayName });
                          }}
                          className="w-full text-left px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/[0.06] flex items-center gap-2"
                        >
                          <Palette className="w-3.5 h-3.5 text-zinc-400" />
                          <span>Chat theme</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          title="A text file of this chat (internal notes are left out)"
                          onClick={() => void saveTranscript()}
                          className="w-full text-left px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/[0.06] flex items-center gap-2"
                        >
                          <Download className="w-3.5 h-3.5 text-zinc-400" />
                          <span>Download transcript</span>
                        </button>
                        {!leadDetails?.merged_into && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setSnoozeOpen(false);
                              openPicker('merge');
                            }}
                            className="w-full text-left px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/[0.06] flex items-center gap-2"
                          >
                            <GitMerge className="w-3.5 h-3.5 text-zinc-400" />
                            <span>Merge into another chat</span>
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSnoozeOpen(false);
                            setShortcutsOpen(true);
                          }}
                          className="hidden md:flex w-full text-left px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/[0.06] items-center gap-2"
                        >
                          <Keyboard className="w-3.5 h-3.5 text-zinc-400" />
                          <span className="flex-1">Keyboard shortcuts</span>
                          <kbd className="text-[10px] text-zinc-500">?</kbd>
                        </button>
                        {onOpenHelpArticle && (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={articleBusy}
                            title="AI writes a draft help article from this chat, without the customer's personal details"
                            onClick={() => void writeArticle()}
                            className="w-full text-left px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/[0.06] flex items-center gap-2"
                          >
                            <Sparkles className="w-3.5 h-3.5 text-violet-300" />
                            <span>Turn into help article</span>
                          </button>
                        )}
                      </div>
                    <OverlayScrollbar />
                    </div>,
                    document.body,
                  )}
                </div>

                <MobileBottomSheet open={snoozeOpen && window.innerWidth < 768} onClose={() => setSnoozeOpen(false)}>
                  <div className="px-2 pb-2 space-y-3">
                    <div className="px-2 pb-0.5 text-center text-[13px] font-semibold text-zinc-400 truncate">{displayName}</div>
                    <SheetGroup>
                      {activeStatus === 'closed' ? (
                        <SheetRow
                          icon={<RotateCcw className="w-[18px] h-[18px] text-sky-400" />}
                          label="Reopen chat"
                          onClick={() => {
                            setSnoozeOpen(false);
                            void setConversationStatus('open');
                          }}
                        />
                      ) : (
                        <SheetRow
                          icon={<CheckCircle2 className="w-[18px] h-[18px] text-emerald-400" />}
                          label="Close chat"
                          onClick={() => {
                            setSnoozeOpen(false);
                            void setConversationStatus('closed');
                          }}
                        />
                      )}
                      <SheetRow
                        icon={<Star className={`w-[18px] h-[18px] text-amber-400 ${leadDetails?.priority ? 'fill-amber-400' : ''}`} />}
                        label={leadDetails?.priority ? 'Remove priority' : 'Mark as priority'}
                        onClick={() => {
                          setSnoozeOpen(false);
                          void togglePriority();
                        }}
                      />
                    </SheetGroup>
                    {activeStatus !== 'closed' && (
                      <SheetGroup title="Snooze">
                        {snoozeOptions().map((o) => (
                          <SheetRow
                            key={o.label}
                            icon={<AlarmClock className="w-[18px] h-[18px] text-sky-400" />}
                            label={o.label}
                            detail={formatWhen(o.until)}
                            onClick={() => {
                              setSnoozeOpen(false);
                              void setConversationStatus('snoozed', o.until);
                            }}
                          />
                        ))}
                      </SheetGroup>
                    )}
                    <SheetGroup>
                      <SheetRow
                        icon={<Palette className="w-[18px] h-[18px] text-zinc-400" />}
                        label="Chat theme"
                        onClick={() => {
                          setSnoozeOpen(false);
                          if (activeSubId) openChatThemePicker({ id: activeSubId, name: displayName });
                        }}
                      />
                      <SheetRow
                        icon={<Download className="w-[18px] h-[18px] text-zinc-400" />}
                        label="Download transcript"
                        onClick={() => void saveTranscript()}
                      />
                      {!leadDetails?.merged_into && (
                        <SheetRow
                          icon={<GitMerge className="w-[18px] h-[18px] text-zinc-400" />}
                          label="Merge into another chat"
                          onClick={() => {
                            setSnoozeOpen(false);
                            openPicker('merge');
                          }}
                        />
                      )}
                      {onOpenHelpArticle && (
                        <SheetRow
                          icon={<Sparkles className="w-[18px] h-[18px] text-violet-300" />}
                          label={articleBusy ? 'Writing article…' : 'Turn into help article'}
                          disabled={articleBusy}
                          onClick={() => void writeArticle()}
                        />
                      )}
                    </SheetGroup>
                  </div>
                </MobileBottomSheet>

                <button
                  data-tour="details-toggle"
                  aria-label={showDetails ? 'Hide details' : 'Show details'}
                  onClick={() => toggleDetails(!showDetails)}
                  className={`group relative apple-press w-8 h-8 rounded-full border shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] flex items-center justify-center transition-colors ${
                    showDetails
                      ? 'bg-white/[0.14] border-white/[0.2] text-white'
                      : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/[0.08] text-zinc-300 hover:text-white'
                  }`}
                >
                  {showDetails ? (
                    <PanelRightClose className="w-4 h-4" />
                  ) : (
                    <PanelRightOpen className="w-4 h-4" />
                  )}
                  <ToolTip side="bottom" align="right">{showDetails ? 'Hide details' : 'Show details'}</ToolTip>
                </button>
              </div>
            </div>

            {chatSearchOpen && (
              <div className="shrink-0 flex items-center gap-2 px-3 md:px-4 py-2 border-b border-[#262629] bg-[#141416]">
                <Search className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                <input
                  ref={chatSearchInputRef}
                  type="text"
                  value={chatSearchQuery}
                  onChange={(e) => setChatSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setChatSearchOpen(false);
                      setChatSearchQuery('');
                      setChatSearchIdx(0);
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      jumpChatMatch(e.shiftKey ? -1 : 1);
                    }
                  }}
                  placeholder="Find in this chat…"
                  aria-label="Find in this chat"
                  className="flex-1 min-w-0 bg-transparent text-[13px] text-white placeholder-zinc-500 focus:outline-none"
                />
                {chatSearchQuery.trim() && (
                  <span className="text-[11.5px] text-zinc-400 tabular-nums shrink-0">
                    {chatMatchIds.length > 0 ? `${Math.min(chatSearchIdx, chatMatchIds.length - 1) + 1} / ${chatMatchIds.length}` : 'No matches'}
                  </span>
                )}
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    disabled={chatMatchIds.length === 0}
                    onClick={() => jumpChatMatch(-1)}
                    aria-label="Previous match"
                    title="Previous match (Shift+Enter)"
                    className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-35 transition-colors"
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={chatMatchIds.length === 0}
                    onClick={() => jumpChatMatch(1)}
                    aria-label="Next match"
                    title="Next match (Enter)"
                    className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-35 transition-colors"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setChatSearchOpen(false);
                    setChatSearchQuery('');
                    setChatSearchIdx(0);
                  }}
                  aria-label="Close chat search"
                  title="Close (Esc)"
                  className="w-6 h-6 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Chat wallpaper (Chat theme) runs behind the messages and the reply box. */}
            <div style={chatLook ?? undefined} className={`flex-1 min-h-0 flex flex-col ${chatLook ? 'chat-themed' : 'bg-[#0f1012]'}`}>
            {/* Message Stream: runs on a little behind the reply box, so messages slide under its edge. */}
            <div
              ref={messagesBoxRef}
              // Scrolled by the browser itself: the app's gliding wheel answers late, and here the
              // messages already move softly.
              data-lenis-prevent
              // Its own solid background lets the browser slide the messages as one picture instead of
              // painting them again on every frame.
              className={`flex-1 px-3 md:px-6 pt-4 md:pt-5 -mb-[34px] pb-[50px] md:pb-[54px] overflow-y-auto no-scrollbar relative ${
                chatLook ? 'will-change-scroll' : 'bg-[#0f1012]'
              }`}
            >
              <div className="chat-late max-w-3xl mx-auto w-full space-y-4">
                {leadDetails?.merged_into && (
                  <div className="flex items-center gap-2.5 rounded-xl border border-violet-400/25 bg-violet-500/[0.08] px-3.5 py-2.5 text-[12.5px] text-violet-100">
                    <GitMerge className="w-4 h-4 text-violet-300 shrink-0" />
                    <span className="flex-1 min-w-0">
                      This chat was merged into{' '}
                      <span className="font-semibold">
                        {(() => {
                          const t = threads.find((x) => x.subscriber_id === leadDetails.merged_into);
                          return t ? t.first_name || t.username || 'another chat' : 'another chat';
                        })()}
                      </span>
                      . Its messages show there too.
                    </span>
                    <button
                      type="button"
                      onClick={() => void openThread(leadDetails.merged_into as string)}
                      className="shrink-0 px-2.5 py-1 rounded-lg bg-violet-500/25 hover:bg-violet-500/35 text-[12px] font-medium text-white"
                    >
                      Open it
                    </button>
                  </div>
                )}
                {summary && summary.subId === activeSubId && (
                  <div className="sticky top-0 z-10 rounded-2xl border border-violet-400/25 bg-[#17151f]/95 backdrop-blur-md px-4 py-3 text-[13px] shadow-lg">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-violet-300">
                        <Sparkles className="w-3 h-3" /> AI summary
                      </span>
                      <button
                        type="button"
                        onClick={() => setSummary(null)}
                        aria-label="Close summary"
                        className="w-6 h-6 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {summary.loading ? (
                      <div className="flex items-center gap-2 text-zinc-400">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Reading the chat…
                      </div>
                    ) : summary.note ? (
                      <p className="text-zinc-400">{summary.note}</p>
                    ) : (
                      <dl className="space-y-1">
                        {(
                          [
                            ['Problem', summary.problem],
                            ['Done so far', summary.done],
                            ['Waiting on', summary.waiting],
                          ] as const
                        ).map(([label, value]) => (
                          <div key={label} className="flex gap-2">
                            <dt className="w-24 shrink-0 text-zinc-500">{label}</dt>
                            <dd className="text-zinc-100">{value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                )}
                {(() => {
                  const timelineItems = [
                    ...shownMessages.map((m) => ({
                      kind: 'message' as const,
                      key: bubbleKey(m),
                      created_at_ms: m.created_at_ms,
                      message: m,
                    })),
                    ...(leadDetails?.notes ?? [])
                      .filter((n) => !hasOlder || !messages.length || n.created_at_ms >= messages[0].created_at_ms)
                      .map((n) => ({
                      kind: 'note' as const,
                      key: `note-${n.id}`,
                      created_at_ms: n.created_at_ms,
                      note: n,
                    })),
                  ].sort((a, b) => a.created_at_ms - b.created_at_ms);

                  if (timelineItems.length === 0) {
                    return (
                      <div className="py-16 text-center text-xs text-zinc-500">
                        No messages in this conversation yet.
                      </div>
                    );
                  }

                  const lastOutgoingId = (() => {
                    for (let i = messages.length - 1; i >= 0; i -= 1) {
                      if (messages[i].role !== 'lead') return messages[i].id;
                    }
                    return null;
                  })();
                  const olderButton = hasOlder && firstDrawn === 0 ? (
                    <div key="older" className="flex justify-center">
                      <button
                        type="button"
                        onClick={() => void loadOlder()}
                        disabled={loadingOlder}
                        className="apple-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium text-zinc-300 bg-white/[0.06] hover:bg-white/[0.1] disabled:opacity-60"
                      >
                        {loadingOlder ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUp className="w-3.5 h-3.5" />}
                        {loadingOlder ? 'Loading…' : 'Load older messages'}
                      </button>
                    </div>
                  ) : null;
                  const openRow = threads.find((t) => t.subscriber_id === activeSubId);
                  // WhatsApp-style, under each of our replies: one tick, two ticks, two blue ticks.
                  // The chat may be missing from the list (another filter): its details know too.
                  const ticksFor = (m: MessageItem) => {
                    const bounce = leadDetails?.email_bounce ?? openRow?.email_bounce;
                    const latest = (key: 'visitor_seen_at_ms' | 'visitor_delivered_at_ms' | 'email_clicked_at_ms') =>
                      Math.max(openRow?.[key] || 0, leadDetails?.[key] || 0);
                    return (
                      <ReplyTicks
                        thread={{
                          channel: leadDetails?.channel ?? openRow?.channel,
                          visitor_seen_at_ms: latest('visitor_seen_at_ms'),
                          visitor_delivered_at_ms: latest('visitor_delivered_at_ms'),
                          email_clicked_at_ms: latest('email_clicked_at_ms'),
                          // An older reply is only marked if it's the one that bounced.
                          email_bounce: bounce?.at_ms === m.created_at_ms ? bounce : null,
                          last_message_at: m.created_at_ms,
                          last_message_role: m.role,
                        }}
                      />
                    );
                  };
                  const mergedName = (sub: string) =>
                    leadDetails?.merged_from?.find((x) => x.subscriber_id === sub)?.name || 'another chat';
                  return [olderButton, ...timelineItems.map((item, idx) => {
                    if (item.created_at_ms < drawFrom) return null;
                    const prev = idx > 0 ? timelineItems[idx - 1] : null;
                    const dayLabel = formatDayLabel(item.created_at_ms);
                    const prevDayLabel = prev ? formatDayLabel(prev.created_at_ms) : null;
                    const showDay = dayLabel !== prevDayLabel;

                    if (item.kind === 'note') {
                      const n = item.note;
                      if (n.kind === 'system') {
                        return (
                          <div key={item.key} data-item={item.key} className="space-y-4">
                            {showDay && (
                              <div className="flex items-center gap-3 py-1">
                                <div className="h-px flex-1 bg-white/[0.05]" />
                                <span className="chat-meta text-[10px] font-medium uppercase tracking-wider text-zinc-500 px-2 py-0.5 rounded-full bg-white/[0.03] border border-white/[0.05]">
                                  {dayLabel}
                                </span>
                                <div className="h-px flex-1 bg-white/[0.05]" />
                              </div>
                            )}
                            <div data-item-body="note" className="flex justify-center py-0.5">
                              <span
                                title={`${n.author} · ${formatTime(n.created_at_ms)}`}
                                className="chat-assign-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium bg-emerald-500/12 border border-emerald-500/25 text-emerald-300"
                              >
                                <UserCheck className="w-3 h-3 shrink-0" />
                                <span>{n.text}</span>
                              </span>
                            </div>
                          </div>
                        );
                      }
                      return (
                        <div key={item.key} data-item={item.key} className="space-y-4">
                          {showDay && (
                            <div className="flex items-center gap-3 py-1">
                              <div className="h-px flex-1 bg-white/[0.05]" />
                              <span className="chat-meta text-[10px] font-medium uppercase tracking-wider text-zinc-500 px-2 py-0.5 rounded-full bg-white/[0.03] border border-white/[0.05]">
                                {dayLabel}
                              </span>
                              <div className="h-px flex-1 bg-white/[0.05]" />
                            </div>
                          )}
                          <div className="flex justify-end">
                            <div data-item-body="me" className="max-w-[86%] sm:max-w-[75%] rounded-2xl rounded-br-sm bg-amber-950/50 border border-amber-500/35 px-4 py-2.5 shadow-sm space-y-1.5">
                              <div className="flex items-center justify-between gap-3">
                                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-medium text-amber-300">
                                  <Lock className="w-3 h-3 text-amber-400 shrink-0" />
                                  Internal note · never shown to visitor
                                </span>
                                <span className="flex items-center gap-2 shrink-0">
                                  {canEditNote(n) && editingNote?.id !== n.id && (
                                    <button
                                      type="button"
                                      onClick={() => setEditingNote({ id: n.id, text: n.text })}
                                      title="Edit note"
                                      aria-label="Edit note"
                                      className="text-amber-300/60 hover:text-amber-200 transition-colors"
                                    >
                                      <Pencil className="w-3 h-3" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteNote(n.id)}
                                    title="Delete note"
                                    aria-label="Delete note"
                                    className="text-amber-300/60 hover:text-rose-400 transition-colors"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </span>
                              </div>
                              {noteBody(n, 'amber') ?? (
                              <div className="text-[13px] leading-relaxed text-amber-100 whitespace-pre-wrap break-words">
                                {n.text.split(/((?<![\w@])@[\w.\-]+)/).map((part, i) =>
                                  part.startsWith('@') && n.mentions?.some((u) => `@${u}`.toLowerCase() === part.replace(/[.\-]+$/, '').toLowerCase()) ? (
                                    <span key={i} className="font-semibold text-amber-300">{part}</span>
                                  ) : (
                                    part
                                  ),
                                )}
                              </div>
                              )}
                              <div className="text-[10px] text-amber-300/75 flex items-center justify-end gap-1.5">
                                <span className="font-medium text-amber-200">{n.author}</span>
                                <span>·</span>
                                <span>{formatTime(n.created_at_ms)}</span>
                                {n.edited_at_ms ? (
                                  <span title={`Edited ${formatFullDate(n.edited_at_ms)}`}>· edited</span>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    }

                    const m = item.message;
                    const isLead = m.role === 'lead';
                    const sender = senderOf(m);
                    const next = timelineItems[idx + 1];
                    // Same sender, close in time, same day: stacked together like iMessage.
                    const cont =
                      !showDay &&
                      prev?.kind === 'message' &&
                      senderOf(prev.message) === sender &&
                      Boolean(prev.message.by_email) === Boolean(m.by_email) &&
                      item.created_at_ms - prev.created_at_ms < GROUP_MS;
                    const hasNext =
                      next?.kind === 'message' &&
                      senderOf(next.message) === sender &&
                      Boolean(next.message.by_email) === Boolean(m.by_email) &&
                      next.created_at_ms - item.created_at_ms < GROUP_MS &&
                      formatDayLabel(next.created_at_ms) === dayLabel;
                    const showGap = !showDay && prev !== null && item.created_at_ms - prev.created_at_ms >= GAP_MS;
                    const mediaOnly = !(m.text || '').trim() && getMessageAttachments(m).length > 0;
                    // iMessage colours: grey for the customer, blue for your team, green for the bot.
                    const bubbleTone = isLead ? 'bubble-them' : sender === 'bot' ? 'bubble-bot' : 'bubble-me';
                    // Team replies show who sent them: "You" for your own, otherwise the teammate's name.
                    const isMine = !isLead && sender !== 'bot' && !!m.author && m.author === effectiveCurrentUser;
                    const senderLabel = isLead
                      ? ''
                      : sender === 'bot'
                        ? 'Bot'
                        : isMine
                          ? 'You'
                          : m.agent?.name || 'Team';

                    const prevMerged = prev?.kind === 'message' ? prev.message.merged_from || null : null;
                    const mergedStart = (m.merged_from || null) !== prevMerged;
                    return (
                      <div key={item.key} data-item={item.key} className={`space-y-4 ${cont && !mergedStart ? '-mt-3' : ''}`}>
                        {mergedStart && (
                          <div className="flex items-center gap-3 py-1">
                            <div className="h-px flex-1 bg-violet-400/20" />
                            <span className="inline-flex items-center gap-1.5 text-[10.5px] font-medium text-violet-300">
                              <GitMerge className="w-3 h-3" />
                              {m.merged_from ? `From merged chat · ${mergedName(m.merged_from)}` : 'This chat'}
                            </span>
                            <div className="h-px flex-1 bg-violet-400/20" />
                          </div>
                        )}
                        {showDay && (
                          <div className="flex justify-center pt-2">
                            <span className="chat-meta text-[11px] font-semibold text-zinc-500">
                              {dayLabel}
                              <span className="font-normal"> {formatTime(item.created_at_ms)}</span>
                            </span>
                          </div>
                        )}

                        {showGap && (
                          <div className="flex justify-center pt-1">
                            <span className="chat-meta text-[11px] font-medium text-zinc-500">{formatTime(item.created_at_ms)}</span>
                          </div>
                        )}
                        <div className={`flex items-end gap-2.5 ${isLead ? 'justify-start' : 'justify-end'}`}>
                          {isLead &&
                            (hasNext ? (
                              <div className="w-6 shrink-0" aria-hidden="true" />
                            ) : (
                              <div className={`relative w-6 h-6 rounded-full border flex items-center justify-center text-[9px] font-semibold shrink-0 mb-4 ${avatarTint(leadDetails?.subscriber_id || activeSubId || '')}`}>
                                {initialsOf(leadDetails?.username || leadDetails?.first_name)}
                                <FaceImg url={leadDetails?.profile_pic_url} />
                              </div>
                            ))}

                          {m.outgoing?.status === 'failed' && (
                            <button
                              type="button"
                              onClick={() => setOpenReply(m.outgoing!.cid)}
                              title="Not sent. Tap for options."
                              aria-label="Not sent. Tap for options."
                              className={`apple-press shrink-0 w-[22px] h-[22px] rounded-full bg-[#ff3b30] text-[14px] font-bold leading-none flex items-center justify-center ${hasNext ? 'mb-2' : 'mb-7'}`}
                            >
                              <span style={{ color: '#fff' }}>!</span>
                            </button>
                          )}
                          <div className={`flex flex-col max-w-[82%] sm:max-w-[72%] ${isLead ? 'items-start' : 'items-end'}`}>
                            <div
                              data-chat-msg-id={m.id}
                              data-item-body={isLead ? 'them' : 'me'}
                              className={
                                mediaOnly
                                  ? `text-[13.5px] break-words ${activeChatMatchId === m.id ? 'ring-2 ring-amber-400/70 rounded-xl' : ''}`
                                  : `px-3.5 py-2 text-[14px] leading-[1.45] break-words ${bubbleTone} rounded-[18px] ${
                                      activeChatMatchId === m.id ? 'ring-2 ring-amber-400/70 ring-offset-1 ring-offset-transparent' : ''
                                    } ${
                                      !cont && !hasNext
                                        ? isLead
                                          ? 'rounded-bl-[6px]'
                                          : 'rounded-br-[6px]'
                                        : isLead
                                          ? `${cont ? 'rounded-tl-[5px]' : ''} ${hasNext ? 'rounded-bl-[5px]' : ''}`
                                          : `${cont ? 'rounded-tr-[5px]' : ''} ${hasNext ? 'rounded-br-[5px]' : ''}`
                                    }`
                              }
                            >
                              {mediaOnly ? null : isLead ? (
                                <span className="whitespace-pre-wrap">
                                  {chatSearchOpen && chatSearchQuery.trim() ? (
                                    <Highlight text={m.text} query={chatSearchQuery} />
                                  ) : (
                                    m.text
                                  )}
                                </span>
                              ) : (
                                <FormattedText
                                  text={m.text}
                                  sources={m.attachments?.filter((a) => a?.type === 'source')}
                                />
                              )}
                              {(() => {
                                const atts = getMessageAttachments(m);
                                if (atts.length === 0) return null;
                                const out = m.outgoing;
                                const uploading = out?.status === 'sending' && !out.waiting && Boolean(out.media);
                                const gone = Boolean(out?.media && !out.media.url && !previewOf(out.cid));
                                return (
                                  <div className={`space-y-1.5 ${mediaOnly ? '' : 'mt-2'}`}>
                                    {atts.map((att, aIdx) => {
                                      // One you just sent keeps showing from memory, at its own size.
                                      const photo = out?.media ?? localPhoto(att.url);
                                      return att.type === 'image' ? (
                                        <a
                                          key={aIdx}
                                          href={att.url}
                                          target="_blank"
                                          rel="noreferrer"
                                          onClick={(e) => viewPhoto(e, att.url, att.name)}
                                          title="View photo"
                                          className={`relative block overflow-hidden max-w-[240px] cursor-zoom-in ${
                                            mediaOnly ? 'rounded-[18px]' : 'rounded-xl border border-white/[0.08]'
                                          }`}
                                        >
                                          <img
                                            src={localPhoto(att.url)?.src ?? att.url}
                                            alt={att.name || 'Attachment'}
                                            className={`w-full object-cover transition-opacity duration-200 ${mediaOnly ? 'max-h-72' : 'max-h-48'} ${
                                              uploading ? 'opacity-70' : ''
                                            }`}
                                            style={
                                              photo?.width && photo.height
                                                ? { width: Math.min(240, photo.width), aspectRatio: `${photo.width} / ${photo.height}` }
                                                : undefined
                                            }
                                            loading={photo ? 'eager' : 'lazy'}
                                          />
                                          {uploading && (
                                            <span
                                              role="progressbar"
                                              aria-label="Uploading"
                                              aria-valuenow={out?.progress ?? 0}
                                              className="absolute inset-0 flex items-center justify-center"
                                            >
                                              <ProgressRing value={out?.progress ?? 0} />
                                            </span>
                                          )}
                                        </a>
                                      ) : (
                                        <a
                                          key={aIdx}
                                          href={gone ? undefined : att.url}
                                          target="_blank"
                                          rel="noreferrer"
                                          title={gone ? undefined : 'Open file'}
                                          className={`flex items-center gap-3 min-w-[200px] max-w-[280px] transition-colors text-zinc-200 ${
                                            mediaOnly
                                              ? `px-3 py-2.5 rounded-[18px] ${bubbleTone} hover:brightness-110`
                                              : 'px-2.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1]'
                                          }`}
                                        >
                                          <span className="w-9 h-9 rounded-[10px] bg-rose-500 text-white flex items-center justify-center shrink-0">
                                            {att.type === 'video' ? <Paperclip className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
                                          </span>
                                          <span className="min-w-0 flex-1">
                                            <span className="block text-[13px] font-medium truncate">
                                              {att.name || (att.type === 'video' ? 'Video' : 'File')}
                                            </span>
                                            <span className="block text-[11px] text-zinc-400">
                                              {att.type === 'video' ? 'Video' : fileExt(att.name || '')}
                                              {att.size ? ` · ${formatBytes(att.size)}` : ''}
                                              {uploading ? ` · ${out?.progress ?? 0}%` : gone ? '' : ' · Open'}
                                            </span>
                                          </span>
                                          {uploading ? (
                                            <span
                                              role="progressbar"
                                              aria-label="Uploading"
                                              aria-valuenow={out?.progress ?? 0}
                                              className="-m-3 shrink-0 scale-50"
                                            >
                                              <ProgressRing value={out?.progress ?? 0} />
                                            </span>
                                          ) : (
                                            !gone && <ExternalLink className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                          )}
                                        </a>
                                      );
                                    })}
                                  </div>
                                );
                              })()}
                              {m.attachments
                                ?.filter((a) => a?.type === 'article')
                                .map((a, aIdx) => {
                                  const inner = (
                                    <>
                                      <span className="w-9 h-9 rounded-[10px] bg-sky-500/90 text-white flex items-center justify-center shrink-0">
                                        <BookOpen className="w-4 h-4" />
                                      </span>
                                      <span className="min-w-0 flex-1">
                                        <span className="block text-[13px] font-medium text-zinc-100 truncate">{a.title || 'Article'}</span>
                                        <span className="block text-[11px] text-zinc-400 truncate">
                                          {a.description || 'Help article'}
                                        </span>
                                      </span>
                                      {a.url && <ExternalLink className="w-3.5 h-3.5 text-zinc-500 shrink-0" />}
                                    </>
                                  );
                                  const cls = `flex items-center gap-3 min-w-[220px] max-w-[300px] px-2.5 py-2 rounded-xl bg-white/[0.06] ${
                                    (m.text || '').trim() ? 'mt-2' : ''
                                  }`;
                                  return a.url ? (
                                    <a
                                      key={`article-${a.id}-${aIdx}`}
                                      href={a.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      title="Open the article"
                                      className={`${cls} hover:bg-white/[0.1] transition-colors`}
                                    >
                                      {inner}
                                    </a>
                                  ) : (
                                    <div key={`article-${a.id}-${aIdx}`} className={cls}>
                                      {inner}
                                    </div>
                                  );
                                })}
                            </div>
                            {!hasNext && (
                              <span className="chat-meta text-[10px] text-zinc-500 mt-1 px-1 flex items-center gap-1.5">
                                {!isLead && (
                                  <span className={`font-medium ${sender === 'bot' ? 'text-emerald-400/90' : 'text-sky-400'}`}>{senderLabel}</span>
                                )}
                                <span>{formatTime(m.created_at_ms)}</span>
                                {m.by_email && (
                                  <span
                                    className="inline-flex items-center gap-1"
                                    title={
                                      isLead
                                        ? 'They answered from their email app'
                                        : 'They had left the chat, so this was also emailed to them'
                                    }
                                  >
                                    <Mail className="w-3 h-3" style={{ color: '#007aff' }} strokeWidth={2.25} />
                                    {isLead ? 'By email' : 'Emailed'}
                                  </span>
                                )}
                                {m.outgoing &&
                                  (m.outgoing.status === 'failed' ? (
                                    <span className="text-red-400 font-medium">Not sent</span>
                                  ) : m.outgoing.status === 'sent' ? (
                                    ticksFor(m)
                                  ) : m.outgoing.waiting ? (
                                    <button
                                      type="button"
                                      onClick={() => setOpenReply(m.outgoing!.cid)}
                                      title="Waiting for the network"
                                      aria-label="Waiting for the network"
                                      className="inline-flex text-[#8696a0] p-1 -m-1"
                                    >
                                      <Clock className="w-3 h-3" />
                                    </button>
                                  ) : (
                                    <span title="Sending" aria-label="Sending" className="late-clock inline-flex text-[#8696a0]">
                                      <Clock className="w-3 h-3" />
                                    </span>
                                  ))}
                                {!isLead && !m.outgoing && !m.merged_from && (() => {
                                  const isLast = m.id === lastOutgoingId;
                                  const bounce = leadDetails?.email_bounce;
                                  if (isLast && bounce && bounce.at_ms >= m.created_at_ms) {
                                    return (
                                      <span className="text-red-400 font-medium" title={bounce.to ? `Not delivered to ${bounce.to}` : undefined}>
                                        · Not delivered: {bounce.reason}
                                      </span>
                                    );
                                  }
                                  const clicked =
                                    isLast &&
                                    leadDetails?.channel === 'email' &&
                                    (leadDetails.email_clicked_at_ms || 0) >= m.created_at_ms;
                                  return (
                                    <>
                                      {ticksFor(m)}
                                      {clicked && <span className="text-sky-400/90 font-medium">Clicked a link</span>}
                                    </>
                                  );
                                })()}
                              </span>
                            )}
                          </div>
                          {!isLead &&
                            (hasNext ? (
                              <div className="w-6 shrink-0" aria-hidden="true" />
                            ) : sender === 'bot' ? (
                              <div
                                title="Bot"
                                className="w-6 h-6 rounded-full bubble-bot flex items-center justify-center shrink-0 mb-4"
                              >
                                <Bot className="w-3.5 h-3.5" />
                              </div>
                            ) : (
                              <div
                                title={senderLabel}
                                className="avatar-apple relative w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-semibold shrink-0 mb-4"
                              >
                                {m.agent?.initials || 'T'}
                                <FaceImg url={m.agent?.avatar_url} />
                              </div>
                            ))}
                        </div>
                      </div>
                    );
                  })];
                })()}
                {scheduled.map((item) => {
                  const failed = item.status === 'failed';
                  const customerWroteSince = messages.some(
                    (m) => m.role === 'lead' && m.created_at_ms > item.created_at_ms,
                  );
                  const busy = scheduledBusyId === item.id || item.status === 'sending';
                  return (
                    <div key={`sched-${item.id}`} className="flex flex-col items-end gap-1">
                      <div
                        className={`max-w-[80%] rounded-2xl rounded-br-md px-4 py-2.5 border border-dashed text-[13.5px] leading-relaxed ${
                          failed
                            ? 'border-red-400/50 bg-red-950/20 text-zinc-200'
                            : 'border-emerald-400/35 bg-emerald-950/10 text-zinc-300'
                        }`}
                      >
                        <FormattedText text={item.text} />
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-[11px]">
                        {failed ? (
                          <span className="inline-flex items-center gap-1 text-red-300">
                            <AlertTriangle className="w-3 h-3" />
                            Not sent: {item.error || 'something went wrong'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-emerald-300/90">
                            <CalendarClock className="w-3 h-3" />
                            {item.status === 'sending' ? 'Sending…' : `Scheduled for ${scheduleLabel(item.send_at_ms)}`}
                          </span>
                        )}
                        {item.bcc.length > 0 && <span className="text-zinc-500">Bcc {item.bcc.join(', ')}</span>}
                        {item.status !== 'sending' && (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void scheduledAction(item, 'send')}
                              className="px-2 py-0.5 rounded-full bg-white/[0.07] text-zinc-200 hover:bg-white/[0.14] disabled:opacity-40"
                            >
                              {failed ? 'Try again' : 'Send now'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void scheduledAction(item, 'edit')}
                              className="px-2 py-0.5 rounded-full bg-white/[0.07] text-zinc-200 hover:bg-white/[0.14] disabled:opacity-40"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void scheduledAction(item, 'cancel')}
                              className="px-2 py-0.5 rounded-full text-zinc-400 hover:text-red-300 hover:bg-red-500/10 disabled:opacity-40"
                            >
                              Cancel
                            </button>
                          </span>
                        )}
                      </div>
                      {customerWroteSince && !failed && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                          <AlertTriangle className="w-3 h-3" />
                          The customer wrote after you scheduled this. Check it still fits.
                        </span>
                      )}
                    </div>
                  );
                })}
                {activeSubId && typingSubs[activeSubId] && (
                  <div className="flex items-end gap-2" aria-live="polite">
                    <div className="flex items-center gap-1 rounded-[18px] rounded-bl-[6px] bubble-them px-3.5 py-3">
                      {[0, 150, 300].map((delay) => (
                        <span
                          key={delay}
                          className="h-1.5 w-1.5 rounded-full bg-zinc-400 animate-bounce"
                          style={{ animationDelay: `${delay}ms` }}
                        />
                      ))}
                    </div>
                    <span className="pb-1 text-[11px] text-zinc-500">Visitor is typing…</span>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>
              <OverlayScrollbar scrollRef={messagesBoxRef} topInset={0} bottomInset={34} keep="chat" keepFromEnd />
            </div>

            {/* Antigravity-Inspired Floating Double-Layer Composer */}
            <div className="relative z-20 px-3 md:px-5 pb-3 md:pb-4 pt-1.5 shrink-0">
              <JumpToLatest ref={latestRef} boxRef={messagesBoxRef} />
              {(() => {
                const composer = (
              <div
                className={
                  emailExpanded
                    ? 'fixed z-[70] inset-x-3 md:inset-x-[8%] xl:inset-x-[16%] top-[4vh] bottom-[4vh] flex flex-col'
                    : 'max-w-3xl mx-auto relative'
                }
              >
                {/* Solid backing: notes and the teammate notice are see-through, messages pass behind. */}
                {!emailExpanded && <span aria-hidden className="absolute inset-0 -z-10 rounded-[22px] bg-[#0f1012]" />}
                {/* Slash Quick-Replies Popover */}
                {slashOpen && slashMatches.length > 0 && (
                  <div className={`ios-up-enter ${emailExpanded ? 'absolute bottom-28 left-3 right-3' : 'absolute bottom-full left-0 right-0 mb-2'} z-20 bg-[#16171b]/95 backdrop-blur-xl border border-white/[0.09] rounded-[16px] shadow-2xl overflow-hidden`}>
                    <div className="px-3 py-1.5 border-b border-white/[0.06] flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500">
                      <span className="flex items-center gap-1.5">
                        <Zap className="w-3 h-3 text-emerald-400" /> Quick replies
                      </span>
                      <span>↑↓ to select · Enter to insert</span>
                    </div>
                    <div className="py-1 max-h-52 overflow-y-auto no-scrollbar relative">
                      {slashMatches.map((q, i) => {
                        const badges = formatMacroBadges(q);
                        return (
                          <button
                            key={q.id ? `saved-${q.id}` : q.cmd}
                            type="button"
                            onClick={() => void applyQuickReply(q)}
                            className={`w-full text-left px-3 py-2 flex items-start gap-3 transition-colors ${
                              i === slashIndex ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]'
                            }`}
                          >
                            <span className="text-xs font-mono text-emerald-400 shrink-0 mt-0.5">{q.cmd}</span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-medium text-zinc-200">{q.label}</span>
                                {q.auto_send && (
                                  <span className="px-1.5 py-px rounded bg-emerald-500/15 border border-emerald-500/25 text-[9.5px] font-medium text-emerald-300">
                                    1-click
                                  </span>
                                )}
                                {badges.map((b) => (
                                  <span
                                    key={b}
                                    className="px-1.5 py-px rounded bg-white/[0.06] border border-white/[0.08] text-[9.5px] text-zinc-300"
                                  >
                                    {b}
                                  </span>
                                ))}
                              </div>
                              <div className="text-[11px] text-zinc-500 truncate">{q.text}</div>
                            </div>
                          </button>
                        );
                      })}
                    <OverlayScrollbar />
                    </div>
                  </div>
                )}

                {mentionOpen && (
                  <div className={`${emailExpanded ? 'absolute bottom-28 left-3 right-3' : 'absolute bottom-full left-0 right-0 mb-2'} z-20 bg-[#16171b]/95 backdrop-blur-xl border border-white/[0.09] rounded-xl shadow-2xl overflow-hidden`}>
                    <div className="px-3 py-1.5 border-b border-white/[0.06] flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500">
                      <span className="flex items-center gap-1.5">
                        <AtSign className="w-3 h-3 text-amber-400" /> Mention a teammate
                      </span>
                      <span>↑↓ to select · Enter to insert</span>
                    </div>
                    <div className="py-1 max-h-52 overflow-y-auto no-scrollbar relative">
                      {mentionMatches.map((tm, i) => (
                        <button
                          key={tm.username}
                          type="button"
                          onClick={() => applyMention(tm.username)}
                          className={`w-full text-left px-3 py-2 flex items-center gap-3 transition-colors ${
                            i === slashIndex ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]'
                          }`}
                        >
                          <span className="text-xs font-medium text-zinc-200">{tm.display_name}</span>
                          <span className="text-[11px] text-zinc-500">@{tm.username}</span>
                        </button>
                      ))}
                    <OverlayScrollbar />
                    </div>
                  </div>
                )}

                {collisionInfo && (
                  <div
                    className={`mb-2 px-3 py-1.5 rounded-xl border flex items-center gap-2 text-[11.5px] ${
                      collisionInfo.typing
                        ? 'bg-amber-500/10 border-amber-500/25 text-amber-200'
                        : 'bg-white/[0.04] border-white/[0.08] text-zinc-300'
                    }`}
                  >
                    {collisionInfo.typing ? (
                      <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0" />
                    ) : (
                      <Eye className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    )}
                    <span className="truncate">{collisionInfo.text}</span>
                  </div>
                )}

                {/* Composer Card */}
                <div
                  className={`rounded-[22px] px-3.5 pt-2.5 pb-2 shadow-[0_1px_2px_rgba(0,0,0,0.2),0_10px_30px_rgba(0,0,0,0.22)] transition-[border-color,box-shadow] duration-200 ${
                    emailExpanded ? 'flex-1 min-h-0 flex flex-col' : ''
                  } ${
                    isInternalNote
                      ? 'bg-amber-950/20 border border-amber-500/35 focus-within:border-amber-400/60'
                      : 'bg-[#191a1e] border border-white/[0.08] focus-within:border-[#0a84ff]/60 focus-within:ring-4 focus-within:ring-[#0a84ff]/[0.12]'
                  }`}
                >
                  {isInternalNote && (
                    <div className="flex items-center justify-between gap-2 pb-1.5 mb-1 border-b border-amber-500/20 text-[11px] text-amber-300">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Lock className="w-3 h-3 text-amber-400" />
                        Internal note · never shown to visitor
                      </span>
                      <button
                        type="button"
                        onClick={() => setIsInternalNote(false)}
                        className="text-amber-300/75 hover:text-amber-100 text-[10.5px]"
                      >
                        Switch to reply
                      </button>
                    </div>
                  )}
                  {suggestNote && !isInternalNote && (
                    <div className="flex items-start justify-between gap-2 pb-1.5 mb-1 border-b border-violet-400/15 text-[11px] text-violet-200">
                      <span className="inline-flex items-start gap-1.5">
                        <Sparkles className="w-3 h-3 text-violet-300 shrink-0 mt-0.5" />
                        {suggestNote}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSuggestNote(null)}
                        aria-label="Dismiss"
                        className="text-violet-300/70 hover:text-white shrink-0"
                      >
                        ×
                      </button>
                    </div>
                  )}
                  {leadDetails?.channel === 'email' && !isInternalNote && (() => {
                    const compose = leadDetails.email_compose;
                    const toAddr = compose?.to || leadDetails.email || '';
                    const fromLine = !compose?.from_address
                      ? ''
                      : compose.from_name
                        ? `${compose.from_name} <${compose.from_address}>`
                        : compose.from_address;
                    const showCc = ccList.length > 0 || ccOpen;
                    const showBcc = bccList.length > 0 || bccOpen;
                    const rowCls = emailExpanded
                      ? 'flex items-center gap-2 min-h-[36px] py-1 border-b border-white/[0.06]'
                      : 'flex items-center gap-2 min-h-[28px]';
                    return (
                      <div className={`text-[12px] ${emailExpanded ? 'mb-2' : 'pb-1.5 mb-1 border-b border-white/[0.06]'}`}>
                        {emailExpanded && compose && (
                          <div className={rowCls} title="Replies always go out from your connected support mailbox">
                            <span className="w-14 shrink-0 text-zinc-500 font-medium">From</span>
                            {fromLine ? (
                              <>
                                <span className="truncate text-zinc-300">{fromLine}</span>
                                <Lock className="w-3 h-3 text-zinc-600 shrink-0" />
                              </>
                            ) : (
                              <span className="truncate text-amber-300/90">
                                No mailbox connected: connect one in Settings
                              </span>
                            )}
                          </div>
                        )}
                        <div className={rowCls}>
                          <span className={`${emailExpanded ? 'w-14' : ''} shrink-0 text-zinc-500 font-medium`}>To</span>
                          <span className="inline-flex items-center min-w-0 px-2 py-0.5 rounded-full bg-white/[0.07] text-zinc-200">
                            <span className="truncate">{toAddr}</span>
                          </span>
                          <span className="ml-auto flex items-center gap-0.5 shrink-0">
                            {!showCc && (
                              <button
                                type="button"
                                onClick={() => setCcOpen(true)}
                                title="Copy someone on this conversation"
                                className="px-1.5 py-0.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                              >
                                Cc
                              </button>
                            )}
                            {!showBcc && (
                              <button
                                type="button"
                                onClick={() => setBccOpen(true)}
                                title="Hidden copy: they get this reply, nobody else sees them"
                                className="px-1.5 py-0.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                              >
                                Bcc
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEmailExpanded((v) => !v);
                                requestAnimationFrame(() => textareaRef.current?.focus());
                              }}
                              aria-label={emailExpanded ? 'Shrink the email window' : 'Open a bigger email window'}
                              title={emailExpanded ? 'Shrink (Esc)' : 'Bigger window'}
                              className="ml-0.5 w-7 h-7 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] flex items-center justify-center"
                            >
                              {emailExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                            </button>
                          </span>
                        </div>
                        {showCc && (
                          <RecipientRow
                            label="Cc"
                            wide={emailExpanded}
                            className={rowCls}
                            hint="People copied on this email conversation"
                            list={ccList}
                            input={ccInput}
                            onInput={setCcInput}
                            onAdd={addCc}
                            onRemove={removeCc}
                            autoFocus={ccOpen && ccList.length === 0}
                            onClose={() => {
                              setCcOpen(false);
                              setCcInput('');
                            }}
                          />
                        )}
                        {showBcc && (
                          <RecipientRow
                            label="Bcc"
                            wide={emailExpanded}
                            className={rowCls}
                            hint="Hidden copy for this reply only: nobody else sees these people"
                            list={bccList}
                            input={bccInput}
                            onInput={setBccInput}
                            onAdd={addBcc}
                            onRemove={removeBcc}
                            autoFocus={bccOpen && bccList.length === 0}
                            onClose={() => {
                              setBccOpen(false);
                              setBccInput('');
                            }}
                          />
                        )}
                        {compose?.subject &&
                          (emailExpanded ? (
                            <div className={rowCls} title="Kept the same so the reply stays in the customer's email thread">
                              <span className="w-14 shrink-0 text-zinc-500 font-medium">Subject</span>
                              <span className="truncate text-zinc-200">{compose.subject}</span>
                            </div>
                          ) : (
                            <div className="truncate text-[11px] text-zinc-500" title={fromLine ? `From ${fromLine}` : undefined}>
                              {compose.subject}
                              {fromLine && <span className="text-zinc-600"> · from {compose.from_address}</span>}
                            </div>
                          ))}
                      </div>
                    );
                  })()}
                  {pendingMacro && !isInternalNote && (
                    <div className="flex items-center justify-between gap-2 pb-1.5 mb-1 border-b border-emerald-400/15 text-[11px] text-emerald-200">
                      <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                        <Zap className="w-3 h-3 text-emerald-400 shrink-0" />
                        <span className="truncate">
                          On send: {formatMacroBadges(pendingMacro).join(' · ')}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setPendingMacro(null)}
                        aria-label="Clear macro actions"
                        className="text-emerald-300/70 hover:text-white shrink-0"
                      >
                        ×
                      </button>
                    </div>
                  )}
                  {sendError && (
                    <div
                      role="alert"
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 mb-2 rounded-xl bg-rose-500/10 border border-rose-500/25 text-[11.5px] text-rose-400"
                    >
                      <span className="truncate">{sendError}</span>
                      <button
                        type="button"
                        onClick={() => setSendError('')}
                        aria-label="Dismiss error"
                        className="text-rose-400/80 hover:text-rose-300 shrink-0 leading-none"
                      >
                        ×
                      </button>
                    </div>
                  )}
                  {!isInternalNote &&
                    leadDetails?.emails_missed_replies &&
                    messages[messages.length - 1]?.role === 'lead' &&
                    messages[messages.length - 1]?.by_email && (
                      <div className="flex items-start gap-1.5 pb-1.5 mb-1 border-b border-white/[0.06] text-[11.5px] leading-snug text-zinc-400">
                        <Mail className="w-3.5 h-3.5 shrink-0 mt-px" style={{ color: '#007aff' }} strokeWidth={2.25} />
                        <span>They replied by email. If they don&apos;t see your answer in the chat, it&apos;s emailed to them.</span>
                      </div>
                    )}
                  <textarea
                    data-tour="reply-box"
                    ref={textareaRef}
                    rows={1}
                    // While talking, the words show here as they are heard.
                    readOnly={dictation.listening}
                    value={dictation.listening ? appendSpoken(replyText, dictation.interim) : replyText}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setReplyText(nextVal);
                      setSlashIndex(0);
                      if (sendError) setSendError('');
                      if (!isInternalNote && activeSubId && nextVal.trim() && !nextVal.startsWith('/')) {
                        const now = Date.now();
                        if (now - lastTypingSentRef.current >= 2000) {
                          lastTypingSentRef.current = now;
                          void api(`/api/inbox/threads/${encodeURIComponent(activeSubId)}/typing`, {
                            method: 'POST',
                          });
                        }
                      }
                    }}
                    onKeyDown={(e) => {
                      if (mentionOpen) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setSlashIndex((i) => (i + 1) % mentionMatches.length);
                          return;
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setSlashIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length);
                          return;
                        }
                        if (e.key === 'Enter' || e.key === 'Tab') {
                          e.preventDefault();
                          const pick = mentionMatches[slashIndex] ?? mentionMatches[0];
                          if (pick) applyMention(pick.username);
                          return;
                        }
                      }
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
                          if (pick) void applyQuickReply(pick);
                          return;
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setReplyText('');
                          setRewriteUndo(null);
                          return;
                        }
                      }
                      if (e.key === 'Escape' && !mentionOpen && !emailExpanded) {
                        // Out of the reply box, so the keyboard shortcuts work again.
                        e.currentTarget.blur();
                        return;
                      }
                      const sendKey = emailExpanded
                        ? e.ctrlKey || e.metaKey
                        : e.ctrlKey || !e.shiftKey;
                      if (e.key === 'Enter' && sendKey) {
                        e.preventDefault();
                        void sendReply();
                      }
                    }}
                    placeholder={
                      dictation.listening
                        ? 'Listening…'
                        : emailExpanded && !isInternalNote
                        ? 'Write your email...'
                        : isInternalNote
                        ? 'Write an internal note (never shown to visitor). Type @ to mention a teammate...'
                        : leadDetails?.channel === 'email'
                          ? 'Reply by email, / for quick replies...'
                          : leadDetails?.channel === 'whatsapp'
                            ? 'Reply on WhatsApp, / for quick replies...'
                            : leadDetails?.channel === 'telegram'
                              ? 'Reply on Telegram, / for quick replies...'
                            : 'Reply to visitor, / for quick replies...'
                    }
                    className={`w-full bg-transparent leading-relaxed text-zinc-100 placeholder-zinc-500 resize-none focus:outline-none ${
                      emailExpanded ? 'flex-1 min-h-0 text-[14px]' : 'text-[14px] min-h-[40px] max-h-[160px]'
                    }`}
                  />

                  {leadDetails?.channel === 'email' && !isInternalNote && (emailExpanded || fmtOpen) && (
                    <div className="flex items-center gap-0.5 pt-1.5 mt-1 border-t border-white/[0.06]">
                      <ToolBtn label="Bold" align="left" onClick={() => applyFormat('bold')}>
                        <Bold className="w-4 h-4" />
                      </ToolBtn>
                      <ToolBtn label="Italic" onClick={() => applyFormat('italic')}>
                        <Italic className="w-4 h-4" />
                      </ToolBtn>
                      <ToolBtn label="Bulleted list" onClick={() => applyFormat('ul')}>
                        <List className="w-4 h-4" />
                      </ToolBtn>
                      <ToolBtn label="Numbered list" onClick={() => applyFormat('ol')}>
                        <ListOrdered className="w-4 h-4" />
                      </ToolBtn>
                      <ToolBtn label="Link: select text, then paste the address" onClick={() => applyFormat('link')}>
                        <Link2 className="w-4 h-4" />
                      </ToolBtn>
                      {emailExpanded && (
                        <span className="ml-auto text-[11px] text-zinc-500 pr-1">Enter for a new line · Ctrl+Enter to send</span>
                      )}
                    </div>
                  )}
                  {!dictation.listening && (
                    <DictationStatus
                      polishing={dictation.polishing}
                      canUndo={dictation.canUndo}
                      notice={dictation.notice}
                      error={dictation.error}
                      onUndo={dictation.undo}
                    />
                  )}
                  {/* On phones the emoji and article panels open above the whole box, so the draft stays in view. */}
                  {dictation.listening && (
                    <VoiceBar
                      sound={dictation.sound}
                      doneClass={isInternalNote ? 'bg-amber-400 text-zinc-950 hover:bg-amber-300' : 'send-blue hover:brightness-110'}
                      onStop={dictation.stop}
                      onCancel={dictation.discard}
                    />
                  )}
                  <div className={`${emailExpanded ? 'max-md:relative' : ''} ${dictation.listening ? 'hidden' : 'flex'} items-center justify-between pt-2 gap-2`}>
                    <div className="flex items-center gap-1 min-w-0 flex-wrap">
                      <label className="group relative apple-press w-8 h-8 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.08] cursor-pointer flex items-center justify-center shrink-0">
                        <Paperclip className="w-4 h-4" />
                        <ToolTip align="left">Attach a photo, video or file</ToolTip>
                        <input
                          type="file"
                          multiple
                          accept={ATTACH_ACCEPT}
                          className="hidden"
                          aria-label="Attach a photo, video or file"
                          onChange={(e) => {
                            void sendFiles(Array.from(e.target.files ?? []));
                            e.target.value = '';
                          }}
                        />
                      </label>
                      {leadDetails?.channel === 'email' && !isInternalNote && !emailExpanded && (
                        <ToolBtn
                          deskOnly
                          label="Formatting: bold, italic, lists, links"
                          align="left"
                          active={fmtOpen}
                          onClick={() => setFmtOpen((v) => !v)}
                        >
                          <Type className="w-4 h-4" />
                        </ToolBtn>
                      )}
                      <ToolBtn
                        tour="note"
                        label={isInternalNote ? 'Back to replying to the customer' : 'Internal note: only your team sees it'}
                        align="left"
                        active={isInternalNote}
                        tone="amber"
                        onClick={() => {
                          setIsInternalNote((v) => !v);
                          requestAnimationFrame(() => textareaRef.current?.focus());
                        }}
                      >
                        <Lock className="w-4 h-4" />
                        {isInternalNote && <span className="text-[11px] font-medium pr-0.5">Note</span>}
                      </ToolBtn>
                      <ToolBtn
                        deskOnly
                        tour="quick-replies"
                        label="Quick replies (type /)"
                        active={slashOpen}
                        onClick={() => {
                          if (slashOpen) {
                            setReplyText('');
                            setRewriteUndo(null);
                          } else {
                            setReplyText('/');
                            setSlashIndex(0);
                            requestAnimationFrame(() => textareaRef.current?.focus());
                          }
                        }}
                      >
                        <Zap className="w-4 h-4" />
                      </ToolBtn>
                      <div className="max-md:contents md:relative shrink-0" data-emoji-toggle>
                        <ToolBtn deskOnly label="Emoji" active={emojiOpen} hideTip={emojiOpen} onClick={() => setEmojiOpen((v) => !v)}>
                          <Smile className="w-4 h-4" />
                        </ToolBtn>
                        {emojiAnim.mounted && (
                          <EmojiPicker
                            closing={emojiAnim.closing}
                            onPick={insertEmoji}
                            onClose={() => setEmojiOpen(false)}
                          />
                        )}
                      </div>
                      {!isInternalNote && (
                        <div className="max-md:contents md:relative shrink-0">
                          <ToolBtn
                            deskOnly
                            label="Send a help article"
                            active={articleOpen}
                            hideTip={articleOpen}
                            disabled={!activeSubId}
                            onClick={() => {
                              setArticleOpen((v) => !v);
                            }}
                          >
                            <BookOpen className="w-4 h-4" />
                          </ToolBtn>
                          {articleAnim.mounted && (
                            <>
                              {articleOpen && <div className="fixed inset-0 z-30" onClick={() => setArticleOpen(false)} />}
                              <div className={`${articleAnim.closing ? 'ios-up-exit' : 'ios-up-enter'} absolute bottom-full left-0 mb-2 z-40 w-[300px] sm:w-[340px] max-md:w-full rounded-[16px] bg-[#1c1c1f]/95 backdrop-blur-xl border border-white/[0.08] shadow-[0_12px_40px_rgba(0,0,0,0.5)] overflow-hidden`}>
                                <div className="p-2 border-b border-white/[0.06]">
                                  <div className="relative">
                                    <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                                    <input
                                      autoFocus
                                      value={articleQuery}
                                      onChange={(e) => setArticleQuery(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Escape') setArticleOpen(false);
                                        if (e.key === 'Enter' && articleChoices?.[0]) {
                                          e.preventDefault();
                                          sendArticle(articleChoices[0]);
                                        }
                                      }}
                                      aria-label="Search help articles"
                                      className="w-full h-8 pl-8 pr-2 rounded-lg bg-black/30 border border-white/[0.08] text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-white/20"
                                    />
                                    {!articleQuery && <SearchHints words={ARTICLE_HINTS} opensReady className="left-[33px] text-xs" />}
                                  </div>
                                  <p className="text-[10.5px] text-zinc-500 mt-1.5 px-0.5">
                                    {replyText.trim()
                                      ? 'Your typed message is sent with the article.'
                                      : 'Click an article to send it. Website visitors can read it inside the chat.'}
                                  </p>
                                </div>
                                <div className="max-h-64 overflow-y-auto no-scrollbar relative p-1">
                                  {articleChoices === null ? (
                                    <div className="px-3 py-4 text-xs text-zinc-500 flex items-center gap-2">
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…
                                    </div>
                                  ) : articleChoices.length === 0 ? (
                                    <div className="px-3 py-4 text-xs text-zinc-500 leading-relaxed">
                                      {articleQuery.trim()
                                        ? 'No published article matches.'
                                        : 'No published articles yet. Write one in Help Center and press Publish.'}
                                    </div>
                                  ) : (
                                    articleChoices.map((a) => (
                                      <button
                                        key={a.id}
                                        type="button"
                                        onClick={() => sendArticle(a)}
                                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-white/[0.08] flex items-start gap-2"
                                      >
                                        <BookOpen className="w-3.5 h-3.5 text-sky-400 mt-0.5 shrink-0" />
                                        <span className="min-w-0 flex-1">
                                          <span className="block text-xs text-zinc-100 font-medium truncate">{a.title}</span>
                                          {a.signed_in && (
                                            <span className="block text-[10.5px] text-sky-300/80">Signed-in customers only</span>
                                          )}
                                          {a.description && (
                                            <span className="block text-[11px] text-zinc-500 truncate">{a.description}</span>
                                          )}
                                        </span>
                                      </button>
                                    ))
                                  )}
                                <OverlayScrollbar />
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                      <span className="max-md:hidden w-px h-4 bg-white/[0.1] mx-0.5 sm:mx-1 shrink-0" aria-hidden />
                      <ToolBtn
                        deskOnly
                        tour="ai"
                        label="Suggest a reply from your Knowledge"
                        tone="violet"
                        disabled={suggesting || !activeSubId}
                        onClick={() => void suggestReply()}
                      >
                        {suggesting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                      </ToolBtn>
                      <div className="max-md:contents md:relative shrink-0">
                        <ToolBtn
                          deskOnly
                          label={replyText.trim() ? 'Rewrite your draft' : 'Rewrite: write a draft first'}
                          tone="violet"
                          active={rewriteOpen}
                          hideTip={rewriteOpen}
                          disabled={!replyText.trim() || rewriting}
                          onClick={() => setRewriteOpen((v) => !v)}
                        >
                          {rewriting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
                        </ToolBtn>
                        {rewriteAnim.mounted && (
                          <>
                            {rewriteOpen && <div className="fixed inset-0 z-30" onClick={() => setRewriteOpen(false)} />}
                            <div
                              role="menu"
                              className={`ios-menu-list ${rewriteAnim.closing ? 'ios-up-exit' : 'ios-up-enter'} absolute bottom-full left-0 mb-2 z-40 w-44 rounded-[16px] bg-[#1c1c1f]/95 backdrop-blur-xl border border-white/[0.08] shadow-[0_12px_40px_rgba(0,0,0,0.5)]`}
                            >
                              <div>
                              {REWRITE_STYLES.map(([style, label]) => (
                                <button
                                  key={style}
                                  type="button"
                                  role="menuitem"
                                  onClick={() => void rewrite(style)}
                                  className="w-full text-left px-2.5 py-1.5 text-xs text-zinc-200 hover:text-white"
                                >
                                  {label}
                                </button>
                              ))}
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                      <ToolBtn
                        deskOnly
                        label="Summarize this conversation"
                        tone="violet"
                        disabled={!activeSubId || Boolean(summary?.loading && summary.subId === activeSubId)}
                        onClick={() => void summarize()}
                      >
                        <ScrollText className="w-4 h-4" />
                      </ToolBtn>
                      <span data-tour="quick-replies" className="md:hidden inline-flex">
                        <span data-tour="ai" className="inline-flex">
                          <ToolBtn
                            label="More reply tools"
                            hideTip
                            active={toolsOpen}
                            onClick={() => {
                              textareaRef.current?.blur(); // the keyboard makes room for the menu
                              setToolsOpen(true);
                            }}
                          >
                            {suggesting || rewriting ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <MoreHorizontal className="w-4 h-4" />
                            )}
                          </ToolBtn>
                        </span>
                      </span>
                      <MobileBottomSheet open={toolsOpen && window.innerWidth < 768} onClose={() => setToolsOpen(false)}>
                        <div className="px-2 pt-1 pb-2 space-y-3">
                          <SheetGroup>
                            <SheetRow
                              icon={<Zap className="w-[18px] h-[18px] text-zinc-400" />}
                              label="Quick replies"
                              detail={replyText.trim() ? 'Empty the box first' : undefined}
                              disabled={Boolean(replyText.trim())}
                              onClick={() => {
                                setToolsOpen(false);
                                setReplyText('/');
                                setSlashIndex(0);
                                requestAnimationFrame(() => textareaRef.current?.focus());
                              }}
                            />
                            {!isInternalNote && (
                              <SheetRow
                                icon={<BookOpen className="w-[18px] h-[18px] text-zinc-400" />}
                                label="Send a help article"
                                onClick={() => {
                                  setToolsOpen(false);
                                  setArticleOpen(true);
                                }}
                              />
                            )}
                            <SheetRow
                              icon={<Smile className="w-[18px] h-[18px] text-zinc-400" />}
                              label="Emoji"
                              onClick={() => {
                                setToolsOpen(false);
                                setEmojiOpen(true);
                              }}
                            />
                            {leadDetails?.channel === 'email' && !isInternalNote && !emailExpanded && (
                              <SheetRow
                                icon={<Type className="w-[18px] h-[18px] text-zinc-400" />}
                                label={fmtOpen ? 'Hide formatting' : 'Formatting'}
                                onClick={() => {
                                  setToolsOpen(false);
                                  setFmtOpen((v) => !v);
                                }}
                              />
                            )}
                          </SheetGroup>
                          <SheetGroup title="AI">
                            <SheetRow
                              icon={<Sparkles className="w-[18px] h-[18px] text-violet-300" />}
                              label="Suggest a reply"
                              disabled={suggesting}
                              onClick={() => {
                                setToolsOpen(false);
                                void suggestReply();
                              }}
                            />
                            <SheetRow
                              icon={<ScrollText className="w-[18px] h-[18px] text-violet-300" />}
                              label="Summarize this chat"
                              disabled={Boolean(summary?.loading && summary.subId === activeSubId)}
                              onClick={() => {
                                setToolsOpen(false);
                                void summarize();
                              }}
                            />
                            {!replyText.trim() && (
                              <SheetRow
                                icon={<Wand2 className="w-[18px] h-[18px] text-violet-300" />}
                                label="Rewrite"
                                detail="Write a draft first"
                                disabled
                                onClick={() => undefined}
                              />
                            )}
                          </SheetGroup>
                          {replyText.trim() && (
                            <SheetGroup title="Rewrite your draft">
                              {REWRITE_STYLES.map(([style, label]) => (
                                <SheetRow
                                  key={style}
                                  icon={<Wand2 className="w-[18px] h-[18px] text-violet-300" />}
                                  label={label}
                                  disabled={rewriting}
                                  onClick={() => {
                                    setToolsOpen(false);
                                    void rewrite(style);
                                  }}
                                />
                              ))}
                            </SheetGroup>
                          )}
                        </div>
                      </MobileBottomSheet>
                      {rewriteUndo !== null && (
                        <button
                          type="button"
                          onClick={() => {
                            setReplyText(rewriteUndo);
                            setRewriteUndo(null);
                            requestAnimationFrame(() => textareaRef.current?.focus());
                          }}
                          aria-label="Undo rewrite"
                          title="Put back what you wrote before the rewrite"
                          className="apple-press inline-flex items-center justify-center gap-1 max-md:w-8 max-md:h-8 md:px-2 md:py-1 rounded-full text-[11px] text-zinc-400 hover:text-white shrink-0"
                        >
                          <Undo2 className="w-4 h-4 md:w-3 md:h-3" />
                          <span className="max-md:hidden">Undo</span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {leadDetails && leadDetails.channel === 'instagram' && (
                        <span
                          className={`text-[11px] tabular-nums px-1 ${leadDetails.window_remaining_ms > 0 ? 'text-zinc-500' : 'text-rose-300'}`}
                          title="Instagram only lets you reply within 24 hours of the customer's last message"
                        >
                          {leadDetails.window_remaining_ms > 0
                            ? `${Math.max(1, Math.ceil(leadDetails.window_remaining_ms / 3_600_000))}h left`
                            : 'Window closed'}
                        </span>
                      )}
                      {dictation.supported && (
                        <MicButton
                          onStart={() => {
                            dictation.start();
                            requestAnimationFrame(() => textareaRef.current?.focus());
                          }}
                        />
                      )}
                      {leadDetails && leadDetails.status !== 'blocked' && (() => {
                        const botPaused = leadDetails.status === 'paused';
                        const botQuiet = !botPaused && Boolean(leadDetails.bot_paused_until);
                        const botOff = botPaused || botQuiet;
                        return (
                          <ToolBtn
                            tour="bot-toggle"
                            label={
                              botPaused
                                ? 'Bot is paused here. Click to let it reply again'
                                : botQuiet
                                  ? `Bot is quiet until ${formatWhen(leadDetails.bot_paused_until!)} because a teammate replied. Click to let it reply again`
                                  : 'Bot replies automatically here. Click to pause it'
                            }
                            align="right"
                            onClick={async () => {
                              if (botQuiet) {
                                await resumeBot();
                                return;
                              }
                              const res = await api(`/api/inbox/threads/${activeSubId}/toggle-pause`, {
                                method: 'POST',
                              });
                              if (res.ok && activeSubId) await openThread(activeSubId);
                            }}
                          >
                            <span className="relative">
                              <Bot className={`w-4 h-4 ${botOff ? 'text-zinc-500' : 'text-zinc-200'}`} />
                              <span
                                className={`absolute -top-0.5 -right-1 w-2 h-2 rounded-full ring-2 ring-[#1c1c1f] ${
                                  botOff
                                    ? 'bg-amber-400'
                                    : 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.75)]'
                                }`}
                              />
                            </span>
                          </ToolBtn>
                        );
                      })()}
                      {leadDetails?.channel === 'email' && !isInternalNote && (
                        <div className="relative" ref={scheduleRef}>
                          <ToolBtn
                            label="Schedule send"
                            align="right"
                            active={scheduleOpen}
                            hideTip={scheduleOpen}
                            disabled={!replyText.trim()}
                            onClick={() => {
                              setScheduleError('');
                              setScheduleOpen((v) => !v);
                            }}
                          >
                            <CalendarClock className="w-4 h-4" />
                          </ToolBtn>
                          <ScheduleSendPopover
                            open={scheduleOpen}
                            busy={scheduleBusy}
                            error={scheduleError}
                            onSchedule={(atMs) => void scheduleReply(atMs)}
                          />
                        </div>
                      )}
                      <button
                        type="button"
                        disabled={!replyText.trim() || savingNote}
                        onClick={() => void sendReply()}
                        title={isInternalNote ? 'Save internal note (Enter)' : 'Send reply (Enter)'}
                        className={`w-[30px] h-[30px] rounded-full flex items-center justify-center transition-all ${
                          replyText.trim() && !savingNote
                            ? isInternalNote
                              ? 'bg-amber-400 text-zinc-950 hover:bg-amber-300 shadow-sm active:scale-95'
                              : 'send-blue hover:brightness-110 shadow-sm active:scale-95'
                            : 'bg-white/[0.08] text-zinc-500 cursor-not-allowed'
                        }`}
                      >
                        {savingNote ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <ArrowUp className="w-4 h-4 stroke-[2.25]" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
                );
                return emailExpanded
                  ? createPortal(
                      <>
                        <div className="fixed inset-0 z-[69] bg-black/60 backdrop-blur-[2px]" onClick={() => setEmailExpanded(false)} />
                        {composer}
                      </>,
                      document.body,
                    )
                  : composer;
              })()}
            </div>
            </div>
          </>
        ) : (
          <div className="apple-empty-stage relative flex-1 flex flex-col items-center justify-center p-8 overflow-hidden select-none">
            <div className="relative flex flex-col items-center text-center">
              <EmptyIcon icon={Inbox} className="mb-4" size="w-7 h-7" />
              {missingChat ? (
                <>
                  <div className="apple-empty-title text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">
                    This chat isn’t available
                  </div>
                  <div className="apple-empty-sub text-[12.5px] leading-relaxed text-zinc-400 max-w-xs mt-1">
                    It may have been deleted, or it isn’t assigned to one of your teams. Pick a chat from the list.
                  </div>
                </>
              ) : (
                <>
                  <div className="apple-empty-title text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">
                    No conversation selected
                  </div>
                  <div className="apple-empty-sub text-[12.5px] leading-relaxed text-zinc-400 mt-1">
                    {threads.length === 0 && threadsLoaded
                      ? 'Chats open here once customers write to you.'
                      : 'Choose a thread from the list on the left to reply.'}
                  </div>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[11px] apple-empty-hints">
                    <span className="inline-flex items-center gap-1.5">
                      <kbd className="apple-empty-kbd">J</kbd>
                      <kbd className="apple-empty-kbd">K</kbd>
                      <span>Move</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <kbd className="apple-empty-kbd">/</kbd>
                      <span>Search</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShortcutsOpen(true)}
                      className="inline-flex items-center gap-1.5 hover:opacity-100 transition-opacity cursor-pointer"
                    >
                      <kbd className="apple-empty-kbd">?</kbd>
                      <span>Shortcuts</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Pane 4: Resizable Right-Side Contact Details Card (inline on lg+, drawer on < lg) */}
      {/* While the chat loads (lg+): the empty card holds its place, so the chat never resizes. */}
      {detailsLoading && (
        <div className="hidden lg:flex shrink-0 pl-1.5">
          <div
            data-vt="details"
            style={{ width: detailsWidth }}
            className="h-full bg-[#121316]/95 border border-white/[0.08] rounded-2xl"
          />
        </div>
      )}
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
              data-vt="details"
              onClick={(e) => e.stopPropagation()}
              style={{ '--details-w': `${detailsWidth}px` } as CSSProperties}
              className="w-80 max-w-full lg:w-[var(--details-w)] h-full shrink-0 bg-[#121316]/95 backdrop-blur-2xl border border-white/[0.08] rounded-2xl shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] lg:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] flex flex-col overflow-hidden select-text details-card" data-held={detailsHeldRef.current}
            >
              {/* Apple-style Inspector Header */}
              <div className="px-4 py-3 border-b border-white/[0.06] flex items-center justify-between shrink-0">
                <span className="text-[13px] font-semibold tracking-[-0.015em] text-white">
                  Details
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Edit contact"
                    onClick={() => (editingContact ? setEditingContact(false) : startEditContact())}
                    className={`group relative apple-press w-7 h-7 rounded-full flex items-center justify-center border shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-colors ${
                      editingContact
                        ? 'bg-white/[0.15] border-white/[0.2] text-white'
                        : 'bg-white/[0.05] hover:bg-white/[0.1] border-white/[0.08] text-zinc-300 hover:text-white'
                    }`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <ToolTip side="bottom" align="right">Edit contact</ToolTip>
                  </button>
                  <button
                    type="button"
                    aria-label="Close details"
                    onClick={() => toggleDetails(false)}
                    className="group relative apple-press w-7 h-7 rounded-full bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] flex items-center justify-center text-zinc-300 hover:text-white transition-colors"
                  >
                    <PanelRightClose className="w-3.5 h-3.5 hidden lg:block" />
                    <X className="w-3.5 h-3.5 lg:hidden" />
                    <ToolTip side="bottom" align="right">Close details</ToolTip>
                  </button>
                </div>
              </div>

              <div ref={detailsScrollRef} className="flex-1 overflow-y-auto no-scrollbar relative pb-3">
                {/* Apple Contacts Hero Profile */}
                <div className="px-2 pt-3.5 pb-2 space-y-2.5">
                  <div className="flex items-center gap-3 px-1">
                    <div className={`relative w-12 h-12 shrink-0 rounded-full border flex items-center justify-center text-sm font-semibold ${avatarTint(leadDetails.subscriber_id)}`}>
                      {initialsOf(leadDetails.username || leadDetails.first_name)}
                      <FaceImg url={leadDetails.profile_pic_url} />
                      <span className="absolute inset-0 origin-bottom-right scale-[1.3] pointer-events-none"><ChannelDot channel={channelOf(leadDetails)} /></span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[15px] leading-5 font-semibold tracking-[-0.02em] text-white truncate">
                        {displayName}
                      </div>
                      <div className="text-[12px] leading-4 text-zinc-400 truncate mt-0.5">
                        {CHANNEL_NAMES[channelOf(leadDetails)]}
                        {leadDetails.created_at_ms ? ` · First seen ${firstSeen(leadDetails.created_at_ms)}` : ''}
                      </div>
                    </div>
                  </div>

                  {editingContact ? (
                    <form onSubmit={saveContactEdit} className="bg-white/[0.04] border border-white/[0.07] rounded-2xl p-3 space-y-2">
                      <input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        placeholder="Full name"
                        className="w-full bg-[#1a1b20] border border-white/[0.1] rounded-xl px-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/25"
                      />
                      <input
                        type="email"
                        value={editEmail}
                        onChange={(e) => setEditEmail(e.target.value)}
                        placeholder="Email address"
                        className="w-full bg-[#1a1b20] border border-white/[0.1] rounded-xl px-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/25"
                      />
                      <input
                        value={editPhone}
                        onChange={(e) => setEditPhone(e.target.value)}
                        placeholder="Phone number"
                        className="w-full bg-[#1a1b20] border border-white/[0.1] rounded-xl px-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/25"
                      />
                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => setEditingContact(false)}
                          className="apple-press px-3 py-1 rounded-full text-[11px] text-zinc-300 hover:text-white bg-white/[0.06] hover:bg-white/[0.1]"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingContact}
                          className="apple-press px-3 py-1 rounded-full text-[11px] font-medium text-zinc-950 bg-white hover:bg-zinc-200 disabled:opacity-50"
                        >
                          {savingContact ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="bg-white/[0.035] border border-white/[0.06] rounded-2xl divide-y divide-white/[0.05] overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] text-xs">
                      <div className="px-3 py-2.5 flex items-center justify-between gap-2 text-zinc-300">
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
                              <a href={`mailto:${leadDetails.email}`} className="text-zinc-100 hover:underline truncate">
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
                            className="apple-press p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] shrink-0"
                          >
                            {copiedField === 'email' ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        )}
                      </div>

                      <div className="px-3 py-2.5 flex items-center justify-between gap-2 text-zinc-300">
                        <div className="flex items-center gap-2 min-w-0">
                          <Phone className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className={leadDetails.phone ? 'text-zinc-100 truncate' : 'text-zinc-500'}>
                            {leadDetails.phone || 'Not available'}
                          </span>
                        </div>
                        {leadDetails.phone && (
                          <button
                            type="button"
                            onClick={() => copyValue('phone', leadDetails.phone!)}
                            title="Copy phone"
                            className="apple-press p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] shrink-0"
                          >
                            {copiedField === 'phone' ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        )}
                      </div>

                      <div className="px-3 py-2.5 flex items-center justify-between gap-2 text-zinc-300 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <Hash className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className="text-zinc-400 truncate font-mono text-[11px]" title={leadDetails.subscriber_id}>
                            {leadDetails.subscriber_id}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => copyValue('subscriber_id', leadDetails.subscriber_id)}
                          title="Copy subscriber ID"
                          className="apple-press p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] shrink-0"
                        >
                          {copiedField === 'subscriber_id' ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      </div>

                      {leadDetails.location && <VisitorLocation place={leadDetails.location} />}

                      <div className="px-3 py-2.5 flex items-center gap-2 text-zinc-300 min-w-0">
                        <Monitor className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                        <span className="text-zinc-200 truncate">
                          {leadDetails.ip_address ||
                            (leadDetails.page_url
                              ? leadDetails.page_url.replace(/^https?:\/\//, '')
                              : leadDetails.channel === 'web'
                                ? 'Website widget'
                                : leadDetails.channel === 'email'
                                  ? 'Email'
                                  : leadDetails.channel === 'whatsapp'
                                    ? 'WhatsApp'
                                    : leadDetails.channel === 'telegram'
                                      ? 'Telegram'
                                    : 'Instagram DM')}
                        </span>
                      </div>

                      {leadDetails.user_agent && (
                        <div className="px-3 py-2.5 flex items-center gap-2 text-zinc-300 min-w-0">
                          <Smartphone className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className="text-zinc-400 truncate font-mono text-[11px]">
                            {leadDetails.user_agent}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <TicketCard
                  subscriberId={leadDetails.subscriber_id}
                  refreshToken={leadDetails}
                  defaultSubject={[...messages].reverse().find((m) => m.role === 'lead')?.text ?? ''}
                  onOpenChat={(id) => void openThread(id)}
                />
                {(leadDetails.linked_tickets?.length ?? 0) > 0 && (
                  <div className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl px-3.5 py-2.5 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                      <Link2 className="w-3.5 h-3.5 text-sky-400" /> Linked tickets
                    </div>
                    {leadDetails.linked_tickets!.map((t) => (
                      <div key={t.id} className="flex items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => void openThread(t.subscriber_id)}
                          title="Open the chat this ticket belongs to"
                          className="flex-1 min-w-0 text-left truncate text-zinc-200 hover:text-white"
                        >
                          <span className="text-zinc-500">#TKT-{t.id}</span> {t.subject}
                        </button>
                        <span className="shrink-0 text-[10.5px] capitalize text-zinc-500">{t.status}</span>
                        <button
                          type="button"
                          onClick={() => void unlinkTicket(t.id)}
                          aria-label={`Unlink ticket ${t.id}`}
                          title="Unlink"
                          className="shrink-0 text-zinc-500 hover:text-rose-400"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Activity stats: Meta channels (Instagram, WhatsApp). Live: the chat reloads on
                    every new message, so these counts follow without a page refresh. */}
                {leadDetails.activity && (leadDetails.channel === 'instagram' || leadDetails.channel === 'whatsapp' || leadDetails.channel === 'telegram') && (
                  <div
                    data-testid="activity-stats"
                    className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSection('activity')}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12.5px] font-medium tracking-[-0.01em] text-zinc-100 hover:bg-white/[0.03] transition-colors"
                    >
                      <span className="flex items-center gap-2">
                        <BarChart3 className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Activity stats</span>
                      </span>
                      <ChevronDown
                        className={`w-4 h-4 text-zinc-500 transition-transform duration-300 ease-(--pop) ${
                          openSections.activity ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                    <Fold open={openSections.activity}>
                      <div className="px-3 pb-3 grid grid-cols-6 gap-1.5">
                        {(
                          [
                            ['Total', leadDetails.activity.total, 'col-span-2'],
                            ['Received', leadDetails.activity.received, 'col-span-2'],
                            ['Sent', leadDetails.activity.sent, 'col-span-2'],
                            ['AI replies', leadDetails.activity.ai_replies, 'col-span-3'],
                            ['Human', leadDetails.activity.human, 'col-span-3'],
                          ] as const
                        ).map(([label, value, span]) => (
                          <div
                            key={label}
                            className={`${span} rounded-xl bg-white/[0.04] border border-white/[0.05] px-2 py-2 text-center`}
                          >
                            <div className="text-[15px] font-semibold tabular-nums text-white leading-tight">
                              {value.toLocaleString()}
                            </div>
                            <div className="text-[10.5px] text-zinc-400 mt-0.5">{label}</div>
                          </div>
                        ))}
                      </div>
                    </Fold>
                  </div>
                )}

                {/* Accordion 1: Actions */}
                <div
                  data-tour="actions-section"
                  className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                >
                  <button
                    type="button"
                    onClick={() => toggleSection('actions')}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12.5px] font-medium tracking-[-0.01em] text-zinc-100 hover:bg-white/[0.03] transition-colors"
                  >
                    <span>Actions</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform duration-300 ease-(--pop) ${
                        openSections.actions ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <Fold open={openSections.actions}>
                    <div className="border-t border-white/[0.05] divide-y divide-white/[0.05]">
                      {leadDetails.status === 'active' && leadDetails.bot_paused_until && (
                        <div className="px-3.5 py-2.5 bg-amber-500/[0.07] text-[11px] text-amber-200 space-y-1">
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
                        className="apple-press w-full flex items-center gap-2.5 px-3.5 py-2.5 text-xs text-zinc-200 hover:bg-white/[0.04]"
                      >
                        <span className="w-6 h-6 rounded-lg bg-sky-500/15 border border-sky-400/20 text-sky-400 flex items-center justify-center">
                          {copiedField === 'action-link' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Link2 className="w-3.5 h-3.5" />
                          )}
                        </span>
                        <span>{copiedField === 'action-link' ? 'Copied conversation link' : 'Copy conversation link'}</span>
                      </button>
                      <div className="flex items-center pr-2.5 hover:bg-white/[0.04] transition-colors">
                        <button
                          type="button"
                          onClick={() => openPicker('ticket')}
                          className="apple-press flex-1 min-w-0 flex items-start gap-2.5 px-3.5 py-2.5 text-left"
                        >
                          <span className="w-6 h-6 shrink-0 mt-0.5 rounded-lg bg-sky-500/15 border border-sky-400/20 text-sky-400 flex items-center justify-center">
                            <TicketGlyph className="w-3.5 h-3.5" />
                          </span>
                          <span className="min-w-0">
                            <span className="block text-xs text-zinc-200">Link to an existing ticket</span>
                            <span className="block text-[10.5px] text-zinc-500 leading-snug mt-0.5">
                              Group customers hitting the same issue under one ticket
                            </span>
                          </span>
                        </button>
                        <InfoTip text="Use when multiple customers report the same problem (like a payment outage). Linking adds this chat to that ticket without moving messages or notifying the customer. You can unlink with × anytime; closing the ticket does not automatically message linked customers." />
                      </div>
                      {!leadDetails.merged_into && (
                        <div className="flex items-center pr-2.5 hover:bg-white/[0.04] transition-colors">
                          <button
                            type="button"
                            onClick={() => openPicker('merge')}
                            className="apple-press flex-1 min-w-0 flex items-start gap-2.5 px-3.5 py-2.5 text-left"
                          >
                            <span className="w-6 h-6 shrink-0 mt-0.5 rounded-lg bg-violet-500/15 border border-violet-400/20 text-violet-300 flex items-center justify-center">
                              <GitMerge className="w-3.5 h-3.5" />
                            </span>
                            <span className="min-w-0">
                              <span className="block text-xs text-zinc-200">Merge into another chat</span>
                              <span className="block text-[10.5px] text-zinc-500 leading-snug mt-0.5">
                                Combine duplicate chats from the same person (can’t be undone)
                              </span>
                            </span>
                          </button>
                          <InfoTip text="Use only when the same person contacted you twice (e.g. phone and laptop). Moves this chat's messages, notes, tags and tickets into the main chat and closes this one. Can't be undone, and replies only go to the main chat's browser." />
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={downloadTranscript}
                        className="apple-press w-full flex items-center gap-2.5 px-3.5 py-2.5 text-xs text-zinc-200 hover:bg-white/[0.04]"
                      >
                        <span className="w-6 h-6 rounded-lg bg-white/[0.06] border border-white/[0.08] text-zinc-300 flex items-center justify-center">
                          <Download className="w-3.5 h-3.5" />
                        </span>
                        <span>Download transcript</span>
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
                        className="apple-press w-full flex items-center gap-2.5 px-3.5 py-2.5 text-xs text-zinc-200 hover:bg-white/[0.04]"
                      >
                        <span className="w-6 h-6 rounded-lg bg-orange-500/15 border border-orange-400/20 text-orange-400 flex items-center justify-center">
                          <Ban className="w-3.5 h-3.5" />
                        </span>
                        <span>{leadDetails.status === 'blocked' ? 'Unblock contact' : 'Block contact (spam)'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction('delete')}
                        className="apple-press w-full flex items-center gap-2.5 px-3.5 py-2.5 text-xs text-rose-300 hover:bg-rose-500/10"
                      >
                        <span className="w-6 h-6 rounded-lg bg-rose-500/15 border border-rose-400/20 text-rose-400 flex items-center justify-center">
                          <Trash2 className="w-3.5 h-3.5" />
                        </span>
                        <span>Delete conversation</span>
                      </button>
                    </div>
                  </Fold>
                </div>

                {/* Accordion 2: Information */}
                <div className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                  <button
                    type="button"
                    onClick={() => toggleSection('info')}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12.5px] font-medium tracking-[-0.01em] text-zinc-100 hover:bg-white/[0.03] transition-colors"
                  >
                    <span>Information</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform duration-300 ease-(--pop) ${
                        openSections.info ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <Fold open={openSections.info}>
                    <div className="border-t border-white/[0.05] divide-y divide-white/[0.04] px-3.5 text-xs">
                      <div className="py-2.5 flex items-center justify-between gap-2">
                        <span className="text-zinc-400">Inbox</span>
                        <span className="inline-flex items-center gap-1.5 text-zinc-100 font-medium">
                          {leadDetails.channel === 'web' ? (
                            <BotGlyph className="w-3.5 h-3.5 shrink-0" />
                          ) : leadDetails.channel === 'email' ? (
                            <Mail className="w-3.5 h-3.5 text-sky-400" />
                          ) : leadDetails.channel === 'whatsapp' ? (
                            <WhatsAppGlyph className="w-3.5 h-3.5" />
                          ) : leadDetails.channel === 'telegram' ? (
                            <TelegramGlyph className="w-3.5 h-3.5" />
                          ) : (
                            <InstagramGlyph className="w-3.5 h-3.5" />
                          )}
                          {leadDetails.channel === 'web' ? 'Website' : leadDetails.channel === 'email' ? 'Email' : leadDetails.channel === 'whatsapp' ? 'WhatsApp' : leadDetails.channel === 'telegram' ? 'Telegram' : 'Instagram'}
                        </span>
                      </div>
                      <div className="py-2.5 flex items-start justify-between gap-2">
                        <span className="text-zinc-400 shrink-0">Entry source</span>
                        <div className="text-right min-w-0">
                          <div className="text-zinc-100 font-medium truncate">
                            {leadDetails.entry_source?.label ||
                              (leadDetails.channel === 'web' ? 'Website widget' : leadDetails.channel === 'email' ? 'Email' : leadDetails.channel === 'whatsapp' ? 'WhatsApp' : leadDetails.channel === 'telegram' ? 'Telegram' : 'Instagram DM')}
                          </div>
                          {(leadDetails.entry_source?.utm_source ||
                            leadDetails.entry_source?.keyword ||
                            leadDetails.entry_source?.referrer) && (
                            <div className="text-[10.5px] text-zinc-500 truncate">
                              {[
                                leadDetails.entry_source.utm_source &&
                                  `utm: ${leadDetails.entry_source.utm_source}`,
                                leadDetails.entry_source.keyword &&
                                  `kw: ${leadDetails.entry_source.keyword}`,
                                leadDetails.entry_source.referrer &&
                                  leadDetails.entry_source.referrer.replace(/^https?:\/\//, ''),
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          )}
                        </div>
                      </div>
                      {teams.length > 0 && (
                        <div className="py-2 flex items-center justify-between gap-2">
                          <span className="text-zinc-400">Team</span>
                          <DarkSelect
                            ariaLabel="Chat team"
                            align="right"
                            className="min-w-[130px] max-w-[160px]"
                            value={leadDetails.team_id ? String(leadDetails.team_id) : ''}
                            onChange={(val) => void saveTeam(val ? Number(val) : null)}
                            options={[
                              { value: '', label: 'No team' },
                              ...teams.map((t) => ({ value: String(t.id), label: t.name, icon: <TeamIcon team={t} size="xs" /> })),
                            ]}
                          />
                        </div>
                      )}
                      <div className="py-2 flex items-center justify-between gap-2">
                        <span className="text-zinc-400">Assigned to</span>
                        <DarkSelect
                          ariaLabel="Assign conversation"
                          align="right"
                          className="min-w-[130px] max-w-[160px]"
                          value={leadDetails.assigned_to || ''}
                          onChange={(val) => void saveAssignedTo(val)}
                          options={[
                            { value: '', label: 'Unassigned' },
                            ...(leadDetails.assigned_to &&
                            !teamMembers.some((tm) => tm.username === leadDetails.assigned_to)
                              ? [{ value: leadDetails.assigned_to, label: leadDetails.assigned_to }]
                              : []),
                            ...teamMembers.map((tm) => ({
                              value: tm.username,
                              label: `${tm.display_name || tm.username}${tm.away ? ' (Away)' : ''}`,
                            })),
                          ]}
                        />
                      </div>
                      <div className="py-2 flex items-center justify-between gap-2">
                        <span className="text-zinc-400">Stage</span>
                        <DarkSelect
                          ariaLabel="Conversation stage"
                          align="right"
                          className="min-w-[120px] max-w-[150px]"
                          value={leadDetails.stage}
                          onChange={(val) => void saveStage(val)}
                          options={[
                            ...(!STAGE_OPTIONS.includes(leadDetails.stage)
                              ? [{ value: leadDetails.stage, label: leadDetails.stage }]
                              : []),
                            ...STAGE_OPTIONS.map((st) => ({
                              value: st,
                              label: st[0].toUpperCase() + st.slice(1),
                            })),
                          ]}
                        />
                      </div>
                      {chatFields.map((f) => (
                        <div key={`${leadDetails.subscriber_id}:${f.id}`} className="py-2">
                          <FieldInput
                            field={f}
                            value={leadDetails.fields?.[f.id]}
                            onSave={(v) => saveChatField(f.id, v)}
                          />
                        </div>
                      ))}
                      <div className="py-2.5 flex items-center justify-between gap-2">
                        <span className="text-zinc-400">Initiated at</span>
                        <span className="text-zinc-200 text-right">{formatFullDate(leadDetails.created_at_ms)}</span>
                      </div>
                      <div className="py-2.5 flex items-center justify-between gap-2">
                        <span className="text-zinc-400">First reply at</span>
                        <span className="text-zinc-200 text-right">{formatFullDate(leadDetails.first_reply_at)}</span>
                      </div>
                      <div className="py-2.5 flex items-center justify-between gap-2">
                        <span className="text-zinc-400">Last reply at</span>
                        <span className="text-zinc-200 text-right">{formatFullDate(leadDetails.last_reply_at)}</span>
                      </div>
                      <div className="py-2.5 flex items-center justify-between gap-2">
                        <span className="text-zinc-400">Resolved at</span>
                        <span className="text-zinc-200 text-right">{formatFullDate(leadDetails.closed_at)}</span>
                      </div>
                      {leadDetails.channel !== 'web' && leadDetails.channel !== 'whatsapp' && leadDetails.channel !== 'telegram' && (
                        <div className="py-2.5 flex items-center justify-between gap-2">
                          <span className="text-zinc-400 flex items-center gap-1">
                            <Clock className="w-3 h-3" /> 24h Window
                          </span>
                          <span className="text-zinc-200">{formatWindow(leadDetails.window_remaining_ms)}</span>
                        </div>
                      )}
                    </div>
                  </Fold>
                </div>

                {/* Accordion 3: Tags */}
                <div className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                  <button
                    type="button"
                    onClick={() => toggleSection('tags')}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12.5px] font-medium tracking-[-0.01em] text-zinc-100 hover:bg-white/[0.03] transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <Tag className="w-3.5 h-3.5 text-zinc-400" />
                      <span>Tags</span>
                      {leadDetails.tags.length > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-white/[0.08] text-[10px] text-zinc-300">
                          {leadDetails.tags.length}
                        </span>
                      )}
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform duration-300 ease-(--pop) ${
                        openSections.tags ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <Fold open={openSections.tags}>
                    <div className="border-t border-white/[0.05] px-3.5 py-3 space-y-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {leadDetails.tags.map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center gap-1 text-[11px] pl-2.5 pr-1.5 py-0.5 rounded-full bg-white/[0.07] border border-white/[0.09] text-zinc-100"
                          >
                            {tag}
                            <button
                              type="button"
                              onClick={() => void removeTag(tag)}
                              title={`Remove ${tag}`}
                              className="text-zinc-400 hover:text-white rounded-full p-0.5"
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
                          className="flex-1 min-w-0 bg-[#1a1b20] border border-white/[0.08] rounded-xl px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/25"
                        />
                        <button className="apple-press px-3 py-1 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.08] text-xs font-medium text-white shrink-0">
                          Add
                        </button>
                      </form>
                    </div>
                  </Fold>
                </div>

                {/* Accordion 3b: Shared attachments */}
                {(() => {
                  const seen = new Set<string>();
                  const sharedAttachments: { type: string; url: string; name?: string; created_at_ms: number }[] = [];
                  for (const m of messages) {
                    for (const att of getMessageAttachments(m)) {
                      if (!seen.has(att.url)) {
                        seen.add(att.url);
                        sharedAttachments.push({ ...att, created_at_ms: m.created_at_ms });
                      }
                    }
                  }
                  const imageAtts = sharedAttachments.filter((a) => a.type === 'image');
                  const fileAtts = sharedAttachments.filter((a) => a.type !== 'image');

                  return (
                    <div className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                      <button
                        type="button"
                        onClick={() => toggleSection('attachments')}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12.5px] font-medium tracking-[-0.01em] text-zinc-100 hover:bg-white/[0.03] transition-colors"
                      >
                        <span className="flex items-center gap-2">
                          <Paperclip className="w-3.5 h-3.5 text-zinc-400" />
                          <span>Shared attachments</span>
                          {sharedAttachments.length > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full bg-white/[0.08] text-[10px] text-zinc-300">
                              {sharedAttachments.length}
                            </span>
                          )}
                        </span>
                        <ChevronDown
                          className={`w-4 h-4 text-zinc-500 transition-transform duration-300 ease-(--pop) ${
                            openSections.attachments ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                      <Fold open={openSections.attachments}>
                        <div className="border-t border-white/[0.05] px-3.5 py-3 space-y-2.5">
                          {sharedAttachments.length === 0 ? (
                            <div className="py-2 text-center text-xs text-zinc-500">
                              No shared attachments
                            </div>
                          ) : (
                            <>
                              {imageAtts.length > 0 && (
                                <div className="grid grid-cols-2 gap-1.5">
                                  {imageAtts.map((att) => (
                                    <a
                                      key={att.url}
                                      href={att.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      title={`Shared ${formatFullDate(att.created_at_ms)}`}
                                      onClick={(e) => viewPhoto(e, att.url, att.name)}
                                      className="group relative aspect-square cursor-zoom-in rounded-xl overflow-hidden border border-white/[0.08] bg-[#18191d]"
                                    >
                                      <img
                                        src={att.url}
                                        alt={att.name || 'Shared image'}
                                        className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                                        loading="lazy"
                                      />
                                    </a>
                                  ))}
                                </div>
                              )}
                              {fileAtts.length > 0 && (
                                <div className="space-y-1.5">
                                  {fileAtts.map((att) => (
                                    <a
                                      key={att.url}
                                      href={att.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.07] text-xs text-zinc-200 transition-colors"
                                    >
                                      <span className="flex items-center gap-2 min-w-0">
                                        <FileText className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                                        <span className="truncate">
                                          {att.name || att.url.split('/').pop() || att.type}
                                        </span>
                                      </span>
                                      <ExternalLink className="w-3 h-3 text-zinc-500 shrink-0" />
                                    </a>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      </Fold>
                    </div>
                  );
                })()}

                {/* Accordion 4: Last visited pages */}
                <div className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                  <button
                    type="button"
                    onClick={() => toggleSection('pages')}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12.5px] font-medium tracking-[-0.01em] text-zinc-100 hover:bg-white/[0.03] transition-colors"
                  >
                    <span>Last visited pages</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform duration-300 ease-(--pop) ${
                        openSections.pages ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <Fold open={openSections.pages}>
                    <div className="border-t border-white/[0.05] px-3.5 py-3">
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
                        <div className="py-2 text-center text-xs text-zinc-500">No results found</div>
                      )}
                    </div>
                  </Fold>
                </div>

                {/* Accordion 5: Notes */}
                <div className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                  <button
                    type="button"
                    onClick={() => toggleSection('notes')}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12.5px] font-medium tracking-[-0.01em] text-zinc-100 hover:bg-white/[0.03] transition-colors"
                  >
                    <span>Notes</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform duration-300 ease-(--pop) ${
                        openSections.notes ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <Fold open={openSections.notes}>
                    <div className="border-t border-white/[0.05] px-3.5 py-3 space-y-2.5">
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => setAddingNote((v) => !v)}
                          className="apple-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.08] text-[11px] font-medium text-zinc-100 transition-colors"
                        >
                          <Plus className="w-3 h-3" /> New note
                        </button>
                      </div>

                      {addingNote && (
                        <form onSubmit={handleAddNote} className="space-y-2">
                          {pendingMacro && !isInternalNote && (
                    <div className="flex items-center justify-between gap-2 pb-1.5 mb-1 border-b border-emerald-400/15 text-[11px] text-emerald-200">
                      <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                        <Zap className="w-3 h-3 text-emerald-400 shrink-0" />
                        <span className="truncate">
                          On send: {formatMacroBadges(pendingMacro).join(' · ')}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setPendingMacro(null)}
                        aria-label="Clear macro actions"
                        className="text-emerald-300/70 hover:text-white shrink-0"
                      >
                        ×
                      </button>
                    </div>
                  )}
                  <textarea
                            rows={2}
                            autoFocus
                            value={noteText}
                            onChange={(e) => setNoteText(e.target.value)}
                            placeholder="Write an internal note (visitor never sees this)..."
                            className="w-full bg-[#1a1b20] border border-white/[0.1] rounded-xl p-2.5 text-xs text-white placeholder-zinc-500 resize-none focus:outline-none focus:border-white/25"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setAddingNote(false);
                                setNoteText('');
                              }}
                              className="apple-press px-3 py-1 rounded-full text-[11px] text-zinc-300 hover:text-white bg-white/[0.05]"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={!noteText.trim() || savingNote}
                              className="apple-press px-3 py-1 rounded-full text-[11px] font-medium text-zinc-950 bg-white hover:bg-zinc-200 disabled:opacity-50"
                            >
                              {savingNote ? 'Saving…' : 'Save note'}
                            </button>
                          </div>
                        </form>
                      )}

                      {(() => {
                        const visibleNotes = (leadDetails.notes ?? []).filter((n) => n.kind !== 'system');
                        return visibleNotes.length > 0 ? (
                        <div className="space-y-2">
                          {visibleNotes.map((n) => (
                            <div
                              key={n.id}
                              className="bg-white/[0.04] border border-white/[0.07] rounded-xl p-3 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="w-5 h-5 rounded-full bg-emerald-950 border border-emerald-700/40 text-[10px] font-semibold text-emerald-300 flex items-center justify-center shrink-0">
                                    {n.author.slice(0, 1).toUpperCase()}
                                  </span>
                                  <span className="text-[11px] text-zinc-400 truncate">
                                    <span className="font-medium text-zinc-200">{n.author}</span> · {formatRelative(n.created_at_ms)}
                                    {n.edited_at_ms ? ' · edited' : ''}
                                  </span>
                                </div>
                                <span className="flex items-center gap-2 shrink-0">
                                  {canEditNote(n) && editingNote?.id !== n.id && (
                                    <button
                                      type="button"
                                      onClick={() => setEditingNote({ id: n.id, text: n.text })}
                                      title="Edit note"
                                      aria-label="Edit note"
                                      className="text-zinc-500 hover:text-white transition-colors"
                                    >
                                      <Pencil className="w-3 h-3" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteNote(n.id)}
                                    title="Delete note"
                                    aria-label="Delete note"
                                    className="text-zinc-500 hover:text-rose-400 transition-colors"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </span>
                              </div>
                              {noteBody(n, 'plain') ?? (
                                <p className="text-xs text-zinc-200 whitespace-pre-wrap leading-relaxed">
                                  {n.text}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : (
                        !addingNote && (
                          <div className="py-2 text-center text-xs text-zinc-500">No notes yet</div>
                        )
                      );
                      })()}
                    </div>
                  </Fold>
                </div>

                {/* Accordion 6: Conversations */}
                <div className="mx-1.5 mb-2 bg-white/[0.035] border border-white/[0.06] rounded-2xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                  <button
                    type="button"
                    onClick={() => toggleSection('conversations')}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12.5px] font-medium tracking-[-0.01em] text-zinc-100 hover:bg-white/[0.03] transition-colors"
                  >
                    <span>Conversations</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform duration-300 ease-(--pop) ${
                        openSections.conversations ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <Fold open={openSections.conversations}>
                    <div className="border-t border-white/[0.05] px-3.5 py-3 space-y-2">
                      {threads
                        .filter(
                          (t) =>
                            t.subscriber_id === leadDetails.subscriber_id ||
                            (leadDetails.username && t.username === leadDetails.username) ||
                            (leadDetails.email && t.email === leadDetails.email)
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
                  </Fold>
                </div>
                <OverlayScrollbar scrollRef={detailsScrollRef} topInset={0} />
              </div>
            </div>
          </div>
        </>
      )}

      <PopUp
        open={picker !== null && Boolean(activeSubId)}
        onClose={() => !pickerBusy && setPicker(null)}
        label={picker === 'merge' ? 'Merge into another chat' : 'Link to a ticket'}
        className="w-full max-w-md max-h-full flex flex-col bg-[#141416] border border-[#262629] rounded-2xl shadow-2xl overflow-hidden"
        header={
            <div className="px-5 pt-1 md:pt-4 pb-3 space-y-1">
              <h2 className="flex items-center gap-2 text-[17px] md:text-[15px] font-semibold text-white">
                {picker === 'merge' ? (
                  <GitMerge className="w-4 h-4 text-violet-300" />
                ) : (
                  <TicketGlyph className="w-4 h-4 text-sky-400" />
                )}
                {picker === 'merge' ? 'Merge into another chat' : 'Link to an existing ticket'}
              </h2>
              <p className="text-[13px] md:text-[12px] text-zinc-400 leading-relaxed">
                {picker === 'merge'
                  ? 'This chat closes and its messages, notes, tags and tickets show in the chat you pick. The customer sees nothing new.'
                  : 'For when this customer has the same problem as an existing ticket (e.g. an outage). The ticket lists every linked chat.'}
              </p>
            </div>
        }
      >
            <div className="px-5 pb-2 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  autoFocus={!phone}
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  aria-label={picker === 'merge' ? 'Search chats by name, email or last message' : 'Search tickets by number, subject, name or email'}
                  className="w-full h-11 md:h-9 bg-white/[0.06] border border-transparent rounded-xl md:rounded-lg pl-8 pr-2.5 text-[16px] md:text-[13px] text-white placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#0a84ff]/40"
                />
                {!pickerQuery && (
                  <SearchHints
                    key={picker}
                    words={picker === 'merge' ? MERGE_HINTS : LINK_HINTS}
                    opensReady
                    className="left-[33px] text-[14px] md:text-[13px]"
                  />
                )}
              </div>
            </div>
            {pickerError && <div className="px-5 pb-2 text-[12px] text-rose-400">{pickerError}</div>}
            <div className="h-[max(7.5rem,calc(82dvh-22.5rem))] md:h-auto md:max-h-[320px] min-h-0 overflow-y-auto overscroll-contain no-scrollbar relative px-2 pb-3">
              {picker === 'merge'
                ? (() => {
                    const me = threads.find((t) => t.subscriber_id === activeSubId);
                    const same = (t: ThreadItem) =>
                      Boolean(
                        me &&
                          ((me.email && t.email && me.email.toLowerCase() === t.email.toLowerCase()) ||
                            ((me.username || me.first_name) &&
                              (t.username || t.first_name) === (me.username || me.first_name))),
                      );
                    const q = pickerQuery.trim().toLowerCase();
                    const rows = threads
                      .filter((t) => t.subscriber_id !== activeSubId && !t.merged_into)
                      .filter(
                        (t) =>
                          !q ||
                          [t.first_name, t.username, t.email, t.last_message]
                            .some((v) => (v || '').toLowerCase().includes(q)),
                      )
                      .sort((a, b) => Number(same(b)) - Number(same(a)))
                      .slice(0, 40);
                    if (rows.length === 0) {
                      return <div className="py-8 text-center text-[12px] text-zinc-500">No chats found.</div>;
                    }
                    return rows.map((t) => (
                      <button
                        key={t.subscriber_id}
                        type="button"
                        disabled={pickerBusy}
                        onClick={() => setMergeTarget(t)}
                        className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left hover:bg-white/[0.06] disabled:opacity-60 ${
                          mergeTarget?.subscriber_id === t.subscriber_id ? 'bg-violet-500/15 ring-1 ring-violet-400/40' : ''
                        }`}
                      >
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center gap-2 text-[13px] text-white">
                            <span className="truncate font-medium">{t.first_name || t.username || 'Visitor'}</span>
                            {same(t) && (
                              <span className="shrink-0 text-[10px] px-1.5 py-px rounded bg-violet-500/20 text-violet-200">
                                Same person?
                              </span>
                            )}
                          </span>
                          <span className="block text-[11.5px] text-zinc-500 truncate">{t.last_message || t.email || ''}</span>
                        </span>
                        <span className="shrink-0 text-[10.5px] capitalize text-zinc-500">{statusOf(t)}</span>
                      </button>
                    ));
                  })()
                : ticketHits === null
                  ? <div className="py-8 flex justify-center"><Loader2 className="w-4 h-4 animate-spin text-zinc-500" /></div>
                  : ticketHits.length === 0
                    ? <div className="py-8 text-center text-[12px] text-zinc-500">No open tickets found.</div>
                    : ticketHits.map((t) => {
                        const already = leadDetails?.linked_tickets?.some((x) => x.id === t.id);
                        return (
                          <button
                            key={t.id}
                            type="button"
                            disabled={pickerBusy || already}
                            onClick={() => void linkTicket(t.id)}
                            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left hover:bg-white/[0.06] disabled:opacity-50"
                          >
                            <span className="shrink-0 text-[11.5px] tabular-nums text-zinc-500">#TKT-{t.id}</span>
                            <span className="flex-1 min-w-0 truncate text-[13px] text-white">{t.subject}</span>
                            <span className="shrink-0 text-[10.5px] text-zinc-500">{already ? 'Linked' : t.status}</span>
                          </button>
                        );
                      })}
            <OverlayScrollbar />
            </div>
            {picker === 'merge' && leadDetails?.handed_over_by && (
              <p className="px-5 py-2.5 border-t border-white/[0.06] text-[12px] leading-relaxed text-amber-300">
                {leadDetails.handed_over_by.username === leadDetails.current_user
                  ? 'You handed this chat over. If you merge it, you can’t take it back.'
                  : `This chat was handed over from ${leadDetails.handed_over_by.name}. If you merge it, ${leadDetails.handed_over_by.name} can’t take it back.`}
              </p>
            )}
            <div className="px-5 py-3 border-t border-white/[0.06] flex flex-wrap md:flex-nowrap items-center justify-end gap-2">
              {picker === 'merge' && mergeTarget && (
                <span className="w-full md:w-auto md:mr-auto pb-1 md:pb-0 text-[13px] md:text-[11.5px] text-zinc-400 min-w-0 md:truncate">
                  Into <span className="text-white font-medium">{mergeTarget.first_name || mergeTarget.username || 'Visitor'}</span>. This can’t be undone.
                </span>
              )}
              <button
                type="button"
                onClick={() => setPicker(null)}
                disabled={pickerBusy}
                className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-full md:rounded-lg text-sm md:text-[12.5px] font-medium md:font-normal text-zinc-100 md:text-zinc-300 bg-white/[0.08] md:bg-transparent hover:bg-white/[0.09]"
              >
                Cancel
              </button>
              {picker === 'merge' && (
                <button
                  type="button"
                  onClick={() => mergeTarget && void mergeInto(mergeTarget.subscriber_id)}
                  disabled={pickerBusy || !mergeTarget}
                  className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-full md:rounded-lg text-sm md:text-[12.5px] font-medium bg-violet-500 hover:bg-violet-400 text-white disabled:opacity-40"
                >
                  {pickerBusy ? 'Merging…' : 'Merge'}
                </button>
              )}
            </div>
      </PopUp>

      {viewer && (
        <PhotoViewer
          images={viewer.images}
          index={viewer.index}
          onIndex={(i) => setViewer((cur) => (cur ? { ...cur, index: i } : cur))}
          onClose={() => setViewer(null)}
        />
      )}
      {shortcutsOpen && <ShortcutsHelp onClose={() => setShortcutsOpen(false)} />}

      <PopUp
        open={confirmAction !== null}
        onClose={() => !confirmBusy && setConfirmAction(null)}
        label={confirmAction === 'block' ? 'Block this contact?' : 'Delete conversation?'}
        className="w-full max-w-sm bg-[#141416] border border-[#262629] rounded-2xl p-5 shadow-2xl space-y-4"
        header={
          <div className="flex items-start gap-3 px-5 pb-3 md:p-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                confirmAction !== 'block'
                  ? 'bg-rose-950/70 border border-rose-900/60 text-rose-400'
                  : 'bg-amber-950/70 border border-amber-900/60 text-amber-400'
              }`}
            >
              {confirmAction !== 'block' ? <Trash2 className="w-4 h-4" /> : <Ban className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <h3 className="text-[17px] md:text-sm font-semibold text-white">
                {confirmAction === 'bulk_delete'
                  ? `Delete ${selectedSubs.length} conversation${selectedSubs.length === 1 ? '' : 's'}?`
                  : confirmAction === 'delete'
                    ? 'Delete conversation?'
                    : 'Block this contact?'}
              </h3>
              <p className="text-[13px] md:text-xs text-zinc-400 mt-1 leading-relaxed">
                {confirmAction !== 'block'
                  ? 'This permanently deletes the selected conversation(s), messages, photos, and files. This can’t be undone.'
                  : 'The bot and flows will stop replying, and their chats will move to Blocked.'}
              </p>
            </div>
          </div>
        }
      >
        <div className="flex items-center justify-end gap-2 px-5 pb-1 md:p-0 md:pt-1">
          <button
            type="button"
            disabled={confirmBusy}
            onClick={() => setConfirmAction(null)}
            className="flex-1 md:flex-none min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-full md:rounded-lg text-sm md:text-xs font-medium text-zinc-300 bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            autoFocus={!phone}
            disabled={confirmBusy}
            onClick={() => {
              if (confirmAction === 'bulk_delete') void bulkDeleteConversations();
              else if (confirmAction === 'delete') void deleteConversation();
              else if (confirmAction === 'block') void setBlocked(true);
            }}
            className={`flex-1 md:flex-none min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-full md:rounded-lg text-sm md:text-xs font-semibold text-white disabled:opacity-50 ${
              confirmAction !== 'block' ? 'bg-rose-600 hover:bg-rose-500' : 'bg-amber-600 hover:bg-amber-500'
            }`}
          >
            {confirmAction !== 'block'
              ? confirmBusy ? 'Deleting…' : 'Delete'
              : confirmBusy ? 'Blocking…' : 'Block'}
          </button>
        </div>
      </PopUp>
    </div>
  );
}

/** Where a chat came from: the website chatbot, Instagram, or (soon) WhatsApp. */
function BotGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <circle cx="32" cy="11" r="4.5" fill="#34d399" />
      <rect x="30.5" y="14" width="3" height="8" rx="1.5" fill="#34d399" />
      <rect x="12" y="22" width="40" height="30" rx="10" fill="none" stroke="#34d399" strokeWidth="4.5" />
      <rect x="22" y="31" width="6.5" height="11" rx="3.25" fill="#34d399" />
      <rect x="35.5" y="31" width="6.5" height="11" rx="3.25" fill="#34d399" />
      <rect x="5" y="32" width="4" height="11" rx="2" fill="#34d399" />
      <rect x="55" y="32" width="4" height="11" rx="2" fill="#34d399" />
    </svg>
  );
}

/** Small channel mark on the corner of a contact's avatar. */
/** A Details card's body that slides open and shut exactly like the Knowledge page's Q&A list:
 * height + fade on one 300 ms iOS curve, both ways, starting on the frame you click. The body is
 * added the first time the card opens and then stays, so later opens and closes start at once. */
function Fold({
  open,
  children,
  follow = true,
}: {
  open: boolean;
  children: ReactNode;
  /** Scroll the panel to show the whole card as it opens (off for the left column's groups). */
  follow?: boolean;
}) {
  const [everOpened, setEverOpened] = useState(open);
  const [shown, setShown] = useState(open);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  // Before the browser paints: first add the body folded, then (after the browser has noted the
  // folded height) switch to open, so the very first open animates too, with no frame of delay.
  useLayoutEffect(() => {
    if (open && !everOpened) {
      setEverOpened(true);
      return;
    }
    if (open !== shown) {
      void wrapRef.current?.offsetHeight;
      setShown(open);
    }
  }, [open, everOpened, shown]);
  // Only a card you open yourself scrolls into view; ones already open when the chat loads don't.
  const firstRun = useRef(true);
  const [clicked, setClicked] = useState(false);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    setClicked(open);
  }, [open]);
  // As it opens, scroll the Details panel just enough to show the whole card.
  useKeepInView(follow && open && clicked, cardRef);
  if (!everOpened) return null;
  return (
    <div
      ref={(el) => {
        wrapRef.current = el;
        cardRef.current = el?.parentElement ?? null;
      }}
      aria-hidden={!open}
      style={{ transitionTimingFunction: 'var(--fold)' }}
      className={`grid transition-[grid-template-rows,opacity] duration-300 motion-reduce:transition-none ${
        shown ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
      }`}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

/** A group title in the Inbox's left column that folds the group open or closed. */
function FoldTitle({
  label,
  open,
  onToggle,
  summary,
  info,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  /** What's picked inside the group, shown while it's folded so the filter is never hidden. */
  summary?: string;
  /** Explained by an "i" right after the title. */
  info?: string;
}) {
  // Like the macOS sidebar: the fold arrow shows on hover, or while folded.
  const arrow = (
    <ChevronDown
      className={`w-3 h-3 shrink-0 transition-all duration-150 ${
        open ? 'opacity-0 group-hover/fold:opacity-100' : '-rotate-90 opacity-100'
      }`}
    />
  );
  const title = (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="group/fold flex items-center gap-1 min-w-0 pl-1 text-[11.5px] font-semibold text-zinc-500 hover:text-zinc-300 transition-colors"
    >
      <span className="shrink-0">{label}</span>
      {summary && <span className="truncate font-medium text-sky-300/90">· {summary}</span>}
      {!info && arrow}
    </button>
  );
  if (!info) return title;
  return (
    <span className="group/fold flex items-center gap-0.5 min-w-0 text-zinc-500 [&_button>svg]:w-3.5 [&_button>svg]:h-3.5">
      {title}
      <InfoTip text={info} />
      <span aria-hidden onClick={onToggle} className="cursor-pointer p-0.5">
        {arrow}
      </span>
    </span>
  );
}

const AVATAR_TINTS = [
  'bg-emerald-950 border-emerald-800/60 text-emerald-300',
  'bg-sky-950 border-sky-800/60 text-sky-300',
  'bg-violet-950 border-violet-800/60 text-violet-300',
  'bg-amber-950 border-amber-800/60 text-amber-300',
  'bg-rose-950 border-rose-800/60 text-rose-300',
  'bg-teal-950 border-teal-800/60 text-teal-300',
  'bg-indigo-950 border-indigo-800/60 text-indigo-300',
  'bg-orange-950 border-orange-800/60 text-orange-300',
];
const TAG_DOTS = ['bg-emerald-400', 'bg-sky-400', 'bg-violet-400', 'bg-amber-400', 'bg-rose-400', 'bg-teal-400', 'bg-fuchsia-400'];

function hashOf(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

/** Each person keeps the same avatar colour, so faces in the list are easy to tell apart. */
export function avatarTint(subscriberId: string): string {
  return AVATAR_TINTS[hashOf(subscriberId) % AVATAR_TINTS.length];
}

export function tagDot(tag: string): string {
  return TAG_DOTS[hashOf(tag.toLowerCase()) % TAG_DOTS.length];
}

function FaceImg({ url }: { url?: string | null }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  if (!url || broken) return null;
  return (
    <img
      src={smallPhoto(url)}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="absolute inset-0 w-full h-full rounded-full object-cover"
    />
  );
}

/** Tapping the red "!" (or the clock of a reply that waits for the network), like WhatsApp. */
function ReplySheet({
  reply,
  onClose,
  onRetry,
  onEdit,
  onDelete,
}: {
  reply: OutgoingReply | null;
  onClose: () => void;
  onRetry: (reply: OutgoingReply) => void;
  onEdit: (reply: OutgoingReply) => void;
  onDelete: (reply: OutgoingReply) => void;
}) {
  const open = reply !== null;
  const firstRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  const phone = usePhone();
  // Keep the words while the sheet slides away.
  const last = useRef(reply);
  if (reply) last.current = reply;
  const shown = reply ?? (phone ? last.current : null);
  if (!shown) return null;
  const failed = shown.status === 'failed';
  const choices: [string, string, (r: OutgoingReply) => void][] = [
    ...(failed && !shown.final ? [['Try again', 'text-sky-400', onRetry] as [string, string, typeof onRetry]] : []),
    ...(shown.media || shown.article ? [] : [['Edit', 'text-sky-400', onEdit] as [string, string, typeof onEdit]]),
    ['Delete', 'text-red-400', onDelete],
    ['Cancel', 'text-zinc-300', () => undefined],
  ];
  const heading = failed ? 'Message not sent' : 'Waiting for the network';
  const why = failed ? shown.error : 'It sends by itself as soon as you are back online.';
  if (phone) {
    const rows = choices.map(([label, tone, act]) => (
      <button
        key={label}
        type="button"
        onClick={() => {
          onClose();
          act(shown);
        }}
        className={`w-full min-h-[48px] text-[16px] active:bg-white/[0.08] ${tone}`}
      >
        {label}
      </button>
    ));
    const cancel = rows.pop();
    return (
      <MobileBottomSheet
        open={open}
        onClose={onClose}
        label={heading}
        header={
          <div className="px-5 pb-2 text-center">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-white">{heading}</h2>
            <p className="text-[13px] leading-snug text-zinc-400 mt-1">{why}</p>
          </div>
        }
      >
        <div className="px-2 pb-1 space-y-2">
          <SheetGroup>{rows}</SheetGroup>
          <SheetGroup>{cancel}</SheetGroup>
        </div>
      </MobileBottomSheet>
    );
  }
  return createPortal(
    <div
      onClick={onClose}
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-[3px] flex items-center justify-center p-4 apple-backdrop"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="reply-sheet-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[17rem] rounded-2xl bg-[#232327] border border-white/[0.08] shadow-[0_24px_60px_rgba(0,0,0,0.5)] text-center overflow-hidden apple-enter"
      >
        <div className="px-5 pt-5 pb-4">
          <h2 id="reply-sheet-title" className="text-[15px] font-semibold tracking-[-0.01em] text-white">
            {heading}
          </h2>
          <p className="text-[13px] leading-snug text-zinc-400 mt-1.5">
            {why}
          </p>
        </div>
        {choices.map(([label, tone, act], i) => (
          <button
            key={label}
            ref={i === 0 ? firstRef : undefined}
            type="button"
            onClick={() => {
              onClose();
              act(shown);
            }}
            className={`w-full h-11 border-t border-white/[0.08] text-[15px] ${i === 0 ? 'font-semibold' : ''} ${tone} hover:bg-white/[0.06] focus:outline-none focus-visible:bg-white/[0.08]`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}

/**
 * WhatsApp-style ticks before a chat's preview when the bot or the team spoke last:
 * one grey tick = sent, two grey = reached them (their page or phone), two blue = they saw it.
 * Email (with tracking on) counts an open or a link click as read; a bounce shows a red warning.
 */
function ReplyTicks({
  thread: t,
}: {
  thread: Pick<
    ThreadItem,
    | 'channel'
    | 'last_message_at'
    | 'last_message_role'
    | 'visitor_seen_at_ms'
    | 'visitor_delivered_at_ms'
    | 'email_clicked_at_ms'
    | 'email_bounce'
  >;
}) {
  const at = t.last_message_at || 0;
  const bounce = t.email_bounce;
  if (at && bounce && bounce.at_ms >= at) {
    const label = `Not delivered${bounce.to ? ` to ${bounce.to}` : ''} · ${bounce.reason}`;
    return (
      <span title={label} aria-label={label} className="shrink-0 inline-flex text-red-400">
        <AlertTriangle className="w-3.5 h-3.5" strokeWidth={2} />
      </span>
    );
  }
  const state =
    at && (t.visitor_seen_at_ms || 0) >= at
      ? 'read'
      : at && (t.visitor_delivered_at_ms || 0) >= at
        ? 'delivered'
        : 'sent';
  const who = t.last_message_role === 'bot' ? 'Bot replied' : 'Your team replied';
  const email = t.channel === 'email';
  const seenWord = email ? ((t.email_clicked_at_ms || 0) >= at ? 'Clicked a link' : 'Opened') : 'Seen';
  const label = `${who} · ${state === 'read' ? seenWord : state === 'delivered' ? 'Delivered' : 'Sent'}`;
  return (
    <span
      title={label}
      aria-label={label}
      className={`shrink-0 inline-flex transition-colors duration-300 ${state === 'read' ? 'text-[#53bdeb]' : 'text-[#8696a0]'}`}
    >
      {/* Thin, slanted ticks; the second one tucks behind the first. */}
      <svg viewBox="0 0 16 11" className="w-4 h-[11px]" fill="none" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {state === 'sent' ? (
          <path d="M2.5 5.9 5.4 8.8 11.6 1.6" />
        ) : (
          <>
            <path d="M0.9 5.9 3.8 8.8 10 1.6" />
            <path d="M7.1 8.1 7.8 8.8 14 1.6" />
          </>
        )}
      </svg>
    </span>
  );
}

function ListAvatar({ url, initials, tint }: { url?: string | null; initials: string; tint: string }) {
  const [broken, setBroken] = useState(false);
  if (url && !broken) {
    return (
      <img
        src={url}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="w-9 h-9 rounded-full object-cover border border-white/[0.08]"
      />
    );
  }
  return (
    <div className={`w-9 h-9 rounded-full border flex items-center justify-center text-xs font-semibold ${tint}`}>
      {initials}
    </div>
  );
}

/** A small text label that appears above a toolbar icon on hover or keyboard focus. */
/** An email address row (Cc or Bcc): chips plus a box to type more, like Gmail. */
function RecipientRow({
  label,
  hint,
  list,
  input,
  onInput,
  onAdd,
  onRemove,
  autoFocus,
  wide,
  className,
  onClose,
}: {
  label: string;
  hint: string;
  list: string[];
  input: string;
  onInput: (v: string) => void;
  onAdd: () => void;
  onRemove: (addr: string) => void;
  autoFocus: boolean;
  wide: boolean;
  className: string;
  onClose: () => void;
}) {
  return (
    <div className={`${className} flex-wrap`}>
      <span className={`${wide ? 'w-14' : ''} shrink-0 text-zinc-500 font-medium`} title={hint}>
        {label}
      </span>
      {list.map((addr) => (
        <span key={addr} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-white/[0.07] text-zinc-200">
          {addr}
          <button
            type="button"
            onClick={() => onRemove(addr)}
            aria-label={`Remove ${addr} from ${label}`}
            className="w-4 h-4 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.1] flex items-center justify-center"
          >
            ×
          </button>
        </span>
      ))}
      {list.length < 10 && (
        <input
          value={input}
          autoFocus={autoFocus}
          aria-label={`${label} email addresses`}
          onChange={(e) => onInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',' || e.key === 'Tab') {
              if (input.trim()) {
                e.preventDefault();
                onAdd();
              }
            } else if (e.key === 'Backspace' && !input) {
              if (list.length) onRemove(list[list.length - 1]);
              else onClose();
            } else if (e.key === 'Escape' && !input && !list.length) {
              e.preventDefault();
              onClose();
            }
          }}
          onBlur={() => input.trim() && onAdd()}
          placeholder={list.length ? 'Add…' : 'Add an email address, then Enter'}
          className="flex-1 min-w-[140px] bg-transparent text-zinc-200 placeholder-zinc-500 focus:outline-none py-0.5"
        />
      )}
      {!list.length && (
        <button
          type="button"
          onClick={onClose}
          aria-label={`Hide ${label}`}
          title={`Hide ${label}`}
          className="ml-auto w-6 h-6 rounded-md text-zinc-500 hover:text-white hover:bg-white/[0.08] flex items-center justify-center shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

const SCHED_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SCHED_MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function ScheduleSendPopover({
  open,
  busy,
  error,
  onSchedule,
}: {
  open: boolean;
  busy: boolean;
  error: string;
  onSchedule: (atMs: number) => void;
}) {
  const defaultAt = useMemo(() => new Date(dayAt(1, 9)), []);
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const [customMode, setCustomMode] = useState(false);
  const [navDir, setNavDir] = useState<'none' | 'push' | 'pop'>('none');
  const [viewYear, setViewYear] = useState(defaultAt.getFullYear());
  const [viewMonth, setViewMonth] = useState(defaultAt.getMonth());
  const [selYear, setSelYear] = useState(defaultAt.getFullYear());
  const [selMonth, setSelMonth] = useState(defaultAt.getMonth());
  const [selDay, setSelDay] = useState(defaultAt.getDate());
  const [hour12, setHour12] = useState(9);
  const [minute, setMinute] = useState(0);
  const [ampm, setAmpm] = useState<'AM' | 'PM'>('AM');
  const [timePick, setTimePick] = useState<'hour' | 'min' | null>(null);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) return;
    setClosing(true);
    const t = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
      setCustomMode(false);
      setTimePick(null);
      setNavDir('none');
    }, 150);
    return () => window.clearTimeout(t);
  }, [open, mounted]);

  if (!mounted) return null;

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const totalDays = new Date(viewYear, viewMonth + 1, 0).getDate();
  const cells: (number | null)[] = Array.from({ length: firstDay }, () => null);
  for (let d = 1; d <= totalDays; d++) cells.push(d);

  const stepMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const hour24 = ampm === 'AM' ? (hour12 === 12 ? 0 : hour12) : hour12 === 12 ? 12 : hour12 + 12;
  const chosenMs = new Date(selYear, selMonth, selDay, hour24, minute, 0, 0).getTime();
  const isPastTime = chosenMs <= Date.now() + 30_000;
  const pad = (n: number) => String(n).padStart(2, '0');

  return (
    <div
      role="dialog"
      aria-label="Schedule send"
      className={`ios-date-popover ${closing ? 'ios-popover-exit' : 'ios-popover-enter'} absolute bottom-full right-0 mb-2 z-30 w-[288px] rounded-[22px] border border-[#262629] bg-[#141416]/95 backdrop-blur-2xl shadow-[0_22px_54px_rgba(0,0,0,0.68),inset_0_1px_0_rgba(255,255,255,0.06)] p-2.5 text-[12.5px]`}
    >
      {!customMode ? (
        <div className={`space-y-0.5 ${navDir === 'pop' ? 'ios-view-pop' : ''}`}>
          <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-semibold tracking-wide text-zinc-500">
            Schedule send
          </div>
          {[
            { label: 'Tomorrow morning', at: dayAt(1, 8) },
            { label: 'Tomorrow afternoon', at: dayAt(1, 13) },
            { label: 'Monday morning', at: nextMondayAt(8) },
          ].map((o) => (
            <button
              key={o.label}
              type="button"
              disabled={busy}
              onClick={() => onSchedule(o.at)}
              className="ios-sched-row w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[12px] text-left text-zinc-100 hover:bg-white/[0.07] disabled:opacity-50 transition-colors"
            >
              <span className="font-medium">{o.label}</span>
              <span className="text-[11px] text-zinc-500">{scheduleLabel(o.at)}</span>
            </button>
          ))}
          <div className="pt-1.5 mt-1 border-t border-[#262629] ios-date-footer">
            <button
              type="button"
              onClick={() => {
                setNavDir('push');
                setCustomMode(true);
              }}
              className="ios-sched-row w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[12px] text-left text-[#0a84ff] font-medium hover:bg-white/[0.07] transition-colors"
            >
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock className="w-3.5 h-3.5" />
                <span>Pick date & time</span>
              </span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {error && <p className="px-2.5 pt-1 text-[11px] text-rose-400">{error}</p>}
        </div>
      ) : (
        <div className={`p-1 space-y-2.5 ${navDir === 'push' ? 'ios-view-push' : ''}`}>
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                setNavDir('pop');
                setCustomMode(false);
                setTimePick(null);
              }}
              className="inline-flex items-center gap-0.5 text-[12.5px] font-medium text-[#0a84ff] hover:opacity-80 transition-opacity"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
            <span className="ios-date-heading text-[13px] font-semibold tracking-[-0.015em] text-white">
              {SCHED_MONTHS[viewMonth]} {viewYear}
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                aria-label="Previous month"
                onClick={() => stepMonth(-1)}
                className="ios-date-nav w-6 h-6 rounded-full flex items-center justify-center text-[#0a84ff] hover:bg-white/[0.08]"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="Next month"
                onClick={() => stepMonth(1)}
                className="ios-date-nav w-6 h-6 rounded-full flex items-center justify-center text-[#0a84ff] hover:bg-white/[0.08]"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-y-0.5 text-center">
            {['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].map((w) => (
              <span key={w} className="text-[9.5px] font-semibold tracking-wider text-zinc-500 pb-1">
                {w}
              </span>
            ))}
            {cells.map((d, idx) => {
              if (d === null) return <span key={`e-${idx}`} />;
              const cellMs = new Date(viewYear, viewMonth, d).getTime();
              const disabled = cellMs < todayStart;
              const isSelected = selYear === viewYear && selMonth === viewMonth && selDay === d;
              const isToday = cellMs === todayStart;
              return (
                <button
                  key={d}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setSelYear(viewYear);
                    setSelMonth(viewMonth);
                    setSelDay(d);
                  }}
                  className={`mx-auto w-8 h-8 rounded-full text-[13px] tabular-nums transition-colors ${
                    disabled
                      ? 'text-zinc-600/50 cursor-not-allowed'
                      : isSelected
                        ? 'bg-[#0a84ff]/20 text-[#0a84ff] font-semibold'
                        : isToday
                          ? 'text-[#0a84ff] font-medium hover:bg-[#0a84ff]/12'
                          : 'ios-date-cell text-zinc-100 hover:bg-white/[0.08]'
                  }`}
                >
                  {d}
                </button>
              );
            })}
          </div>

          {/* Inline iOS-style Time selector */}
          <div className="ios-date-footer relative pt-2.5 border-t border-[#262629] flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-zinc-400">Time</span>
            <div className="flex items-center gap-1.5">
              <div className="ios-date-seg inline-flex items-center rounded-[10px] bg-[#1c1c1f] border border-[#262629] p-0.5 text-[13px] font-medium tabular-nums">
                <button
                  type="button"
                  aria-label="Pick hour"
                  onClick={() => setTimePick((cur) => (cur === 'hour' ? null : 'hour'))}
                  className={`px-2 py-0.5 rounded-[8px] transition-colors ${
                    timePick === 'hour' ? 'bg-[#0a84ff]/20 text-[#0a84ff]' : 'ios-date-cell text-white hover:bg-white/[0.08]'
                  }`}
                >
                  {pad(hour12)}
                </button>
                <span className="text-zinc-500 px-0.5">:</span>
                <button
                  type="button"
                  aria-label="Pick minute"
                  onClick={() => setTimePick((cur) => (cur === 'min' ? null : 'min'))}
                  className={`px-2 py-0.5 rounded-[8px] transition-colors ${
                    timePick === 'min' ? 'bg-[#0a84ff]/20 text-[#0a84ff]' : 'ios-date-cell text-white hover:bg-white/[0.08]'
                  }`}
                >
                  {pad(minute)}
                </button>
              </div>
              <div className="ios-date-seg relative grid grid-cols-2 rounded-[10px] bg-[#1c1c1f] border border-[#262629] p-0.5">
                <SlidingPill activeKey={ampm} className="ios-date-seg-active !rounded-[8px] bg-[#323236] shadow-sm" />
                {(['AM', 'PM'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setAmpm(p)}
                    data-active={ampm === p}
                    className={`relative z-10 px-2 py-0.5 rounded-[8px] text-[11px] font-semibold transition-colors duration-200 ${
                      ampm === p ? 'ios-date-seg-on text-white' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
            {timePick && (
              <div className="ios-date-popover ios-popover-enter absolute bottom-full right-0 mb-2 z-40 w-[196px] rounded-[16px] border border-[#262629] bg-[#18181b]/95 backdrop-blur-2xl shadow-2xl p-2 grid grid-cols-4 gap-1">
                {(timePick === 'hour'
                  ? [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
                  : [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]
                ).map((val) => {
                  const active = timePick === 'hour' ? hour12 === val : minute === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        if (timePick === 'hour') setHour12(val);
                        else setMinute(val);
                        setTimePick(null);
                      }}
                      className={`py-1.5 rounded-[9px] text-[12px] font-medium tabular-nums transition-colors ${
                        active
                          ? 'bg-[#0a84ff] text-white font-semibold'
                          : 'ios-date-cell-box bg-[#222225] text-zinc-200 hover:bg-[#2c2c30]'
                      }`}
                    >
                      {pad(val)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={busy || isPastTime}
            onClick={() => onSchedule(chosenMs)}
            className="apple-press w-full py-2 rounded-[12px] bg-[#0a84ff] hover:bg-[#007aff] text-white text-[12.5px] font-semibold transition-colors disabled:opacity-40 flex items-center justify-center gap-1.5"
          >
            {busy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : isPastTime ? (
              'Pick a future time'
            ) : (
              `Schedule · ${selDay} ${SCHED_MONTHS_SHORT[selMonth]}, ${hour12}:${pad(minute)} ${ampm}`
            )}
          </button>
          {error && <p className="text-[11px] text-rose-400">{error}</p>}
        </div>
      )}
    </div>
  );
}

function ToolTip({
  children,
  align = 'center',
  side = 'top',
}: {
  children: ReactNode;
  align?: 'center' | 'left' | 'right';
  side?: 'top' | 'bottom';
}) {
  return (
    <span
      role="tooltip"
      className={`pointer-events-none absolute z-50 whitespace-nowrap rounded-lg bg-[#2a2a2e] border border-white/[0.1] px-2 py-1 text-[11px] font-medium text-zinc-100 shadow-lg opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-hover:delay-100 group-focus-visible:opacity-100 ${
        side === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'
      } ${align === 'right' ? 'right-0' : align === 'left' ? 'left-0' : 'left-1/2 -translate-x-1/2'}`}
    >
      {children}
    </span>
  );
}

interface ViewerImage {
  url: string;
  name?: string;
  at?: number;
}

/** A photo shown big inside the Inbox, with arrows through the chat's other photos. */
function PhotoViewer({
  images,
  index,
  onIndex,
  onClose,
}: {
  images: ViewerImage[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const img = images[index];
  const many = images.length > 1;
  const indexRef = useRef(index);
  indexRef.current = index;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight' && indexRef.current < images.length - 1) {
        e.preventDefault();
        onIndex(indexRef.current + 1);
      } else if (e.key === 'ArrowLeft' && indexRef.current > 0) {
        e.preventDefault();
        onIndex(indexRef.current - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [images.length, onClose, onIndex]);
  if (!img) return null;
  const btn =
    'w-9 h-9 rounded-full flex items-center justify-center text-zinc-200 bg-white/[0.08] hover:bg-white/[0.16] transition-colors';
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Photo viewer"
      onClick={onClose}
      className="fixed inset-0 z-[90] flex flex-col bg-black/90 backdrop-blur-sm"
    >
      <div onClick={(e) => e.stopPropagation()} className="flex items-center gap-3 px-4 py-3 text-zinc-300">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-white truncate">{img.name || 'Photo'}</div>
          {img.at ? <div className="text-[11px] text-zinc-400">{formatFullDate(img.at)}</div> : null}
        </div>
        {many && <span className="text-[12px] tabular-nums text-zinc-400">{index + 1} / {images.length}</span>}
        <a href={img.url} target="_blank" rel="noreferrer" className={btn} title="Open in a new tab" aria-label="Open in a new tab">
          <ExternalLink className="w-4 h-4" />
        </a>
        <a href={img.url} download={img.name || true} className={btn} title="Download" aria-label="Download">
          <Download className="w-4 h-4" />
        </a>
        <button type="button" onClick={onClose} className={btn} title="Close (Esc)" aria-label="Close">
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="relative flex-1 min-h-0 flex items-center justify-center px-14 pb-8">
        {many && index > 0 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onIndex(index - 1);
            }}
            className={`${btn} absolute left-3`}
            aria-label="Previous photo"
            title="Previous (←)"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}
        <img
          key={img.url}
          src={img.url}
          alt={img.name || 'Photo'}
          onClick={(e) => e.stopPropagation()}
          className="max-w-full max-h-full object-contain rounded-lg shadow-2xl"
        />
        {many && index < images.length - 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onIndex(index + 1);
            }}
            className={`${btn} absolute right-3`}
            aria-label="Next photo"
            title="Next (→)"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

const SHORTCUTS: [string, string][] = [
  ['J / K', 'Next / previous chat'],
  ['R', 'Reply to the customer'],
  ['N', 'Write an internal note'],
  ['Esc', 'Leave the reply box'],
  ['A', 'Assign the chat to me'],
  ['P', 'Mark / unmark priority'],
  ['C', 'Close the chat'],
  ['O', 'Reopen the chat'],
  ['S', 'Open the snooze menu'],
  ['/', 'Search chats'],
  [QUICK_KEYS, 'Go to any page or customer'],
  ['?', 'Show this list'],
];

function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div
      role="dialog"
      aria-label="Keyboard shortcuts"
      onClick={onClose}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm bg-[#141416] border border-[#262629] rounded-2xl p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-white">
            <Keyboard className="w-4 h-4 text-sky-400" /> Keyboard shortcuts
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-zinc-500 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
        <ul className="space-y-1.5">
          {SHORTCUTS.map(([keys, what]) => (
            <li key={keys} className="flex items-center justify-between gap-3 text-[13px] text-zinc-300">
              <span>{what}</span>
              <span className="flex gap-1">
                {keys.split(' / ').map((k) => (
                  <kbd
                    key={k}
                    className="min-w-[24px] px-1.5 py-0.5 rounded-md border border-white/[0.12] bg-white/[0.06] text-center text-[11.5px] font-medium text-zinc-100"
                  >
                    {k}
                  </kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[11.5px] text-zinc-500">Shortcuts work when you're not typing in a box.</p>
      </div>
    </div>,
    document.body,
  );
}

/** Icon-only toolbar button with a hover label (the label is also its accessible name). */
function ToolBtn({
  hideTip = false,
  label,
  onClick,
  children,
  active = false,
  disabled = false,
  tone = 'plain',
  align = 'center',
  tour,
  deskOnly = false,
}: {
  tour?: string;
  /** On phones it is in the reply box's menu instead. */
  deskOnly?: boolean;
  /** No hover label (e.g. while its own panel is open above it). */
  hideTip?: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
  active?: boolean;
  disabled?: boolean;
  tone?: 'plain' | 'violet' | 'amber';
  align?: 'center' | 'left' | 'right';
}) {
  const idle = tone === 'violet' ? 'text-violet-300 hover:text-violet-100' : 'text-zinc-400 hover:text-white';
  const on =
    tone === 'amber'
      ? 'bg-amber-500/20 text-amber-200'
      : tone === 'violet'
        ? 'bg-violet-500/20 text-violet-100'
        : 'bg-white/[0.12] text-white';
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active || undefined}
      disabled={disabled}
      onClick={onClick}
      data-tour={tour}
      className={`${deskOnly ? 'max-md:hidden' : ''} group relative apple-press h-8 min-w-8 px-1.5 sm:px-2 rounded-full inline-flex items-center justify-center gap-1 shrink-0 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
        active ? on : `${idle} hover:bg-white/[0.08]`
      }`}
    >
      {children}
      {!hideTip && <ToolTip align={align}>{label}</ToolTip>}
    </button>
  );
}
