import { Component, Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Lenis from 'lenis';
import { stopSending } from './outbox';
import { zoomBackToRow, zoomIntoChat, zoomIntoFlow } from './zoomTransition';
import { forgetReload, keptValue, useKeptState } from './reloadMemory';
import { BoneApp, BonePage } from './components/Skeleton';
import LoginPage from './components/LoginPage';
import ChangePasswordDialog from './components/ChangePasswordDialog';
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
  LayoutDashboard,
  Workflow,
  MessageCircle,
  Users,
  Settings as SettingsIcon,
  LogOut,
  KeyRound,
  PanelLeftOpen,
  PanelLeftClose,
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
  Radio,
  ChevronDown,
  ChevronRight,
  Download,
  MessageSquare,
  SlidersHorizontal,
  Trash2,
  MoreHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Contrast, Palette } from 'lucide-react';
import { usePhotoColour } from './photoColour';
import { ChatThemeNow, ChatThemePickerHost, openChatThemePicker } from './components/chatThemes';
import { api, getProjectId, jsonBody, setProjectId as storeProjectId, type ProjectSummary } from './api';
import { DarkSelect } from './components/DarkSelect';
import { MobileBottomSheet } from './components/MobileBottomSheet';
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
import { LiveInbox, type OpenedContact } from './components/LiveInbox';
import OverlayScrollbar from './components/OverlayScrollbar';
import { OverviewDashboard } from './components/OverviewDashboard';
import { ProjectSettings, type SettingsSection } from './components/ProjectSettings';
import { ChannelsPage } from './components/ChannelsPage';
import { ProjectsPage } from './components/ProjectsPage';
import { ReportsPage } from './components/ReportsPage';
import { TeamPage } from './components/TeamPage';
import { AgentTeamPage } from './components/AgentTeamPage';
import { TicketsPage } from './components/TicketsPage';
import { NotificationBell } from './components/NotificationBell';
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
type ThemeMode = 'light' | 'dark' | 'system';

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

type RailSubItem = { label: string; icon: typeof MessageSquare; active: boolean; go: () => void };

