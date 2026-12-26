import { Component, Fragment, Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type MouseEvent as ReactMouseEvent } from 'react';
import Lenis from 'lenis';
import { stopSending } from './outbox';
import { zoomBackToRow, zoomIntoChat, zoomIntoFlow } from './zoomTransition';
import { forgetReload, keptValue, useKeptState } from './reloadMemory';
import { BoneApp, BonePage } from './components/Skeleton';
import type { Account } from './Gate';
import { savedTheme, saveTheme, type ThemeMode } from './theme';
import ChangePasswordDialog from './components/ChangePasswordDialog';
import TwoFactorDialog from './components/TwoFactorDialog';
import RecoveryEmailDialog from './components/RecoveryEmailDialog';
import {
  NotificationPrompt,
  getNotifySoundEnabled,
  getWebPushEnabled,
  sendTestWebPush,
  setNotifySoundEnabled,
  subscribeWebPush,
  unsubscribeWebPush,
  useInboxNotifications,
  webPushSupported,
} from './inboxNotify';
import {
  Check,
  LayoutDashboard,
  Workflow,
  MessageCircle,
  Users,
  Settings as SettingsIcon,
  LogOut,
  KeyRound,
  Mail,
  ShieldCheck,
  FolderKanban,
  BookOpen,
  LifeBuoy,
  Ticket as TicketIcon,
  UserCog,
  Sun,
  Moon,
  Monitor,
  BarChart3,
  Bell,
  Camera,
  Megaphone,
  Newspaper,
  Radio,
  ChevronRight,
  Download,
  MessageSquare,
  SlidersHorizontal,
  Trash2,
  MoreHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Contrast, Palette, X } from 'lucide-react';
import { usePhotoColour } from './photoColour';
import { ChatThemeNow, ChatThemePickerHost, openChatThemePicker } from './components/chatThemes';
import { api, getProjectId, jsonBody, setProjectId as storeProjectId, type ProjectSummary } from './api';
import { DarkSelect } from './components/DarkSelect';
import { MobileBottomSheet, SheetGroup } from './components/MobileBottomSheet';
import { Switch } from './components/SettingsUi';
import { FlowEditor } from './components/FlowEditor';
import { KnowledgePage } from './components/KnowledgePage';
// The article editor is large, so it loads only when the Help Center is opened.
// If a new deploy replaced the hashed chunk on the server while this tab was open,
// reload once cleanly instead of crashing to a blank screen.
const CHUNK_RELOAD_KEY = 'ha:chunk-reloaded';
const HelpCenterPage = lazy(() =>
  import('./components/HelpCenterPage')
    .then((m) => {
      try {
        sessionStorage.removeItem(CHUNK_RELOAD_KEY);
      } catch {
        // Ignore storage errors in private browsing.
      }
      return { default: m.HelpCenterPage };
    })
    .catch((err) => {
      try {
        const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
        if (!last || Date.now() - last > 15_000) {
          sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
          window.location.reload();
          return new Promise<never>(() => {});
        }
      } catch {
        // Fall through to ErrorBoundary if storage is unavailable.
      }
      throw err;
    }),
);

class ChunkErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="py-16 px-4 text-center space-y-3">
          <p className="text-sm text-zinc-300">A newer version of HelpAssist is available or the page failed to load.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 rounded-xl bg-[#0a84ff] text-white text-xs font-medium hover:brightness-110 transition"
          >
            Reload page
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
import { ContactsPage, type ContactItem } from './components/ContactsPage';
import { AutomationsPage, type FlowItem } from './components/AutomationsPage';
import { AutomationsTabs, ChatbotAutomationsPage, type AutomationsSection } from './components/ChatbotAutomationsPage';
import { BannersPage } from './components/BannersPage';
import { UpdatesPage } from './components/UpdatesPage';
import { LiveInbox, type InboxFilter, type OpenedContact } from './components/LiveInbox';
import { QuickSearch, type QuickPage } from './components/QuickSearch';
import OverlayScrollbar from './components/OverlayScrollbar';
import { SlidingPill } from './components/SlidingPill';
import { imageTooBig, smallPhoto } from './smallPhoto';
import { OverviewDashboard } from './components/OverviewDashboard';
import { ProjectSettings, type SettingsSection } from './components/ProjectSettings';
import { ChannelsPage } from './components/ChannelsPage';
import { ProjectsPage } from './components/ProjectsPage';
import { ReportsPage } from './components/ReportsPage';
import type { OpenWork, PersonRef } from './components/TeammateCard';
import { TeamPage } from './components/TeamPage';
import { AgentTeamPage } from './components/AgentTeamPage';
import { TicketsPage } from './components/TicketsPage';
import { NotificationBell } from './components/NotificationBell';
import { BellCount } from './components/RingingBell';
import { useLiveNews, useLiveReload } from './live';
import { PROJECT_POP, RailPops, type RailPopsHandle, type RailSubItem } from './components/RailPops';
import { RailIcon, RailIconStyles, railKind } from './components/RailIcon';

type Tab =
  | 'dashboard'
  | 'reports'
  | 'flows'
  | 'inbox'
  | 'tickets'
  | 'contacts'
  | 'knowledge'
  | 'help-center'
  | 'projects'
  | 'team'
  | 'settings';
type UserRole = 'admin' | 'agent';

const VALID_TABS: readonly Tab[] = [
  'dashboard',
  'reports',
  'flows',
  'inbox',
  'tickets',
  'contacts',
  'knowledge',
  'help-center',
  'projects',
  'team',
  'settings',
];

function parsePath(): {
  tab: Tab;
  flowId: number | null;
  settingsSection: SettingsSection;
  automationsSection: AutomationsSection;
} {
  const raw = window.location.pathname.replace(/^\/+|\/+$/g, '');
  const [segment, idStr] = raw.split('/');
  if (segment === 'flows' && idStr && /^\d+$/.test(idStr)) {
    return { tab: 'flows', flowId: Number(idStr), settingsSection: 'general', automationsSection: 'instagram' };
  }
  if (segment === 'automations') {
    if (idStr === 'banners') {
      // Banners moved to Settings; old links still work.
      return { tab: 'settings', flowId: null, settingsSection: 'banners', automationsSection: 'chatbot' };
    }
    const automationsSection: AutomationsSection = idStr === 'instagram' ? 'instagram' : 'chatbot';
    return { tab: 'flows', flowId: null, settingsSection: 'general', automationsSection };
  }
  const tab = (VALID_TABS as readonly string[]).includes(segment)
    ? (segment as Tab)
    : 'dashboard';
  const settingsSection: SettingsSection =
    tab === 'settings' && idStr === 'chat-editor'
      ? 'chat-editor'
      : tab === 'settings' && idStr === 'channels'
        ? 'channels'
        : tab === 'settings' && idStr === 'updates'
        ? 'updates'
        : tab === 'settings' && idStr === 'banners'
        ? 'banners'
        : 'general';
  return { tab, flowId: null, settingsSection, automationsSection: 'chatbot' };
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


export interface AppProps {
  account: Account;
  onSignedOut: () => void;
  /** Their role changed while they were working. */
  onAccount: (account: Account) => void;
}

/** The app for someone who is signed in (Gate.tsx shows the login page to everyone else). */
export default function App({ account, onSignedOut, onAccount }: AppProps) {
  /** Stops the smooth wheel scrolling mid-glide, or it would carry the next page down with it. */
  const stopGlideRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    const desktopMq = window.matchMedia('(pointer: fine) and (min-width: 768px)');
    const motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let lenis: Lenis | null = null;

    const sync = () => {
      const shouldEnable = desktopMq.matches && !motionMq.matches;
      if (shouldEnable && !lenis) {
        lenis = new Lenis({
          autoRaf: true,
          smoothWheel: true,
          lerp: 0.1,
          wheelMultiplier: 0.95,
          allowNestedScroll: 'smooth',
          // Measure the scroll height live: inner scroll areas only watch their first child,
          // so opening a card further down (Notes, Conversations...) left the old limit in
          // place and the wheel stopped short.
          naiveDimensions: true,
          prevent: (node) => Boolean(node.closest('.react-flow, [data-lenis-prevent]')),
        });
      } else if (!shouldEnable && lenis) {
        lenis.destroy();
        lenis = null;
      }
    };

    sync();
    stopGlideRef.current = () => {
      lenis?.destroy();
      lenis = null;
      sync();
    };
    desktopMq.addEventListener('change', sync);
    motionMq.addEventListener('change', sync);
    return () => {
      desktopMq.removeEventListener('change', sync);
      motionMq.removeEventListener('change', sync);
      lenis?.destroy();
    };
  }, []);

  const isAdmin = account.role !== 'agent';
  const username = account.username;
  const mainAdmin = account.main_admin === true;
  const [avatarUrl, setAvatarUrl] = useState<string | null>(account.avatar_url || null);
  const avatarSmall = smallPhoto(avatarUrl) ?? null;
  const photoColour = usePhotoColour(avatarSmall);
  // Away: no new chats come to you, and you don't show as online on the website.
  const [away, setAway] = useState(false);
  const [awayBusy, setAwayBusy] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const [tab, showTab] = useState<Tab>(() => parsePath().tab);
  // Every way back from a chat opened in Contacts or Tickets (Back, the menu, the browser)
  // zooms to its row.
  const openedFromRef = useRef<{ tab: Tab; chat: string | null; row: string } | null>(null);
  const setTab = useCallback((next: Tab) => {
    const from = openedFromRef.current;
    if (from && next === from.tab) {
      openedFromRef.current = null;
      zoomBackToRow(from.chat, from.row, () => showTab(next));
    } else {
      showTab(next);
    }
  }, []);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(() => parsePath().settingsSection);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState<boolean>(() => parsePath().tab === 'settings');
  const [automationsSection, setAutomationsSection] = useState<AutomationsSection>(
    () => parsePath().automationsSection,
  );
  const [automationsMenuOpen, setAutomationsMenuOpen] = useState<boolean>(() => parsePath().tab === 'flows');
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try {
      return localStorage.getItem('instaflow_sidebar') === 'open';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('instaflow_sidebar', sidebarOpen ? 'open' : 'closed');
    } catch {
      /* storage blocked: it starts closed */
    }
  }, [sidebarOpen]);
  const rail = useRef<RailPopsHandle>(null);
  const projectBtnRef = useRef<HTMLButtonElement>(null);
  const quietFocus = useRef(false);
  // Only one submenu open at a time, like a Mac sidebar: opening one folds the other.
  useEffect(() => {
    if (settingsMenuOpen) setAutomationsMenuOpen(false);
  }, [settingsMenuOpen]);
  useEffect(() => {
    if (automationsMenuOpen) setSettingsMenuOpen(false);
  }, [automationsMenuOpen]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [summaryError, setSummaryError] = useState(false);
  const [flows, setFlows] = useState<FlowItem[]>([]);
  /** The project whose automations (and contacts) are known: until then, loading shapes. */
  const [flowsOf, setFlowsOf] = useState<number | null>(null);
  const [contactsOf, setContactsOf] = useState<number | null>(null);
  const [editingFlowId, setEditingFlowId] = useState<number | null>(() => parsePath().flowId);
  const editingRef = useRef(editingFlowId);
  editingRef.current = editingFlowId;
  // The page that opened a chat, so Back on a phone returns there (not to the Inbox list).
  const [inboxBackTo, setInboxBackTo] = useState<{ tab: Tab; label: string; row?: string } | null>(null);
  const [openedContact, setOpenedContact] = useState<OpenedContact | null>(null);
  // An article to open in the Help Center editor (e.g. one just drafted from an Inbox chat).
  const [helpArticleToOpen, setHelpArticleToOpen] = useState<number | null>(null);
  const [selectedContactId, setSelectedContactId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('sub');
  });
  // A Dashboard card was clicked: the list it counts, until that page is left.
  const [startList, setStartList] = useState<InboxFilter | 'tickets' | null>(null);
  // A number on a teammate's card was clicked: whose chats or tickets, also until then.
  const [startWork, setStartWork] = useState<{
    tab: 'inbox' | 'tickets';
    person: PersonRef | null;
    /** Tickets of a team: "team:<id>". */
    folder?: string;
    at: number;
  } | null>(null);
  const openWork: OpenWork = (list, person) => {
    const next = list === 'tickets' ? 'tickets' : 'inbox';
    setSelectedContactId(null);
    setOpenedContact(null);
    setStartWork({ tab: next, person, at: Date.now() });
    setStartList(list === 'tickets' ? 'tickets' : null);
    setTab(next);
  };
  useEffect(() => {
    if (tab !== 'inbox') setInboxBackTo(null);
    setStartWork((work) => (work?.tab === tab ? work : null));
    setStartList((list) => (list && tab === (list === 'tickets' ? 'tickets' : 'inbox') ? list : null));
  }, [tab]);
  useEffect(() => {
    openedFromRef.current =
      tab === 'inbox' && inboxBackTo?.row
        ? { tab: inboxBackTo.tab, chat: selectedContactId, row: inboxBackTo.row }
        : null;
  }, [tab, inboxBackTo, selectedContactId]);
  const [pushOn, setPushOn] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushNote, setPushNote] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState(() => getNotifySoundEnabled());
  const [installPrompt, setInstallPrompt] = useState<{ prompt: () => Promise<void> } | null>(
    () => window.haInstallPrompt ?? null, // the browser may offer it before the app has loaded
  );

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [projectId, setProjectIdState] = useState<number | null>(null);
  // What this person may do in the selected project: its manager gets the same pages as an admin.
  const role: UserRole = isAdmin || projects.find((p) => p.id === projectId)?.can_manage ? 'admin' : 'agent';

  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [contactSearch, setContactSearch] = useKeptState('contacts.search', '');
  const [profileOpen, setProfileOpen] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [phoneCode, setPhoneCode] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState(false);
  const profileRef = useRef<HTMLDivElement | null>(null);
  // Kept on screen for a moment after closing, so the card can shrink back into the photo.
  const [profileShown, setProfileShown] = useState(false);
  // The switch just used ("push-true"), so only its icon moves, and only once it has changed.
  const [justSet, setJustSet] = useState('');
  useEffect(() => {
    if (profileOpen) {
      setProfileShown(true);
      setJustSet('');
      return;
    }
    const t = window.setTimeout(() => setProfileShown(false), 110);
    return () => window.clearTimeout(t);
  }, [profileOpen]);
  const [mobileProfileOpen, setMobileProfileOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  useEffect(() => setJustSet(''), [mobileProfileOpen]);
  const [theme, setTheme] = useState<ThemeMode>(savedTheme);

  useEffect(() => {
    saveTheme(theme);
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
    // Only the desktop card: the phone's sheet closes itself (backdrop, pull, X, Escape).
    if (!profileOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [profileOpen]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pid = params.get('project_id');
    const sub = params.get('sub');
    if (pid && /^\d+$/.test(pid)) {
      storeProjectId(Number(pid));
      setProjectIdState(Number(pid));
    }
    if (sub) {
      setSelectedContactId(sub);
      setTab('inbox');
    }
  }, []);

  useEffect(() => {
    void getWebPushEnabled().then(setPushOn);
  }, [profileOpen, mobileProfileOpen]);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as unknown as { prompt: () => Promise<void> });
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  useEffect(() => {
    const nextPath =
      editingFlowId !== null
        ? `/flows/${editingFlowId}`
        : tab === 'settings'
          ? `/settings/${settingsSection}`
          : tab === 'flows'
            ? `/automations/${automationsSection}`
            : `/${tab}`;
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
  }, [tab, editingFlowId, settingsSection, automationsSection]);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parsePath();
      const show = () => {
        if (role === 'agent' && !['inbox', 'tickets', 'team', 'settings'].includes(parsed.tab)) {
          setTab('inbox');
        } else {
          setTab(parsed.tab);
        }
        setEditingFlowId(parsed.flowId);
        setSettingsSection(parsed.settingsSection);
        setAutomationsSection(parsed.automationsSection);
      };
      const editing = editingRef.current;
      if (editing !== null && parsed.flowId === null && parsed.tab === 'flows') zoomBackToRow(null, `f:${editing}`, show);
      else if (editing === null && parsed.flowId !== null) zoomIntoFlow(parsed.flowId, show);
      else show();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [role]);

  useEffect(() => {
    // Until the projects are in, a manager can't be told from an agent.
    if (projectId !== null && role === 'agent' && !['inbox', 'tickets', 'team', 'settings'].includes(tab)) {
      setEditingFlowId(null);
      setTab('inbox');
    }
  }, [role, tab, projectId]);

  useEffect(() => {
    void fetch('/api/inbox/away')
      .then((a) => (a.ok ? a.json() : null))
      .then((a) => setAway(Boolean(a?.away)))
      .catch(() => undefined);
  }, []);

  const selectProject = useCallback((id: number) => {
    storeProjectId(id);
    setProjectIdState(id);
    setEditingFlowId(null);
    setSelectedContactId(null);
  }, []);

  const [inboxUnread, setInboxUnread] = useState(0);
  const inboxNews = tab === 'inbox' ? 0 : inboxUnread; // the open Inbox shows them itself
  useEffect(() => setInboxUnread(0), [projectId]); // the new project's count follows
  // The bell's "All projects" switch, remembered per account on this device.
  const bellKey = `instaflow.bellOneProject.${username}`;
  const [bellAll, setBellAll] = useState(() => localStorage.getItem(bellKey) !== '1');
  const chooseBellAll = (all: boolean) => {
    setBellAll(all);
    if (all) localStorage.removeItem(bellKey);
    else localStorage.setItem(bellKey, '1');
  };

  const toggleAway = async () => {
    if (awayBusy) return;
    const next = !away;
    setAwayBusy(true);
    setAway(next);
    try {
      const res = await api('/api/inbox/away', { method: 'PUT', ...jsonBody({ away: next }) });
      if (!res.ok) setAway(!next);
    } catch {
      setAway(!next);
    } finally {
      setAwayBusy(false);
    }
  };
  const statusDot = away ? 'bg-amber-400' : 'bg-emerald-400';

  const openFromBell = useCallback(
    (pid: number, subId: string, kind: string) => {
      if (pid !== projectId) selectProject(pid);
      // Work someone handed you: your list of chats or tickets, not one chat.
      if (kind === 'handover_chats' || kind === 'handover_tickets') {
        openWork(kind === 'handover_chats' ? 'chats' : 'tickets', { username, name: username, you: true });
        return;
      }
      // Several tickets sent to your team: that team's list.
      if (kind === 'team_tickets') {
        setSelectedContactId(null);
        setOpenedContact(null);
        setStartWork({ tab: 'tickets', person: null, folder: subId, at: Date.now() });
        setStartList('tickets');
        setTab('tickets');
        return;
      }
      setSelectedContactId(null);
      setTab('inbox');
      if (subId) window.setTimeout(() => setSelectedContactId(subId), 0);
    },
    [projectId, selectProject, username],
  );

  const loadProjects = useCallback(async () => {
    const res = await api('/api/projects');
    if (!res.ok) return;
    const list: ProjectSummary[] = await res.json();
    setProjects((was) => (JSON.stringify(was) === JSON.stringify(list) ? was : list));
    setProjectsLoaded(true);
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
    loadProjects();
  }, [loadProjects]);

  useLiveNews({
    onProjects: () => void loadProjects().catch(() => undefined),
    onAccount: () =>
      void fetch('/api/auth/session')
        .then((r) => (r.ok ? r.json() : account))
        .then((who: Account | null) => {
          if (!who) {
            stopSending();
            onSignedOut();
          } else if (who.role !== account.role) onAccount(who);
        })
        .catch(() => undefined),
  });

  // The open page's numbers and lists follow what happens, without a refresh.
  const openPage = useRef('');
  openPage.current = [projectId, tab, contactSearch].join();
  const quietly = (path: string, use: (data: unknown) => void) => {
    const asked = openPage.current;
    void api(path)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => data && asked === openPage.current && use(data))
      .catch(() => undefined);
  };
  useLiveReload(
    () =>
      quietly('/api/analytics/summary', (d) => {
        setSummary(d as Summary);
        setSummaryError(false);
      }),
    { on: role === 'admin' && tab === 'dashboard' },
  );
  useLiveReload(
    () => quietly(`/api/contacts?q=${encodeURIComponent(contactSearch)}`, (d) => Array.isArray(d) && setContacts(d)),
    { on: role === 'admin' && tab === 'contacts' },
  );
  useLiveReload(() => quietly('/api/flows', (d) => Array.isArray(d) && setFlows(d)), {
    gap: 10_000,
    on: role === 'admin' && tab === 'flows' && editingFlowId === null,
  });

  useEffect(() => {
    if (projectId === null || role !== 'admin') return;
    if (tab !== 'dashboard') return;
    let live = true;
    setSummary(null);
    setSummaryError(false);
    api('/api/analytics/summary')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Summary failed'))))
      .then((data) => {
        if (live) setSummary(data);
      })
      .catch(() => {
        if (live) setSummaryError(true);
      });
    return () => {
      live = false;
    };
  }, [role, tab, projectId]);

  useEffect(() => {
    if (projectId === null || role !== 'admin') return;
    if (tab !== 'flows') return;
    let live = true;
    api('/api/flows')
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => {
        if (!live) return;
        if (Array.isArray(data)) setFlows(data);
        setFlowsOf(projectId);
      })
      .catch(() => live && setFlowsOf(projectId));
    return () => {
      live = false;
    };
    // Also after the editor closes: names, status and runs may have changed.
  }, [role, tab, projectId, editingFlowId === null]);

  useEffect(() => {
    setContacts([]);
  }, [projectId]);

  useEffect(() => {
    if (projectId === null || role !== 'admin') return;
    if (tab !== 'contacts') return;
    let live = true;
    const timer = window.setTimeout(() => {
      api(`/api/contacts?q=${encodeURIComponent(contactSearch)}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Contacts failed'))))
        .then((data) => {
          if (!live) return;
          if (Array.isArray(data)) setContacts(data);
          setContactsOf(projectId);
        })
        .catch(() => live && setContactsOf(projectId));
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [role, tab, contactSearch, projectId]);

  // Every page opens at its top. (A refresh isn't opening: reloadMemory.ts goes back to the spot.)
  const page = [tab, tab === 'settings' && settingsSection, tab === 'flows' && automationsSection].join();
  const lastPage = useRef({ page, projectId });
  useLayoutEffect(() => {
    const last = lastPage.current;
    lastPage.current = { page, projectId };
    if (last.projectId === null || (last.page === page && last.projectId === projectId)) return;
    forgetReload();
    stopGlideRef.current();
    const main = document.querySelector('main[data-zoom-scroll]');
    if (main) main.scrollTop = 0;
  }, [page, projectId]);

  useEffect(() => {
    // Banners switched off (or an old link): show General & Setup, where the switch is.
    const activeProject = projects.find((p) => p.id === projectId);
    if (tab === 'settings' && settingsSection === 'banners' && activeProject && !(role === 'admin' && activeProject.banners_enabled)) {
      setSettingsSection('general');
    }
  }, [tab, settingsSection, projects, projectId, role]);

  useEffect(() => {
    const activeProject = projects.find((p) => p.id === projectId);
    if (role === 'agent' && tab === 'settings' && projects.length > 0 && !activeProject?.team_chat_editor) {
      setTab('inbox');
    }
  }, [role, tab, projects, projectId]);

  const handleCreateFlow = async (channels: string[], template: { id: string; name: string } | null) => {
    const res = await api('/api/flows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: template?.name ?? 'New automation',
        trigger_type: 'message_contains',
        keyword: '',
        channels,
        template: template?.id,
      }),
    }).catch(() => null);
    if (!res?.ok) return false;
    const created = await res.json();
    setEditingFlowId(created.id);
    return true;
  };

  // Sound, desktop alert and tab-title count for new customer messages, on every page.
  useInboxNotifications({
    projectId,
    enabled: true,
    tab,
    username,
    openThread: (subId) => {
      setSelectedContactId(null);
      window.setTimeout(() => setSelectedContactId(subId), 0); // re-open even if it was the last one
      setTab('inbox');
    },
  });

  const handleLogout = async () => {
    stopSending();
    await fetch('/api/auth/logout', { method: 'POST' });
    onSignedOut();
  };

  if (projectId === null) {
    if (!isAdmin && projectsLoaded && projects.length === 0) {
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
      <BoneApp />
    );
  }

  const currentProject = projects.find((p) => p.id === projectId);
  const canAgentChatEditor = role === 'agent' && Boolean(currentProject?.team_chat_editor);
  const bannersOn = role === 'admin' && Boolean(currentProject?.banners_enabled);

  if (editingFlowId !== null && role === 'admin') {
    return (
      <div className="min-h-dvh bg-[#0a0a0a]">
        <FlowEditor
          flowId={editingFlowId}
          onBack={() => {
            zoomBackToRow(null, `f:${editingFlowId}`, () => setEditingFlowId(null));
          }}
          onOpenChat={(subscriberId) => {
            setEditingFlowId(null);
            setOpenedContact(null);
            setSelectedContactId(subscriberId);
            setInboxBackTo({ tab: 'flows', label: 'Automations' });
            setTab('inbox');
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
        { id: 'team', label: 'Team', icon: UserCog },
        ...(canAgentChatEditor
          ? [{ id: 'settings', label: 'Chat Editor', icon: MessageSquare }]
          : []),
      ]
      : [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'flows', label: 'Automations', icon: Workflow },
        { id: 'inbox', label: 'Live Inbox', icon: MessageCircle },
        { id: 'tickets', label: 'Tickets', icon: TicketIcon },
        { id: 'reports', label: 'Reports', icon: BarChart3 },
        { id: 'contacts', label: 'Contacts', icon: Users },
        { id: 'knowledge', label: 'Knowledge', icon: BookOpen },
        { id: 'help-center', label: 'Help Center', icon: LifeBuoy },
        { id: 'projects', label: 'Projects', icon: FolderKanban },
        { id: 'team', label: 'Team', icon: UserCog },
        { id: 'settings', label: 'Settings', icon: SettingsIcon },
      ];

  // Phones show up to 5 tabs: the everyday pages, then "More" for the rest.
  const PHONE_PINNED = ['inbox', 'tickets', 'contacts', 'dashboard'];
  // Agents' "settings" tab is the Chat Editor (a chat icon), so it gets the plain pop.
  const iconKind = (id: string) => (id === 'settings' && role === 'agent' ? 'pop' : railKind(id));
  const phoneTabs =
    navItems.length <= 5
      ? navItems
      : PHONE_PINNED.map((id) => navItems.find((n) => n.id === id)).filter(
          (n): n is (typeof navItems)[number] => Boolean(n),
        );
  const moreTabs = navItems.filter((n) => !phoneTabs.includes(n));
  const moreActiveItem = moreTabs.find((n) => n.id === tab);
  const moreActive = Boolean(moreActiveItem);

  const avatarInput = (
    <input
      ref={avatarInputRef}
      type="file"
      accept="image/*"
      className="hidden"
      onChange={async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const tooBig = imageTooBig(file);
        setAvatarError(tooBig);
        if (tooBig) {
          e.target.value = '';
          return;
        }
        setUploadingAvatar(true);
        const form = new FormData();
        form.append('file', file);
        const up = await api('/api/media/upload', { method: 'POST', body: form });
        if (avatarInputRef.current) avatarInputRef.current.value = '';
        const d = await up.json().catch(() => null);
        if (!up.ok) {
          setAvatarError(typeof d?.detail === 'string' ? d.detail : 'Could not upload the photo. Please try again.');
        } else {
          if (d?.url) {
            const saved = await api('/api/auth/me/avatar', {
              method: 'PATCH',
              ...jsonBody({ avatar_url: d.url }),
            });
            if (saved.ok) setAvatarUrl(String(d.url));
            else setAvatarError('Could not save the photo. Please try again.');
          }
        }
        setUploadingAvatar(false);
      }}
    />
  );

  const removeAvatar = async () => {
    const res = await api('/api/auth/me/avatar', {
      method: 'PATCH',
      ...jsonBody({ avatar_url: null }),
    });
    if (res.ok) setAvatarUrl(null);
  };

  const togglePush = async (next: boolean) => {
    if (pushBusy) return;
    setPushBusy(true);
    setPushNote(null);
    if (!next) {
      await unsubscribeWebPush();
      setPushOn(false);
    } else {
      const res = await subscribeWebPush();
      setPushOn(res.ok);
      if (!res.ok) setPushNote(res.error || 'Could not enable push');
    }
    setPushBusy(false);
  };

  const testPush = async () => {
    setPushBusy(true);
    const ok = await sendTestWebPush();
    setPushNote(ok ? 'Test notification sent!' : 'Failed to send test');
    setPushBusy(false);
    window.setTimeout(() => setPushNote(null), 2500);
  };

  const closeAccount = () => {
    setProfileOpen(false);
    setMobileProfileOpen(false);
    setAvatarError(null);
  };
  /** The small one-time movement of the switch that was just used. */
  const moved = (name: string, on: boolean, how: string) =>
    justSet === `${name}-${on}` ? `profile-${how}` : '';

  // Your account: the same rows in a card on computers and in a bottom sheet on phones.
  const accountHead = (phone: boolean) => (
      <div className={`relative flex items-center gap-3 ${phone ? 'px-4 pt-1 pb-3' : 'p-2.5'}`}>
        <button
          type="button"
          disabled={uploadingAvatar}
          onClick={() => avatarInputRef.current?.click()}
          title={avatarUrl ? 'Change photo' : 'Upload photo'}
          aria-label={avatarUrl ? 'Change photo' : 'Upload photo'}
          className={`group relative ${phone ? 'w-14 h-14' : 'w-12 h-12'} shrink-0 rounded-full bg-emerald-500/15 flex items-center justify-center text-lg font-semibold text-emerald-300 uppercase focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/50 disabled:opacity-60`}
        >
          {avatarUrl ? (
            <img src={avatarSmall ?? ''} alt="" className="w-full h-full rounded-full object-cover" />
          ) : (
            username.charAt(0)
          )}
          <span className="absolute inset-0 rounded-full bg-black/55 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity flex items-center justify-center">
            <Camera className="w-4 h-4" style={{ color: '#fff' }} />
          </span>
          {phone ? (
            // No pointing on a phone, so the camera shows all the time; the word says the status.
            <span aria-hidden className="absolute z-[1] -bottom-0.5 -right-0.5 w-[22px] h-[22px] rounded-full account-badge shadow-[0_0_0_2px_var(--profile-bg)] flex items-center justify-center">
              <Camera className="w-3 h-3 text-zinc-200" />
            </span>
          ) : (
            <span key={String(away)} aria-hidden className={`${moved('chats', !away, 'bump')} absolute bottom-0 right-0 w-3 h-3 rounded-full ${statusDot} transition-colors duration-300 shadow-[0_0_0_2.5px_var(--profile-bg)]`} />
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className={`${phone ? 'text-[17px] leading-6' : 'text-[15px] leading-5'} font-semibold text-white truncate`}>{username}</div>
          <div className={`flex items-center gap-1.5 mt-0.5 text-zinc-400 ${phone ? 'text-sm leading-5' : 'text-xs leading-4'}`}>
            {uploadingAvatar ? (
              'Uploading photo…'
            ) : (
              <>
                <span className="capitalize">{role}</span>
                <span aria-hidden>·</span>
                <span key={String(away)} className={`${moved('chats', !away, 'swap')} ${away ? 'text-amber-400' : 'text-emerald-400'}`}>{away ? 'Away' : 'Available'}</span>
              </>
            )}
          </div>
          {avatarError && (
            <p role="alert" className="mt-1 text-xs leading-4 text-rose-400">
              {avatarError}
            </p>
          )}
        </div>
        {phone ? (
          <button
            type="button"
            aria-label="Close"
            onClick={closeAccount}
            className="w-8 h-8 self-start rounded-full bg-white/[0.08] flex items-center justify-center text-zinc-300 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        ) : (
          avatarUrl && (
            <button
              type="button"
              title="Remove photo"
              aria-label="Remove photo"
              onClick={() => void removeAvatar()}
              className="w-7 h-7 rounded-lg text-zinc-500 hover:text-rose-300 hover:bg-white/[0.06] flex items-center justify-center transition-colors shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )
        )}
      </div>
  );

  const accountGroups = (phone: boolean) => {
    const row = phone
      ? 'w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[15px] text-zinc-100 account-row'
      : 'w-full h-[38px] px-2.5 rounded-xl flex items-center gap-3 text-left text-[13px] text-zinc-200 hover:bg-white/[0.06] transition-colors';
    const size = phone ? 'w-5 h-5' : 'w-4 h-4';
    const icon = `${size} shrink-0 text-zinc-400`;
    const iconFor = (on: boolean) =>
      `${size} shrink-0 transition-colors duration-200 ${on ? 'text-emerald-400' : 'text-zinc-500'}`;
    const segment = phone ? 'w-[50px] h-7 text-[13px] font-medium' : 'w-8 h-6';
    const alerts = (
    <>
      <label
        className={`${row} cursor-pointer`}
        title={
          away
            ? 'You get no new chats and show as away on the website.'
            : 'Turn off for lunch or a meeting: new chats go to your teammates.'
        }
      >
        <MessageCircle key={`c${away}`} className={`${iconFor(!away)} ${moved('chats', !away, 'bump')}`} />
        <span className="flex-1">Take new chats</span>
        <Switch small={!phone} checked={!away} label="Take new chats" disabled={awayBusy} onChange={(next) => {
          setJustSet(`chats-${next}`);
          void toggleAway();
        }} />
      </label>
      {webPushSupported() ? (
        <label className={`${row} cursor-pointer`}>
          <Bell key={`p${pushOn}`} className={`${iconFor(pushOn)} ${moved('push', pushOn, pushOn ? 'ring' : 'bump')}`} />
          <span className="flex-1">Push alerts</span>
          {pushOn && (
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void testPush()}
              className={`${phone ? 'text-[13px] py-2' : 'text-xs'} text-zinc-400 hover:text-white transition-colors disabled:opacity-50`}
            >
              Send test
            </button>
          )}
          <Switch
            small={!phone}
            checked={pushOn}
            label="Push alerts"
            onChange={(next) => {
              setJustSet(`push-${next}`);
              void togglePush(next);
            }}
          />
        </label>
      ) : (
        phone && (
          <div className={`${row} py-2.5 text-[13px] leading-snug text-zinc-400`}>
            <Bell className={iconFor(false)} />
            <span className="flex-1">Add HelpAssist to your Home Screen to turn on push alerts.</span>
          </div>
        )
      )}
      {pushNote && (
        <div
          role="status"
          className={`${phone ? 'px-4 py-2.5 text-[13px]' : 'pl-[38px] pr-2.5 pb-1.5 text-xs'} leading-snug ${pushOn ? 'text-emerald-400' : 'text-amber-400'}`}
        >
          {pushNote}
        </div>
      )}
      <label className={`${row} cursor-pointer`}>
        {soundOn ? (
          <Volume2 className={`${iconFor(true)} ${moved('sound', true, 'bump')}`} />
        ) : (
          <VolumeX className={`${iconFor(false)} ${moved('sound', false, 'bump')}`} />
        )}
        <span className="flex-1">Message sound</span>
        <Switch
          small={!phone}
          checked={soundOn}
          label="Message sound"
          onChange={(next) => {
            setJustSet(`sound-${next}`);
            setSoundOn(next);
            setNotifySoundEnabled(next);
          }}
        />
      </label>
    </>
    );
    const looks = (
    <>
      <div className={phone ? row : 'h-[38px] px-2.5 flex items-center gap-3 text-[13px] text-zinc-200'}>
        <Contrast className={icon} />
        <span className="flex-1">Appearance</span>
        <div role="radiogroup" aria-label="Appearance" className="relative flex rounded-lg bg-white/[0.05] p-0.5">
          <span
            aria-hidden
            className={`profile-thumb absolute top-0.5 left-0.5 rounded-md ${segment}`}
            style={{ transform: `translateX(${['light', 'dark', 'system'].indexOf(theme) * 100}%)` }}
          />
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
                role="radio"
                aria-checked={active}
                aria-label={opt.label}
                title={opt.id === 'system' ? 'Auto: same as your computer' : opt.label}
                onClick={() => setTheme(opt.id)}
                className={`relative ${segment} rounded-md flex items-center justify-center transition-colors ${active
                  ? 'text-white'
                  : 'text-zinc-500 hover:text-zinc-200'
                  }`}
              >
                {phone ? opt.label : <Icon className="w-3.5 h-3.5" />}
              </button>
            );
          })}
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          closeAccount();
          openChatThemePicker();
        }}
        className={row}
      >
        <Palette className={`${icon} pi-palette`} />
        <span className="flex-1 whitespace-nowrap">Chat theme</span>
        <ChatThemeNow />
      </button>
      {installPrompt && (
        <button
          type="button"
          onClick={async () => {
            await installPrompt.prompt();
            setInstallPrompt(null);
          }}
          className={row}
        >
          <Download className={icon} />
          <span className="flex-1">Install app</span>
        </button>
      )}
    </>
    );
    const account = (
    <>
      {phone && avatarUrl && (
        <button type="button" onClick={() => void removeAvatar()} className={row}>
          <Trash2 className={icon} />
          <span className="flex-1">Remove photo</span>
        </button>
      )}

      <button
        type="button"
        onClick={() => {
          closeAccount();
          setChangingPassword(true);
        }}
        className={row}
      >
        <KeyRound className={`${icon} pi-key`} />
        <span className="flex-1">Change password</span>
      </button>
      <button
        type="button"
        onClick={() => {
          closeAccount();
          setPhoneCode(true);
        }}
        className={row}
      >
        <ShieldCheck className={`${icon} pi-key`} />
        <span className="flex-1">Phone code</span>
      </button>
      {mainAdmin && (
        <button
          type="button"
          onClick={() => {
            closeAccount();
            setRecoveryEmail(true);
          }}
          className={row}
        >
          <Mail className={`${icon} pi-key`} />
          <span className="flex-1">Recovery email</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          closeAccount();
          void handleLogout();
        }}
        className={`${row.replace(/text-zinc-\d+/, 'text-rose-300')} account-out`}
      >
        <LogOut className={`${phone ? 'w-5 h-5' : 'w-4 h-4'} shrink-0 pi-out`} />
        <span className="flex-1">Sign out</span>
      </button>
    </>
    );
    return [alerts, looks, account];
  };

  const renderDesktopProfile = () => (
    <div
      role="dialog"
      aria-label="Your account"
      className={`profile-pop ${profileOpen ? '' : 'is-closing'} absolute left-full ml-4 bottom-0 z-50 w-[300px] rounded-[20px] border border-white/[0.09] bg-[#1c1c1f] shadow-2xl p-2`}
    >
      {avatarInput}
      <div aria-hidden className="profile-wash" style={{ ['--photo' as string]: photoColour }} />
      {accountHead(false)}
      {accountGroups(false).map((group, i) => (
        <Fragment key={i}>
          <div className="h-px mx-2.5 my-1.5 bg-white/[0.07]" />
          {group}
        </Fragment>
      ))}
    </div>
  );

  const renderProfileSheet = () => (
    <div className="space-y-3 px-2">
      {avatarInput}
      {accountGroups(true).map((group, i) => (
        <SheetGroup key={i}>{group}</SheetGroup>
      ))}
    </div>
  );

  // Collapsed sidebar: hovering an icon shows its name; Automations and Settings show a
  // small menu of their pages (like macOS). Fixed-positioned so the rail can't clip it.
  const railSubItems = (id: string): RailSubItem[] | undefined => {
    if (id === 'flows') {
      return [
        {
          label: 'Chatbot',
          icon: MessageSquare,
          active: tab === 'flows' && automationsSection === 'chatbot',
          go: () => {
            setEditingFlowId(null);
            setTab('flows');
            setAutomationsSection('chatbot');
          },
        },
        {
          label: 'Flow builder',
          icon: Workflow,
          active: tab === 'flows' && automationsSection === 'instagram',
          go: () => {
            setEditingFlowId(null);
            setTab('flows');
            setAutomationsSection('instagram');
          },
        },
      ];
    }
    if (id === 'settings' && role === 'admin') {
      return [
        {
          label: 'General & Setup',
          icon: SlidersHorizontal,
          active: tab === 'settings' && settingsSection === 'general',
          go: () => {
            setTab('settings');
            setSettingsSection('general');
          },
        },
        {
          label: 'Channels',
          icon: Radio,
          active: tab === 'settings' && settingsSection === 'channels',
          go: () => {
            setTab('settings');
            setSettingsSection('channels');
          },
        },
        {
          label: 'Chat Editor',
          icon: MessageSquare,
          active: tab === 'settings' && settingsSection === 'chat-editor',
          go: () => {
            setTab('settings');
            setSettingsSection('chat-editor');
          },
        },
        {
          label: 'Updates',
          icon: Newspaper,
          active: tab === 'settings' && settingsSection === 'updates',
          go: () => {
            setTab('settings');
            setSettingsSection('updates');
          },
        },
        ...(bannersOn
          ? [
              {
                label: 'Website banners',
                icon: Megaphone,
                active: tab === 'settings' && settingsSection === 'banners',
                go: () => {
                  setTab('settings');
                  setSettingsSection('banners');
                },
              },
            ]
          : []),
      ];
    }
    return undefined;
  };
  /** Ctrl + K: every page this person can open, with the parts of Automations and Settings. */
  const quickPages: QuickPage[] = navItems.flatMap((n): QuickPage[] => {
    const parts = railSubItems(n.id);
    if (parts) return parts.map((p) => ({ id: `${n.id}-${p.label}`, label: p.label, group: n.label, icon: p.icon, go: p.go }));
    const go = () => {
      if (n.id === 'settings') setSettingsSection('chat-editor'); // the only part agents can have
      setTab(n.id as Tab);
    };
    return [{ id: n.id, label: n.label, icon: n.icon, go }];
  });
  const showProjects = () => {
    if (projectBtnRef.current) rail.current?.show(projectBtnRef.current, PROJECT_POP, currentProject?.name ?? '');
  };
  const railHoverProps = (id: string, label: string) =>
    sidebarOpen
      ? {}
      : {
          'aria-label': label,
          onMouseEnter: (e: ReactMouseEvent<HTMLElement>) => rail.current?.hover(e, id, label),
          onMouseLeave: () => rail.current?.leave(),
          onFocus: (e: { currentTarget: HTMLElement }) => rail.current?.show(e.currentTarget, id, label),
          onBlur: () => rail.current?.leave(),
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
          <span className="font-bold text-sm text-white whitespace-nowrap">HelpAssist</span>
          <span className="text-zinc-600">/</span>
          <DarkSelect
            ariaLabel="Project"
            className="min-w-0 max-w-[45vw]"
            value={String(projectId)}
            onChange={(val) => selectProject(Number(val))}
            options={projects.map((p) => ({ value: String(p.id), label: p.name }))}
          />
        </div>
        <div className="relative flex items-center gap-4 shrink-0">
          <NotificationBell
            sheet
            buttonClass="apple-press w-8 h-8 rounded-full flex items-center justify-center text-zinc-300 hover:bg-white/[0.06]"
            projectId={projectId}
            projectName={projects.find((p) => p.id === projectId)?.name}
            manyProjects={projects.length > 1}
            allProjects={bellAll}
            onAllProjects={chooseBellAll}
            onOpen={openFromBell}
            onUnreadMessages={setInboxUnread}
          />
          <button
            type="button"
            onClick={() => setMobileProfileOpen((v) => !v)}
            data-tour="profile-status"
            aria-haspopup="dialog"
            aria-expanded={mobileProfileOpen}
            aria-label="Account & Push Alerts"
            title={`${username} · Account & Push Alerts`}
            className={`relative w-8 h-8 rounded-full bg-emerald-900/60 border flex items-center justify-center text-[11px] font-semibold text-emerald-300 uppercase transition-colors ${mobileProfileOpen ? 'border-emerald-400 ring-2 ring-emerald-400/20' : 'border-emerald-700/60'}`}
          >
            {avatarUrl ? (
              <img src={avatarSmall ?? ''} alt={username} className="w-full h-full rounded-full object-cover" />
            ) : (
              username.charAt(0)
            )}
            <span className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ${statusDot} border border-[#141416]`} />
          </button>
          <MobileBottomSheet
            open={mobileProfileOpen}
            onClose={() => setMobileProfileOpen(false)}
            label="Your account"
            header={accountHead(true)}
            behind={<div aria-hidden className="profile-wash" style={{ ['--photo' as string]: photoColour }} />}
          >
            {renderProfileSheet()}
          </MobileBottomSheet>
        </div>
      </header>

      {/* Apple-style Smooth Expand/Collapse Sidebar (Desktop) */}
      {/* Only its edge moves: every icon has one place, open or closed, and the names come in
          beside them (index.css, "side"). The page beside it stretches along. */}
      <aside
        data-open={sidebarOpen}
        className="side hidden md:flex shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex-col px-2 py-3 justify-between overflow-visible relative z-30"
      >
        {/* Compact rows so open submenus fit; it still scrolls on very short screens. */}
        <div
          className="flex flex-col gap-1 w-full flex-1 min-h-0 overflow-y-auto overflow-x-hidden no-scrollbar pb-3 [&>*]:shrink-0"
        >
          <div className="relative flex items-center mb-2 h-9 shrink-0">
            <div className="side-word absolute left-1.5 flex items-center gap-2.5" aria-hidden={!sidebarOpen}>
              <span className="w-2.5 h-2.5 shrink-0 rounded-full bg-emerald-400" />
              <span className="font-bold text-sm text-white whitespace-nowrap">HelpAssist</span>
            </div>
            <button
              title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              aria-expanded={sidebarOpen}
              onClick={() => setSidebarOpen((v) => !v)}
              className="relative ml-auto w-[38px] h-9 shrink-0 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] flex items-center justify-center text-zinc-400 hover:text-white apple-press"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <rect width="18" height="18" x="3" y="3" rx="2" />
                <path d="M9 3v18" />
                <path className="side-arrow" d="m14 9 3 3-3 3" />
              </svg>
            </button>
          </div>

          <div className="relative mb-2 shrink-0">
            <button
              ref={projectBtnRef}
              type="button"
              aria-label={`Project: ${currentProject?.name ?? ''}`}
              aria-haspopup={projects.length > 1 ? 'menu' : undefined}
              aria-hidden={sidebarOpen}
              tabIndex={sidebarOpen ? -1 : undefined}
              onMouseEnter={(e) => rail.current?.hover(e, PROJECT_POP, currentProject?.name ?? '')}
              onMouseLeave={() => rail.current?.leave()}
              onFocus={() => {
                if (!quietFocus.current) showProjects();
              }}
              onBlur={() => rail.current?.leave()}
              onClick={(e) => {
                showProjects();
                if (e.detail === 0) rail.current?.focusProject(); // Enter or Space: go into the list
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  showProjects();
                  rail.current?.focusProject();
                } else if (e.key === 'Escape') rail.current?.close();
              }}
              className="w-full h-9 rounded-lg border border-[#262629] flex items-center text-xs font-bold text-white uppercase apple-press bg-[#1c1c1f] hover:bg-[#262629] aria-expanded:bg-[#262629]"
            >
              <span className="side-letter w-9 text-center">{(currentProject?.name ?? '?').charAt(0)}</span>
            </button>
            {/* Open, the picker lies over the letter. */}
            <div className="side-over absolute inset-0">
              <DarkSelect
                ariaLabel="Project"
                className="w-full [&>button]:h-9"
                value={String(projectId)}
                onChange={(val) => selectProject(Number(val))}
                options={projects.map((p) => ({ value: String(p.id), label: p.name }))}
              />
            </div>
          </div>

          <RailIconStyles />
          <ChatThemePickerHost />
          {navItems.map((item, at) => {
            const Icon = item.icon;
            const active = tab === item.id;
            if (item.id === 'flows') {
              return (
                <div key={item.id} style={{ ['--at' as string]: at }}>
                  <button
                    {...railHoverProps(item.id, item.label)}
                    onClick={() => {
                      rail.current?.close();
                      setEditingFlowId(null);
                      if (!sidebarOpen) {
                        setTab('flows');
                        setAutomationsMenuOpen(true);
                        return;
                      }
                      if (tab !== 'flows') {
                        setTab('flows');
                        setAutomationsMenuOpen(true);
                      } else {
                        setAutomationsMenuOpen((v) => !v);
                      }
                    }}
                    aria-expanded={sidebarOpen ? automationsMenuOpen : undefined}
                    className={`w-full h-9 rounded-xl flex items-center px-[11px] gap-2.5 apple-press overflow-hidden ${
                      active
                        ? 'bg-white/[0.08] text-white font-medium rail-on'
                        : 'text-zinc-300 hover:bg-white/[0.04] hover:text-white'
                    }`}
                  >
                    <RailIcon icon={Icon} kind={iconKind(item.id)} active={active} />
                    <span className="side-word text-sm whitespace-nowrap">{item.label}</span>
                    <span className="side-word ml-auto text-zinc-400">
                      <ChevronRight className={`side-turn w-4 h-4 ${automationsMenuOpen ? 'rotate-90' : ''}`} />
                    </span>
                  </button>
                  <div className="side-sub" data-open={sidebarOpen && automationsMenuOpen}>
                    <div>
                    <div className="pl-2 pt-0.5 space-y-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingFlowId(null);
                          setTab('flows');
                          setAutomationsSection('chatbot');
                        }}
                        className={`w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-sm transition-colors text-left apple-press ${
                          active && automationsSection === 'chatbot'
                            ? 'bg-white/[0.06] text-white font-medium'
                            : 'text-zinc-400 hover:text-white hover:bg-white/[0.03]'
                        }`}
                      >
                        <MessageSquare className="w-4 h-4 shrink-0" />
                        <span className="whitespace-nowrap">Chatbot</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingFlowId(null);
                          setTab('flows');
                          setAutomationsSection('instagram');
                        }}
                        className={`w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-sm transition-colors text-left apple-press ${
                          active && automationsSection === 'instagram'
                            ? 'bg-white/[0.06] text-white font-medium'
                            : 'text-zinc-400 hover:text-white hover:bg-white/[0.03]'
                        }`}
                      >
                        <Workflow className="w-4 h-4 shrink-0" />
                        <span className="whitespace-nowrap">Flow builder</span>
                      </button>
                    </div>
                    </div>
                  </div>
                </div>
              );
            }
            if (item.id === 'settings' && role === 'admin') {
              return (
                <div key={item.id} style={{ ['--at' as string]: at }}>
                  <button
                    {...railHoverProps(item.id, item.label)}
                    onClick={() => {
                      rail.current?.close();
                      if (!sidebarOpen) {
                        setTab('settings');
                        return;
                      }
                      if (tab !== 'settings') {
                        setTab('settings');
                        setSettingsMenuOpen(true);
                      } else {
                        setSettingsMenuOpen((v) => !v);
                      }
                    }}
                    aria-expanded={sidebarOpen ? settingsMenuOpen : undefined}
                    className={`w-full h-9 rounded-xl flex items-center px-[11px] gap-2.5 apple-press overflow-hidden ${
                      active
                        ? 'bg-white/[0.08] text-white font-medium rail-on'
                        : 'text-zinc-300 hover:bg-white/[0.04] hover:text-white'
                    }`}
                  >
                    <RailIcon icon={Icon} kind={iconKind(item.id)} active={active} />
                    <span className="side-word text-sm whitespace-nowrap">{item.label}</span>
                    <span className="side-word ml-auto text-zinc-400">
                      <ChevronRight className={`side-turn w-4 h-4 ${settingsMenuOpen ? 'rotate-90' : ''}`} />
                    </span>
                  </button>
                  <div className="side-sub" data-open={sidebarOpen && settingsMenuOpen}>
                    <div>
                    <div className="pl-2 pt-0.5 space-y-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setTab('settings');
                          setSettingsSection('general');
                        }}
                        className={`w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-sm transition-colors text-left apple-press ${
                          active && settingsSection === 'general'
                            ? 'bg-white/[0.06] text-white font-medium'
                            : 'text-zinc-400 hover:text-white hover:bg-white/[0.03]'
                        }`}
                      >
                        <SlidersHorizontal className="w-4 h-4 shrink-0" />
                        <span className="whitespace-nowrap">General & Setup</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTab('settings');
                          setSettingsSection('channels');
                        }}
                        className={`w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-sm transition-colors text-left apple-press ${
                          active && settingsSection === 'channels'
                            ? 'bg-white/[0.06] text-white font-medium'
                            : 'text-zinc-400 hover:text-white hover:bg-white/[0.03]'
                        }`}
                      >
                        <Radio className="w-4 h-4 shrink-0" />
                        <span className="whitespace-nowrap">Channels</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTab('settings');
                          setSettingsSection('chat-editor');
                        }}
                        className={`w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-sm transition-colors text-left apple-press ${
                          active && settingsSection === 'chat-editor'
                            ? 'bg-white/[0.06] text-white font-medium'
                            : 'text-zinc-400 hover:text-white hover:bg-white/[0.03]'
                        }`}
                      >
                        <MessageSquare className="w-4 h-4 shrink-0" />
                        <span className="whitespace-nowrap">Chat Editor</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTab('settings');
                          setSettingsSection('updates');
                        }}
                        className={`w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-sm transition-colors text-left apple-press ${
                          active && settingsSection === 'updates'
                            ? 'bg-white/[0.06] text-white font-medium'
                            : 'text-zinc-400 hover:text-white hover:bg-white/[0.03]'
                        }`}
                      >
                        <Newspaper className="w-4 h-4 shrink-0" />
                        <span className="whitespace-nowrap">Updates</span>
                      </button>
                      {bannersOn && (
                        <button
                          type="button"
                          onClick={() => {
                            setTab('settings');
                            setSettingsSection('banners');
                          }}
                          className={`w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-sm transition-colors text-left apple-press ${
                            active && settingsSection === 'banners'
                              ? 'bg-white/[0.06] text-white font-medium'
                              : 'text-zinc-400 hover:text-white hover:bg-white/[0.03]'
                          }`}
                        >
                          <Megaphone className="w-4 h-4 shrink-0" />
                          <span className="whitespace-nowrap">Website banners</span>
                        </button>
                      )}
                    </div>
                    </div>
                  </div>
                </div>
              );
            }
            return (
              <button
                key={item.id}
                style={{ ['--at' as string]: at }}
                {...railHoverProps(item.id, item.label)}
                onClick={() => {
                  rail.current?.close();
                  if (item.id === 'settings' && role === 'agent') {
                    setSettingsSection('chat-editor');
                  }
                  setTab(item.id as Tab);
                }}
                className={`h-9 rounded-xl flex items-center px-[11px] gap-2.5 apple-press ${
                  item.id === 'inbox' ? (sidebarOpen ? 'nb-row' : 'nb-row-folded') : 'overflow-hidden'
                } ${active
                    ? 'bg-white/[0.08] text-white font-medium rail-on'
                    : 'text-zinc-300 hover:bg-white/[0.04] hover:text-white'
                  } relative`}
              >
                <span className="nb-inbox relative inline-flex shrink-0">
                  <RailIcon icon={Icon} kind={iconKind(item.id)} active={active} />
                  {item.id === 'inbox' && !sidebarOpen && <BellCount count={inboxNews} />}
                </span>
                <span className="side-word text-sm whitespace-nowrap">{item.label}</span>
                {item.id === 'inbox' && inboxNews > 0 && <span className="sr-only">{inboxNews} unread</span>}
                {item.id === 'inbox' && sidebarOpen && <BellCount count={inboxNews} inRow />}
              </button>
            );
          })}
        </div>

        <div className="w-full flex flex-col gap-1.5 shrink-0 pt-2.5 border-t border-white/[0.06]">
        <div className="w-full">
          <NotificationBell
            panelClass="absolute left-full ml-2.5 bottom-0"
            buttonClass={`apple-press h-9 rounded-xl flex items-center text-zinc-300 hover:bg-white/[0.04] hover:text-white transition-colors w-full px-[9px] gap-2 ${sidebarOpen ? 'nb-row' : 'nb-row-folded'}`}
            label="Notifications"
            folded={!sidebarOpen}
            projectId={projectId}
            projectName={projects.find((p) => p.id === projectId)?.name}
            manyProjects={projects.length > 1}
            allProjects={bellAll}
            onAllProjects={chooseBellAll}
            onOpen={openFromBell}
            onUnreadMessages={setInboxUnread}
          />
        </div>

        <div ref={profileRef} className="relative w-full">
          {(profileOpen || profileShown) && renderDesktopProfile()}

          <button
            type="button"
            data-tour="profile-status"
            onClick={() => setProfileOpen((v) => !v)}
            aria-haspopup="dialog"
            aria-expanded={profileOpen}
            title={sidebarOpen ? undefined : `${username} · Account & Theme`}
            className={`apple-press w-full h-10 rounded-xl flex items-center gap-2.5 transition-colors overflow-hidden ${profileOpen ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
              } px-[3px]`}
          >
            <div className="relative w-8 h-8 shrink-0 rounded-full bg-emerald-900/60 border border-emerald-700/60 flex items-center justify-center text-xs font-semibold text-emerald-300 uppercase">
              {avatarUrl ? (
                <img src={avatarSmall ?? ''} alt={username} className="w-full h-full rounded-full object-cover" />
              ) : (
                username.charAt(0)
              )}
              <span className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ${statusDot} border-2 border-[#141416]`} />
            </div>
            <span className="side-word text-xs font-medium text-zinc-200 truncate">{username}</span>
          </button>
        </div>
        </div>
      </aside>
      <RailPops
        ref={rail}
        off={sidebarOpen}
        projects={projects}
        projectId={projectId}
        onSelectProject={selectProject}
        projectButton={projectBtnRef}
        quietFocus={quietFocus}
        subItems={railSubItems}
      />

      <QuickSearch
        projectId={projectId}
        pages={quickPages}
        onOpenChat={(subId) => {
          setOpenedContact(null);
          setInboxBackTo(null);
          setSelectedContactId(null);
          window.setTimeout(() => setSelectedContactId(subId), 0); // also when it was the last one
          setTab('inbox');
        }}
      />
      <NotificationPrompt />
      {recoveryEmail && <RecoveryEmailDialog onClose={() => setRecoveryEmail(false)} />}
      {phoneCode && <TwoFactorDialog onClose={() => setPhoneCode(false)} />}
      {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
      {/* Main Content Area */}
      {tab === 'inbox' ? (
        <LiveInbox
          key={`${projectId}-${startWork?.at ?? 0}`}
          projectId={projectId}
          initialSubscriberId={selectedContactId ?? keptValue<string>('inbox.chat') ?? null}
          startList={startList === 'tickets' ? null : startList}
          startPerson={startWork?.tab === 'inbox' ? startWork.person : null}
          initialContact={openedContact}
          backTo={inboxBackTo ? { label: inboxBackTo.label, go: () => setTab(inboxBackTo.tab) } : null}
          onBackToList={() => setInboxBackTo(null)}
          onConnectChannel={
            role === 'admin'
              ? () => {
                  setTab('settings');
                  setSettingsSection('channels');
                }
              : undefined
          }
          onOpenHelpArticle={
            role === 'admin'
              ? (id) => {
                  setHelpArticleToOpen(id);
                  setTab('help-center');
                }
              : undefined
          }
        />
      ) : tab === 'tickets' ? (
        // Like the Inbox: its own full-height cards, not one scrolling page.
        <TicketsPage
          key={`${projectId}-${startWork?.at ?? 0}`}
          projectId={projectId}
          startOnList={startList === 'tickets'}
          startPerson={startWork?.tab === 'tickets' ? startWork.person : null}
          startFolder={startWork?.tab === 'tickets' ? startWork.folder : undefined}
          canDelete={role === 'admin'}
          onOpenChat={(contact, row) =>
            zoomIntoChat(contact.subscriber_id, row, () => {
              setOpenedContact(contact);
              setSelectedContactId(contact.subscriber_id);
              setInboxBackTo({ tab: 'tickets', label: 'Tickets', row });
              setTab('inbox');
            })
          }
          onEditTeams={
            role === 'admin'
              ? () => {
                  setSettingsSection('general');
                  setTab('settings');
                }
              : undefined
          }
        />
      ) : (role === 'admin' || canAgentChatEditor) && tab === 'settings' && (role === 'agent' || settingsSection === 'chat-editor') ? (
        <ProjectSettings
          projectId={projectId}
          role={role}
          section={role === 'agent' ? 'chat-editor' : settingsSection}
          onSectionChange={setSettingsSection}
          onProjectChanged={loadProjects}
        />
      ) : role === 'admin' && tab === 'contacts' ? (
        // The list scrolls inside its own card, as on the Tickets page.
        <main data-vt="page" className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#141416] border border-[#262629] rounded-xl p-3 md:p-6 overflow-hidden">
          <ContactsPage
            key={projectId ?? 0}
            projectId={projectId}
            onDeleted={(ids) => {
              const gone = new Set(ids);
              setContacts((cur) => cur.filter((c) => !gone.has(c.subscriber_id)));
              setSelectedContactId((cur) => (cur && gone.has(cur) ? null : cur));
            }}
            onTagged={(ids, tag, removed) => {
              const changed = new Set(ids);
              setContacts((cur) =>
                cur.map((c) => {
                  if (!changed.has(c.subscriber_id)) return c;
                  const others = (c.tags ?? []).filter((t) => t !== tag);
                  return { ...c, tags: removed ? others : [...others, tag] };
                }),
              );
            }}
            onTagRenamed={(from, to) =>
              setContacts((cur) =>
                cur.map((c) => {
                  if (!c.tags?.includes(from)) return c;
                  const tags = c.tags.flatMap((t) => (t !== from ? [t] : to ? [to] : []));
                  return { ...c, tags: [...new Set(tags)] };
                }),
              )
            }
            contacts={contacts}
            loading={contactsOf !== projectId}
            search={contactSearch}
            onSearch={setContactSearch}
            onOpen={(id) =>
              zoomIntoChat(id, `c:${id}`, () => {
                setOpenedContact(contacts.find((c) => c.subscriber_id === id) ?? null);
                setSelectedContactId(id);
                setInboxBackTo({ tab: 'contacts', label: 'Contacts', row: `c:${id}` });
                setTab('inbox');
              })
            }
          />
        </main>
      ) : (
        <main data-vt="page" data-zoom-scroll className="flex-1 min-w-0 min-h-0 bg-[#141416] border border-[#262629] rounded-xl p-4 md:p-6 overflow-y-auto overflow-x-hidden no-scrollbar relative">
          <div key={`${tab}-${projectId}`} className="apple-enter">
            {role === 'admin' && tab === 'dashboard' && summaryError && (
              <div className="py-16 text-center text-sm text-rose-300">
                Could not load dashboard summary. Please refresh or try again.
              </div>
            )}
            {role === 'admin' && tab === 'dashboard' && !summaryError && !summary && (
              <BonePage label="Loading dashboard" />
            )}
            {role === 'admin' && tab === 'dashboard' && summary && (
              <OverviewDashboard
                projectId={projectId}
                summary={summary}
                onOpenThread={(subId) => {
                  setSelectedContactId(subId);
                  setInboxBackTo({ tab: 'dashboard', label: 'Dashboard' });
                  setTab('inbox');
                }}
                onOpenList={(list) => {
                  setSelectedContactId(null);
                  setOpenedContact(null);
                  setStartList(list);
                  setTab(list === 'tickets' ? 'tickets' : 'inbox');
                }}
              />
            )}

            {tab === 'flows' && automationsSection === 'chatbot' && (
              <ChatbotAutomationsPage
                projectId={projectId}
                section={automationsSection}
                onSectionChange={setAutomationsSection}
              />
            )}


            {tab === 'flows' && automationsSection === 'instagram' && (
              <>
                <AutomationsTabs section="instagram" onChange={setAutomationsSection} />
                <AutomationsPage
                  flows={flows}
                  onCreate={handleCreateFlow}
                  loading={flowsOf !== projectId}
                  onOpen={(id) => zoomIntoFlow(id, () => setEditingFlowId(id))}
                  onDelete={async (f) => {
                    await api(`/api/flows/${f.id}`, { method: 'DELETE' });
                    setFlows((prev) => prev.filter((item) => item.id !== f.id));
                  }}
                />
              </>
            )}

            {tab === 'knowledge' && (
              <KnowledgePage
                projectId={projectId}
                onOpenHelpArticle={
                  role === 'admin'
                    ? (id) => {
                        setHelpArticleToOpen(id);
                        setTab('help-center');
                      }
                    : undefined
                }
              />
            )}

            {role === 'admin' && tab === 'help-center' && (
              <ChunkErrorBoundary>
                <Suspense fallback={<BonePage tiles={0} />}>
                  <HelpCenterPage
                    projectId={projectId}
                    projectName={currentProject?.name}
                    openArticleId={helpArticleToOpen}
                    onArticleOpened={() => setHelpArticleToOpen(null)}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}

            {role === 'admin' && tab === 'reports' && <ReportsPage projectId={projectId} />}


            {role === 'admin' && tab === 'projects' && (
              <ProjectsPage
                projects={isAdmin ? projects : projects.filter((p) => p.can_manage)}
                isAdmin={isAdmin}
                currentId={projectId}
                onSelect={(id) => {
                  selectProject(id);
                  setTab('dashboard');
                }}
                onOpenSettings={(id) => {
                  selectProject(id);
                  setTab('settings');
                }}
                onOpenNeedsReply={(id) => {
                  if (id !== projectId) selectProject(id);
                  setSelectedContactId(null);
                  setOpenedContact(null);
                  setStartList('needs_reply');
                  setTab('inbox');
                }}
                onChanged={loadProjects}
              />
            )}

            {isAdmin && tab === 'team' && (
              <TeamPage projects={projects} projectName={currentProject?.name} currentUsername={username} showActivity={mainAdmin} onOpenWork={openWork} />
            )}

            {!isAdmin && tab === 'team' && (
              <AgentTeamPage
                manager={role === 'admin'}
                projectName={currentProject?.name}
                currentUsername={username}
                onOpenWork={openWork}
              />
            )}

            {role === 'admin' && tab === 'settings' && settingsSection === 'channels' && (
              <ChannelsPage projectId={projectId} onSectionChange={setSettingsSection} showBanners={bannersOn} />
            )}

            {role === 'admin' && tab === 'settings' && settingsSection === 'updates' && (
              <UpdatesPage projectId={projectId} onSectionChange={setSettingsSection} showBanners={bannersOn} />
            )}

            {role === 'admin' && tab === 'settings' && settingsSection === 'banners' && bannersOn && (
              <BannersPage projectId={projectId} onSectionChange={setSettingsSection} />
            )}

            {(role === 'admin' || canAgentChatEditor) && tab === 'settings' && !(role === 'admin' && (settingsSection === 'channels' || settingsSection === 'updates' || (settingsSection === 'banners' && bannersOn))) && (
              <ProjectSettings
                projectId={projectId}
                role={role}
                section={role === 'agent' ? 'chat-editor' : settingsSection === 'banners' ? 'general' : settingsSection}
                onSectionChange={setSettingsSection}
                onProjectChanged={loadProjects}
              />
            )}
          </div>
          {/* Thin scrollbar that takes no width (same as the Inbox). */}
          <OverlayScrollbar keep="page" />
        </main>
      )}

      {/* Mobile Bottom Navigation Bar */}
      {navItems.length > 1 && (
        <nav
          aria-label="Primary"
          style={{ paddingBottom: 'max(0.25rem, env(safe-area-inset-bottom))' }}
          className="relative flex md:hidden items-center bg-[#141416] border border-[#262629] rounded-xl shrink-0 px-1.5 pt-1 gap-1"
        >
          <SlidingPill activeKey={moreActive ? 'more' : tab} className="!rounded-lg bg-[#262629]" />
          {phoneTabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  if (item.id === 'settings' && role === 'agent') {
                    setSettingsSection('chat-editor');
                  }
                  setTab(item.id as Tab);
                }}
                aria-current={active ? 'page' : undefined}
                data-active={active}
                className={`relative z-10 flex-1 min-w-0 min-h-[44px] py-1 px-1 rounded-lg flex flex-col items-center justify-center gap-0.5 apple-press ${active ? 'text-white rail-on' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
              >
                <span className="nb-inbox relative inline-flex">
                  <RailIcon icon={Icon} kind={iconKind(item.id)} active={active} />
                  {item.id === 'inbox' && <BellCount count={inboxNews} />}
                </span>
                {item.id === 'inbox' && inboxNews > 0 && <span className="sr-only">{inboxNews} unread</span>}
                <span className="text-[10px] leading-tight whitespace-nowrap truncate max-w-full">{item.label}</span>
              </button>
            );
          })}
          {moreTabs.length > 0 && (
            <button
              type="button"
              onClick={() => setMobileMoreOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={mobileMoreOpen}
              aria-label={moreActiveItem ? `More pages, now on ${moreActiveItem.label}` : 'More pages'}
              data-active={moreActive}
              className={`relative z-10 flex-1 min-w-0 min-h-[44px] py-1 px-1 rounded-lg flex flex-col items-center justify-center gap-0.5 apple-press ${moreActive ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
            >
              {/* Always "More", only lit on its pages: otherwise nobody finds the list again. */}
              <MoreHorizontal className="w-4 h-4 shrink-0" />
              <span className="text-[10px] leading-tight whitespace-nowrap truncate max-w-full">More</span>
            </button>
          )}
        </nav>
      )}
      <MobileBottomSheet open={mobileMoreOpen} onClose={() => setMobileMoreOpen(false)} title="All pages">
        <div className="grid grid-cols-3 gap-2 pb-1">
          {moreTabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'settings' && role === 'agent') {
                    setSettingsSection('chat-editor');
                  }
                  setTab(item.id as Tab);
                  setMobileMoreOpen(false);
                }}
                aria-current={active ? 'page' : undefined}
                className={`apple-press min-h-[72px] rounded-2xl border flex flex-col items-center justify-center gap-1.5 px-1 ${active ? 'bg-white/[0.1] border-white/[0.16] text-white' : 'bg-white/[0.04] border-white/[0.06] text-zinc-300 hover:text-white'}`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-medium text-center leading-tight">{item.label}</span>
              </button>
            );
          })}
        </div>
      </MobileBottomSheet>
    </div>
  );
}