export default function App() {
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

  const [authed, setAuthed] = useState<boolean | null>(null);
  const [role, setRole] = useState<UserRole>('admin');
  const [username, setUsername] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const photoColour = usePhotoColour(avatarUrl);
  // Away: no new chats come to you, and you don't show as online on the website.
  const [away, setAway] = useState(false);
  const [awayBusy, setAwayBusy] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginZoomOut, setLoginZoomOut] = useState(false);
  const [loginHappy, setLoginHappy] = useState(false);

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
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [railHover, setRailHover] = useState<
    { id: string; label: string; top: number; left: number; items?: RailSubItem[] } | null
  >(null);
  const railHideTimer = useRef<number | null>(null);
  useEffect(() => {
    if (sidebarOpen) setRailHover(null);
  }, [sidebarOpen]);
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
  useEffect(() => {
    if (tab !== 'inbox') setInboxBackTo(null);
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
  const [installPrompt, setInstallPrompt] = useState<{ prompt: () => Promise<void> } | null>(null);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [projectId, setProjectIdState] = useState<number | null>(null);

  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [contactSearch, setContactSearch] = useKeptState('contacts.search', '');
  const [profileOpen, setProfileOpen] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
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
  const mobileProfileRef = useRef<HTMLDivElement | null>(null);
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
    if (!profileOpen && !mobileProfileOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileOpen(false);
      }
      if (mobileProfileRef.current && !mobileProfileRef.current.contains(target)) {
        setMobileProfileOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProfileOpen(false);
        setMobileProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [profileOpen, mobileProfileOpen]);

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
    if (!authed) return;
    void getWebPushEnabled().then(setPushOn);
  }, [authed, profileOpen, mobileProfileOpen]);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as unknown as { prompt: () => Promise<void> });
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  useEffect(() => {
    if (authed === false) {
      if (window.location.pathname !== '/' && !window.location.search) {
        window.history.replaceState(null, '', '/');
      }
      return;
    }
    if (!authed) return;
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
  }, [authed, tab, editingFlowId, settingsSection, automationsSection]);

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
    if (role === 'agent' && !['inbox', 'tickets', 'team', 'settings'].includes(tab)) {
      setTab('inbox');
    }
  }, [role, tab]);

  const loadMe = useCallback(async (asked?: Promise<Response>) => {
    try {
      const r = await (asked ?? fetch('/api/auth/me'));
      if (!r.ok) {
        setAuthed(false);
        return;
      }
      const data = await r.json().catch(() => null);
      const nextRole = data?.role === 'agent' ? 'agent' : 'admin';
      setRole(nextRole);
      if (data?.username) setUsername(data.username);
      setAvatarUrl(data?.avatar_url || null);
      void fetch('/api/inbox/away')
        .then((a) => (a.ok ? a.json() : null))
        .then((a) => setAway(Boolean(a?.away)))
        .catch(() => undefined);
      if (nextRole === 'agent' && !['inbox', 'tickets', 'team', 'settings'].includes(parsePath().tab)) {
        setTab('inbox');
      }
      setAuthed(true);
    } catch {
      setAuthed(false);
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const selectProject = useCallback((id: number) => {
    storeProjectId(id);
    setProjectIdState(id);
    setEditingFlowId(null);
    setSelectedContactId(null);
  }, []);

  const [inboxUnread, setInboxUnread] = useState(0);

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
    (pid: number, subId: string) => {
      if (pid !== projectId) selectProject(pid);
      setSelectedContactId(null);
      setTab('inbox');
      window.setTimeout(() => setSelectedContactId(subId), 0);
    },
    [projectId, selectProject],
  );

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
  }, [authed, role, tab, projectId]);

  useEffect(() => {
    if (!authed || projectId === null || role !== 'admin') return;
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
  }, [authed, role, tab, projectId, editingFlowId === null]);

  useEffect(() => {
    setContacts([]);
  }, [projectId]);

  useEffect(() => {
    if (!authed || projectId === null || role !== 'admin') return;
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
  }, [authed, role, tab, contactSearch, projectId]);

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

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }).catch(() => null);
    if (!res) {
      setLoginError('Couldn’t reach the server. Check your internet and try again.');
    } else if (res.ok) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      // The account loads while the robot nods and zooms out, so the goodbye costs no extra wait.
      const me = fetch('/api/auth/me');
      me.catch(() => undefined);
      setLoginHappy(true);
      if (!reduced) {
        await new Promise((r) => window.setTimeout(r, 420));
        setLoginZoomOut(true);
        await new Promise((r) => window.setTimeout(r, 360));
      }
      setAvatarUrl(null);
      await loadMe(me);
      setLoginZoomOut(false);
      setLoginHappy(false);
    } else if (res.status === 429) {
      const data = await res.json().catch(() => null);
      setLoginError(typeof data?.detail === 'string' ? data.detail : 'Too many attempts. Try again later.');
    } else {
      setLoginError('Invalid credentials');
    }
  };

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
    enabled: Boolean(authed),
    tab,
    username,
    openThread: (subId) => {
      setSelectedContactId(null);
      window.setTimeout(() => setSelectedContactId(subId), 0); // re-open even if it was the last one
      setTab('inbox');
    },
  });

  if (authed === null) {
    return (
      // At "/" nobody is signed in yet, most likely: the login page is next, not the app.
      window.location.pathname === '/' ? <div className="min-h-dvh bg-[#0a0a0a]" /> : <BoneApp />
    );
  }

  if (!authed) {
    return (
      <LoginPage
        username={username}
        setUsername={setUsername}
        password={password}
        setPassword={setPassword}
        error={loginError}
        happy={loginHappy}
        leaving={loginZoomOut}
        onSubmit={handleLogin}
      />
    );
  }

  const handleLogout = async () => {
    stopSending();
    await fetch('/api/auth/logout', { method: 'POST' });
    setAuthed(false);
    setRole('admin');
    setAvatarUrl(null);
    setPassword('');
    setProfileOpen(false);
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
  const MoreActiveIcon = moreActiveItem?.icon;

  const avatarInput = (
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

  // The account card on computers: one flat list. Phones keep the sheet below.
  const menuRow =
    'w-full h-[38px] px-2.5 rounded-xl flex items-center gap-3 text-left text-[13px] text-zinc-200 hover:bg-white/[0.06] transition-colors';
  const menuIcon = 'w-4 h-4 shrink-0 text-zinc-400';
  const menuIconFor = (on: boolean) =>
    `w-4 h-4 shrink-0 transition-colors duration-200 ${on ? 'text-emerald-400' : 'text-zinc-500'}`;
  /** The small one-time movement of the switch that was just used. */
  const moved = (name: string, on: boolean, how: string) =>
    justSet === `${name}-${on}` ? `profile-${how}` : '';
  const menuLine = <div className="h-px mx-2.5 my-1.5 bg-white/[0.07]" />;

  const renderDesktopProfile = () => (
    <div
      role="dialog"
      aria-label="Your account"
      className={`profile-pop ${profileOpen ? '' : 'is-closing'} absolute left-full ml-4 bottom-0 z-50 w-[300px] rounded-[20px] border border-white/[0.09] bg-[#1c1c1f] shadow-2xl p-2`}
    >
      {avatarInput}

      <div aria-hidden className="profile-wash" style={{ ['--photo' as string]: photoColour }} />
      <div className="relative flex items-center gap-3 px-2.5 pt-2.5 pb-2.5">
        <button
          type="button"
          disabled={uploadingAvatar}
          onClick={() => avatarInputRef.current?.click()}
          title={avatarUrl ? 'Change photo' : 'Upload photo'}
          aria-label={avatarUrl ? 'Change photo' : 'Upload photo'}
          className="group relative w-12 h-12 shrink-0 rounded-full bg-emerald-500/15 flex items-center justify-center text-lg font-semibold text-emerald-300 uppercase focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/50 disabled:opacity-60"
        >
          {avatarUrl ? (
            <img src={avatarUrl} alt="" className="w-full h-full rounded-full object-cover" />
          ) : (
            username.charAt(0)
          )}
          <span className="absolute inset-0 rounded-full bg-black/55 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity flex items-center justify-center">
            <Camera className="w-4 h-4" style={{ color: '#fff' }} />
          </span>
          <span key={String(away)} aria-hidden className={`${moved('chats', !away, 'bump')} absolute bottom-0 right-0 w-3 h-3 rounded-full ${statusDot} transition-colors duration-300 shadow-[0_0_0_2.5px_var(--profile-bg)]`} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-white truncate leading-5">{username}</div>
          <div className="flex items-center gap-1.5 mt-0.5 text-xs text-zinc-400 leading-4">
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
        </div>
        {avatarUrl && (
          <button
            type="button"
            title="Remove photo"
            aria-label="Remove photo"
            onClick={() => void removeAvatar()}
            className="w-7 h-7 rounded-lg text-zinc-500 hover:text-rose-300 hover:bg-white/[0.06] flex items-center justify-center transition-colors shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {menuLine}

      <label
        className={`${menuRow} cursor-pointer`}
        title={
          away
            ? 'You get no new chats and show as away on the website.'
            : 'Turn off for lunch or a meeting: new chats go to your teammates.'
        }
      >
        <MessageCircle key={`c${away}`} className={`${menuIconFor(!away)} ${moved('chats', !away, 'bump')}`} />
        <span className="flex-1">Take new chats</span>
        <Switch small checked={!away} label="Take new chats" disabled={awayBusy} onChange={(next) => {
          setJustSet(`chats-${next}`);
          void toggleAway();
        }} />
      </label>
      {webPushSupported() && (
        <label className={`${menuRow} cursor-pointer`}>
          <Bell key={`p${pushOn}`} className={`${menuIconFor(pushOn)} ${moved('push', pushOn, pushOn ? 'ring' : 'bump')}`} />
          <span className="flex-1">Push alerts</span>
          {pushOn && (
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void testPush()}
              className="text-xs text-zinc-400 hover:text-white transition-colors disabled:opacity-50"
            >
              Send test
            </button>
          )}
          <Switch
            small
            checked={pushOn}
            label="Push alerts"
            onChange={(next) => {
              setJustSet(`push-${next}`);
              void togglePush(next);
            }}
          />
        </label>
      )}
      {pushNote && (
        <div
          role="status"
          className={`pl-[38px] pr-2.5 pb-1.5 text-xs leading-snug ${pushOn ? 'text-emerald-400' : 'text-amber-400'}`}
        >
          {pushNote}
        </div>
      )}
      <label className={`${menuRow} cursor-pointer`}>
        {soundOn ? (
          <Volume2 className={`${menuIconFor(true)} ${moved('sound', true, 'bump')}`} />
        ) : (
          <VolumeX className={`${menuIconFor(false)} ${moved('sound', false, 'bump')}`} />
        )}
        <span className="flex-1">Message sound</span>
        <Switch
          small
          checked={soundOn}
          label="Message sound"
          onChange={(next) => {
            setJustSet(`sound-${next}`);
            setSoundOn(next);
            setNotifySoundEnabled(next);
          }}
        />
      </label>

      {menuLine}

      <div className="h-[38px] px-2.5 flex items-center gap-3 text-[13px] text-zinc-200">
        <Contrast className={menuIcon} />
        <span className="flex-1">Appearance</span>
        <div role="radiogroup" aria-label="Appearance" className="relative flex rounded-lg bg-white/[0.05] p-0.5">
          <span
            aria-hidden
            className="profile-thumb absolute top-0.5 left-0.5 w-8 h-6 rounded-md"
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
                className={`relative w-8 h-6 rounded-md flex items-center justify-center transition-colors ${active
                  ? 'text-white'
                  : 'text-zinc-500 hover:text-zinc-200'
                  }`}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            );
          })}
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          setProfileOpen(false);
          openChatThemePicker();
        }}
        className={menuRow}
      >
        <Palette className={`${menuIcon} pi-palette`} />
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
          className={menuRow}
        >
          <Download className={menuIcon} />
          <span className="flex-1">Install app</span>
        </button>
      )}

      {menuLine}

      <button
        type="button"
        onClick={() => {
          setProfileOpen(false);
          setChangingPassword(true);
        }}
        className={menuRow}
      >
        <KeyRound className={`${menuIcon} pi-key`} />
        <span className="flex-1">Change password</span>
      </button>
      <button
        type="button"
        onClick={() => {
          setProfileOpen(false);
          void handleLogout();
        }}
        className="w-full h-[38px] px-2.5 rounded-xl flex items-center gap-3 text-left text-[13px] text-rose-300 hover:bg-rose-500/15 transition-colors"
      >
        <LogOut className="w-4 h-4 shrink-0 pi-out" />
        <span className="flex-1">Sign out</span>
      </button>
    </div>
  );

  const renderProfileSheet = () => (
    <div
      role="menu"
      className="w-full space-y-3 px-1 pb-1"
    >
      {avatarInput}

      {/* Profile Header */}
      <div className="flex items-center gap-3 px-1">
        <button
          type="button"
          disabled={uploadingAvatar}
          onClick={() => avatarInputRef.current?.click()}
          title={avatarUrl ? 'Change photo' : 'Upload photo'}
          className="group relative w-11 h-11 shrink-0 rounded-full bg-emerald-900/60 border border-emerald-700/60 flex items-center justify-center text-sm font-semibold text-emerald-300 uppercase focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:opacity-60"
        >
          {avatarUrl ? (
            <img src={avatarUrl} alt={username} className="w-full h-full rounded-full object-cover" />
          ) : (
            username.charAt(0)
          )}
          <span className="absolute inset-0 rounded-full bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            <Camera className="w-4 h-4 text-white" />
          </span>
          <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[#16171b] border border-white/15 flex items-center justify-center shadow">
            <Camera className="w-2.5 h-2.5 text-zinc-200" />
          </span>
        </button>

        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-white truncate">{username}</div>
          <div className="flex items-center gap-1.5 mt-0.5">
            <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-[10px] font-medium text-emerald-300 capitalize">
              {role}
            </span>
            {uploadingAvatar && <span className="text-[10.5px] text-zinc-400">Uploading…</span>}
          </div>
        </div>

        {avatarUrl && (
          <button
            type="button"
            title="Remove photo"
            aria-label="Remove photo"
            onClick={() => void removeAvatar()}
            className="w-7 h-7 rounded-lg text-zinc-500 hover:text-rose-300 hover:bg-white/[0.06] flex items-center justify-center transition-colors shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Push Alerts Card */}
      <div className="rounded-2xl bg-white/[0.04] border border-white/[0.06] p-3 space-y-2.5">
        {webPushSupported() ? (
          <>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${pushOn ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/[0.06] text-zinc-400'}`}>
                  <Bell className="w-3.5 h-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-medium text-white leading-tight">Push alerts</div>
                  <div className="text-[10.5px] text-zinc-400 leading-tight mt-0.5">
                    {pushBusy ? 'Updating…' : pushOn ? 'Active on this device' : 'Off'}
                  </div>
                </div>
              </div>
              <Switch
                checked={pushOn}
                label="Push alerts"
                onChange={(next) => void togglePush(next)}
              />
            </div>

            {pushOn && (
              <button
                type="button"
                disabled={pushBusy}
                onClick={() => void testPush()}
                className="w-full py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-[11px] font-medium text-zinc-200 transition-colors disabled:opacity-50"
              >
                Send test alert
              </button>
            )}

            {pushNote && (
              <div className={`text-[11px] leading-snug px-0.5 ${pushOn ? 'text-emerald-400' : 'text-amber-400'}`}>
                {pushNote}
              </div>
            )}
          </>
        ) : (
          <div className="flex items-start gap-2.5">
            <span className="w-7 h-7 rounded-lg bg-white/[0.06] text-zinc-400 flex items-center justify-center shrink-0">
              <Bell className="w-3.5 h-3.5" />
            </span>
            <div className="text-[11px] text-zinc-400 leading-snug">
              Add HelpAssist to your Home Screen on iOS/Android to enable push alerts.
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.06]">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${soundOn ? 'bg-sky-500/15 text-sky-300' : 'bg-white/[0.06] text-zinc-400'}`}>
              {soundOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white leading-tight">Notification sound</div>
              <div className="text-[10.5px] text-zinc-400 leading-tight mt-0.5">
                {soundOn ? 'Play chime on new messages' : 'Muted'}
              </div>
            </div>
          </div>
          <Switch
            checked={soundOn}
            label="Notification sound"
            onChange={(next) => {
              setSoundOn(next);
              setNotifySoundEnabled(next);
            }}
          />
        </div>

        {installPrompt && (
          <button
            type="button"
            onClick={async () => {
              await installPrompt.prompt();
              setInstallPrompt(null);
            }}
            className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-xs font-medium text-emerald-300 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Install HelpAssist app</span>
          </button>
        )}
      </div>

      {/* Available / Away */}
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={away}
        disabled={awayBusy}
        onClick={() => void toggleAway()}
        title={
          away
            ? 'You get no new chats and show as away on the website. Click to be available again.'
            : 'Going for lunch or a meeting? Set yourself away: new chats go to your teammates.'
        }
        className="apple-press w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.07] transition-colors text-left"
      >
        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${statusDot}`} />
        <span className="flex-1 min-w-0">
          <span className="block text-xs font-medium text-zinc-100">{away ? 'Away' : 'Available'}</span>
          <span className="block text-[10.5px] text-zinc-500 truncate">
            {away ? 'No new chats come to you' : 'New chats can be given to you'}
          </span>
        </span>
        <span
          aria-hidden
          className={`relative w-8 h-[18px] rounded-full transition-colors shrink-0 ${away ? 'bg-amber-500' : 'bg-white/[0.15]'}`}
        >
          <span
            className={`absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white shadow transition-all ${away ? 'left-[16px]' : 'left-[2px]'}`}
          />
        </span>
      </button>

      {/* Appearance */}
      <div className="space-y-1.5">
        <div className="px-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
          Appearance
        </div>
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-white/[0.05] border border-white/[0.07] p-1">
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
                className={`apple-press flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${active
                  ? 'bg-white/[0.14] text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
                  }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setProfileOpen(false);
            setMobileProfileOpen(false);
            openChatThemePicker();
          }}
          className="apple-press w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-zinc-300 hover:text-white hover:bg-white/[0.06] transition-colors"
        >
          <Palette className="w-3.5 h-3.5" />
          <span className="flex-1 text-left">Chat theme</span>
          <span className="text-[11px] text-zinc-500">Inbox wallpaper</span>
        </button>
      </div>

      {/* Sign Out */}
      <div className="pt-1 border-t border-white/[0.07] space-y-1.5">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setProfileOpen(false);
            setMobileProfileOpen(false);
            setChangingPassword(true);
          }}
          className="apple-press w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-medium text-zinc-200 bg-white/[0.05] hover:bg-white/[0.1] transition-colors"
        >
          <KeyRound className="w-3.5 h-3.5" />
          <span>Change password</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setProfileOpen(false);
            setMobileProfileOpen(false);
            void handleLogout();
          }}
          className="apple-press w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-medium text-rose-300 bg-rose-500/[0.06] hover:bg-rose-500/15 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  // Collapsed sidebar: hovering an icon shows its name; Automations and Settings show a
  // small menu of their pages (like macOS). Fixed-positioned so the rail can't clip it.
  const cancelRailHide = () => {
    if (railHideTimer.current) window.clearTimeout(railHideTimer.current);
    railHideTimer.current = null;
  };
  const hideRailSoon = () => {
    cancelRailHide();
    railHideTimer.current = window.setTimeout(() => setRailHover(null), 140);
  };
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
  const showRail = (el: HTMLElement, id: string, label: string) => {
    cancelRailHide();
    const r = el.getBoundingClientRect();
    setRailHover({ id, label, top: r.top + r.height / 2, left: r.right + 14, items: railSubItems(id) });
  };
  const railHoverProps = (id: string, label: string) =>
    sidebarOpen
      ? {}
      : {
          onMouseEnter: (e: { currentTarget: HTMLElement }) => showRail(e.currentTarget, id, label),
          onMouseLeave: hideRailSoon,
          onFocus: (e: { currentTarget: HTMLElement }) => showRail(e.currentTarget, id, label),
          onBlur: hideRailSoon,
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
        <div ref={mobileProfileRef} className="relative flex items-center gap-4 shrink-0">
          <NotificationBell
            panelClass="fixed right-3 top-16"
            buttonClass="apple-press w-8 h-8 rounded-full flex items-center justify-center text-zinc-300 hover:bg-white/[0.06]"
            showProjectName={projects.length > 1}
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
              <img src={avatarUrl} alt={username} className="w-full h-full rounded-full object-cover" />
            ) : (
              username.charAt(0)
            )}
            <span className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ${statusDot} border border-[#141416]`} />
          </button>
          <MobileBottomSheet
            open={mobileProfileOpen}
            onClose={() => setMobileProfileOpen(false)}
            title="Account & Alerts"
          >
            {renderProfileSheet()}
          </MobileBottomSheet>
        </div>
      </header>

      {/* Apple-style Smooth Expand/Collapse Sidebar (Desktop) */}
      <aside
        style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
        className={`hidden md:flex shrink-0 bg-[#141416] border border-[#262629] rounded-xl flex-col py-3 justify-between transition-[width] duration-200 overflow-visible relative z-30 ${sidebarOpen ? 'w-52 px-2.5' : 'w-14 px-2'
          }`}
      >
        {/* Compact rows so open submenus fit; it still scrolls on very short screens. */}
        <div
          className="flex flex-col gap-1 w-full flex-1 min-h-0 overflow-y-auto overflow-x-hidden no-scrollbar pb-3 [&>*]:shrink-0"
        >
          <div className="flex items-center justify-between mb-2 h-9 shrink-0">
            <div
              className={`flex items-center gap-2.5 overflow-hidden transition-all duration-200 ${sidebarOpen ? 'px-1.5 w-auto opacity-100' : 'w-0 opacity-0'
                }`}
            >
              <span className="w-2.5 h-2.5 shrink-0 rounded-full bg-emerald-400" />
              <span className="font-bold text-sm text-white whitespace-nowrap">HelpAssist</span>
            </div>
            <button
              title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              onClick={() => setSidebarOpen((v) => !v)}
              className={`${sidebarOpen ? 'w-10' : 'w-full'} h-9 shrink-0 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] flex items-center justify-center text-zinc-400 hover:text-white apple-press`}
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
              className="mb-2 w-full h-9 shrink-0 rounded-lg bg-[#1c1c1f] border border-[#262629] flex items-center justify-center text-xs font-bold text-white uppercase apple-press"
            >
              {(currentProject?.name ?? '?').charAt(0)}
            </button>
          )}

          <RailIconStyles />
          <ChatThemePickerHost />
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            if (item.id === 'flows') {
              return (
                <div key={item.id} className="space-y-0.5">
                  <button
                    {...railHoverProps(item.id, item.label)}
                    onClick={() => {
                      setRailHover(null);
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
                    className={`w-full h-9 rounded-xl flex items-center apple-press overflow-hidden ${
                      sidebarOpen ? 'px-3 gap-2.5 justify-start' : 'w-full justify-center'
                    } ${
                      active
                        ? 'bg-white/[0.08] text-white font-medium rail-on'
                        : 'text-zinc-300 hover:bg-white/[0.04] hover:text-white'
                    }`}
                  >
                    <RailIcon icon={Icon} kind={iconKind(item.id)} active={active} />
                    <span
                      className={`text-sm whitespace-nowrap transition-opacity duration-150 ${
                        sidebarOpen ? 'opacity-100' : 'opacity-0 w-0 hidden'
                      }`}
                    >
                      {item.label}
                    </span>
                    {sidebarOpen && (
                      <span className="ml-auto text-zinc-400">
                        {automationsMenuOpen ? (
                          <ChevronDown className="w-4 h-4" />
                        ) : (
                          <ChevronRight className="w-4 h-4" />
                        )}
                      </span>
                    )}
                  </button>
                  {sidebarOpen && automationsMenuOpen && (
                    <div className="pl-2 space-y-0.5">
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
                  )}
                </div>
              );
            }
            if (item.id === 'settings' && role === 'admin') {
              return (
                <div key={item.id} className="space-y-0.5">
                  <button
                    {...railHoverProps(item.id, item.label)}
                    onClick={() => {
                      setRailHover(null);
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
                    className={`w-full h-9 rounded-xl flex items-center apple-press overflow-hidden ${
                      sidebarOpen ? 'px-3 gap-2.5 justify-start' : 'w-full justify-center'
                    } ${
                      active
                        ? 'bg-white/[0.08] text-white font-medium rail-on'
                        : 'text-zinc-300 hover:bg-white/[0.04] hover:text-white'
                    }`}
                  >
                    <RailIcon icon={Icon} kind={iconKind(item.id)} active={active} />
                    <span
                      className={`text-sm whitespace-nowrap transition-opacity duration-150 ${
                        sidebarOpen ? 'opacity-100' : 'opacity-0 w-0 hidden'
                      }`}
                    >
                      {item.label}
                    </span>
                    {sidebarOpen && (
                      <span className="ml-auto text-zinc-400">
                        {settingsMenuOpen ? (
                          <ChevronDown className="w-4 h-4" />
                        ) : (
                          <ChevronRight className="w-4 h-4" />
                        )}
                      </span>
                    )}
                  </button>
                  {sidebarOpen && settingsMenuOpen && (
                    <div className="pl-2 space-y-0.5">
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
                  )}
                </div>
              );
            }
            return (
              <button
                key={item.id}
                {...railHoverProps(item.id, item.label)}
                onClick={() => {
                  setRailHover(null);
                  if (item.id === 'settings' && role === 'agent') {
                    setSettingsSection('chat-editor');
                  }
                  setTab(item.id as Tab);
                }}
                className={`h-9 rounded-xl flex items-center apple-press overflow-hidden ${sidebarOpen ? 'px-3 gap-2.5 justify-start' : 'w-full justify-center'
                  } ${active
                    ? 'bg-white/[0.08] text-white font-medium rail-on'
                    : 'text-zinc-300 hover:bg-white/[0.04] hover:text-white'
                  } relative`}
              >
                <RailIcon icon={Icon} kind={iconKind(item.id)} active={active} />
                {item.id === 'inbox' && inboxUnread > 0 && tab !== 'inbox' && (
                  <span aria-label="Unread messages" className="absolute top-1.5 left-6 w-2 h-2 rounded-full bg-[#0a84ff] border border-[#141416]" />
                )}
                <span
                  className={`text-sm whitespace-nowrap transition-opacity duration-150 ${sidebarOpen ? 'opacity-100' : 'opacity-0 w-0 hidden'
                    }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>

        <div className="w-full flex flex-col gap-1.5 shrink-0 pt-2.5 border-t border-white/[0.06]">
        <div className="w-full">
          <NotificationBell
            panelClass="absolute left-full ml-2.5 bottom-0"
            buttonClass={`apple-press h-9 rounded-xl flex items-center text-zinc-300 hover:bg-white/[0.04] hover:text-white transition-colors ${sidebarOpen ? 'w-full px-3 gap-2.5 justify-start' : 'w-full justify-center'}`}
            label={sidebarOpen ? 'Notifications' : undefined}
            showProjectName={projects.length > 1}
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
              } ${sidebarOpen ? 'px-2 justify-start' : 'justify-center'}`}
          >
            <div className="relative w-8 h-8 shrink-0 rounded-full bg-emerald-900/60 border border-emerald-700/60 flex items-center justify-center text-xs font-semibold text-emerald-300 uppercase">
              {avatarUrl ? (
                <img src={avatarUrl} alt={username} className="w-full h-full rounded-full object-cover" />
              ) : (
                username.charAt(0)
              )}
              <span className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ${statusDot} border-2 border-[#141416]`} />
            </div>
            {sidebarOpen && (
              <span className="text-xs font-medium text-zinc-200 truncate">{username}</span>
            )}
          </button>
        </div>
        </div>
      </aside>
      {railHover && !sidebarOpen && (
        <div
          role={railHover.items ? 'menu' : 'tooltip'}
          onMouseEnter={cancelRailHide}
          onMouseLeave={hideRailSoon}
          style={{ top: railHover.top, left: railHover.left }}
          className={`rail-pop fixed z-[60] hidden md:block ${
            railHover.items
              ? 'w-48 p-1.5 rounded-2xl bg-[#1c1c1f]/95 backdrop-blur-xl border border-white/[0.08] shadow-[0_12px_40px_rgba(0,0,0,0.5)]'
              : 'pointer-events-none px-2.5 py-1.5 rounded-lg bg-[#2a2a2e] border border-white/[0.08] shadow-lg text-xs font-medium text-white whitespace-nowrap'
          }`}
        >
          {railHover.items ? (
            <>
              <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                {railHover.label}
              </div>
              {railHover.items.map((sub) => {
                const SubIcon = sub.icon;
                return (
                  <button
                    key={sub.label}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      sub.go();
                      setRailHover(null);
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-xl flex items-center gap-2.5 text-sm text-left transition-colors apple-press ${
                      sub.active
                        ? 'bg-white/[0.08] text-white font-medium'
                        : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <SubIcon className="w-4 h-4 shrink-0" />
                    <span className="whitespace-nowrap">{sub.label}</span>
                  </button>
                );
              })}
            </>
          ) : (
            railHover.label
          )}
        </div>
      )}

      <NotificationPrompt />
      {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
      {/* Main Content Area */}
      {tab === 'inbox' ? (
        <LiveInbox
          key={projectId}
          projectId={projectId}
          initialSubscriberId={selectedContactId ?? keptValue<string>('inbox.chat') ?? null}
          initialContact={openedContact}
          backTo={inboxBackTo ? { label: inboxBackTo.label, go: () => setTab(inboxBackTo.tab) } : null}
          onBackToList={() => setInboxBackTo(null)}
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
          key={projectId}
          projectId={projectId}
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
                onNavigate={(nextTab) => setTab(nextTab)}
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

            {role === 'admin' && tab === 'contacts' && (
              <ContactsPage
                key={projectId ?? 0}
                projectId={projectId}
                onDeleted={(ids) => {
                  const gone = new Set(ids);
                  setContacts((cur) => cur.filter((c) => !gone.has(c.subscriber_id)));
                  setSelectedContactId((cur) => (cur && gone.has(cur) ? null : cur));
                }}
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

            {role === 'agent' && tab === 'team' && (
              <AgentTeamPage
                projectId={projectId}
                projectName={currentProject?.name}
                currentUsername={username}
              />
            )}

            {role === 'admin' && tab === 'settings' && settingsSection === 'channels' && (
              <ChannelsPage projectId={projectId} onSectionChange={setSettingsSection} showBanners={bannersOn} />
            )}

            {role === 'admin' && tab === 'settings' && settingsSection === 'banners' && bannersOn && (
              <BannersPage projectId={projectId} onSectionChange={setSettingsSection} />
            )}

            {(role === 'admin' || canAgentChatEditor) && tab === 'settings' && !(role === 'admin' && (settingsSection === 'channels' || (settingsSection === 'banners' && bannersOn))) && (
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
          className="flex md:hidden items-center bg-[#141416] border border-[#262629] rounded-xl shrink-0 px-1.5 pt-1 gap-1"
        >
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
                className={`relative flex-1 min-w-0 min-h-[44px] py-1 px-1 rounded-lg flex flex-col items-center justify-center gap-0.5 apple-press ${active ? 'bg-[#262629] text-white rail-on' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
              >
                <RailIcon icon={Icon} kind={iconKind(item.id)} active={active} />
                {item.id === 'inbox' && inboxUnread > 0 && tab !== 'inbox' && (
                  <span aria-label="Unread messages" className="absolute top-1 right-[calc(50%-14px)] w-2 h-2 rounded-full bg-[#0a84ff] border border-[#141416]" />
                )}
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
              className={`relative flex-1 min-w-0 min-h-[44px] py-1 px-1 rounded-lg flex flex-col items-center justify-center gap-0.5 apple-press ${moreActive ? 'bg-[#262629] text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
            >
              {moreActive && MoreActiveIcon ? <MoreActiveIcon className="w-4 h-4 shrink-0" /> : <MoreHorizontal className="w-4 h-4 shrink-0" />}
              <span className="text-[10px] leading-tight whitespace-nowrap truncate max-w-full">{moreActive && moreActiveItem ? moreActiveItem.label : 'More'}</span>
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
