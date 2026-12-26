import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Calendar,
  Check,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Home,
  Image as ImageIcon,
  Link2,
  CircleUserRound,
  Megaphone,
  Newspaper,
  MessageSquare,
  Monitor,
  Moon,
  MousePointerClick,
  Palette,
  Radio,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Sun,
  Tag,
  Trash2,
  Type,
  Users,
  ListChecks,
  UsersRound,
} from 'lucide-react';
import { BonePage } from './Skeleton';
import { SlidingPill } from './SlidingPill';
import { InfoTip, SectionTitle, Switch } from './SettingsUi';
import {
  SettingsBack,
  SettingsGroup,
  SettingsPhoneList,
  useGeneralPage,
  useTopicPage,
  type GeneralRow,
} from './SettingsPhoneList';
import { CustomFieldsCard } from './CustomFields';
import { InboxTeamsCard } from './InboxTeams';
import { FONT_IDS, FontPicker } from './FontPicker';
import { SavedRepliesCard } from './SavedRepliesCard';
import { WorkingHoursCard } from './WorkingHoursCard';
import RotatingText from './RotatingText';
import OverlayScrollbar from './OverlayScrollbar';
import { SideList, type SideRow } from './SideList';
import { SWIPE_ROW, useShowActive } from './swipeRow';
import {
  api,
  jsonBody,
  type BubbleStyle,
  type ChatWallpaper,
  type FontFamily,
  type TextSize,
  type HeaderGradientType,
  type HeaderStyle,
  type HomeLink,
  type HomeLinkIcon,
  type HomeLogoPosition,
  type HomeCover,
  type HeaderAlign,
  type LauncherIcon,
  type LauncherStyle,
  type ProactiveRule,
  type ProjectDetail,
  type TicketSettings,
  type WidgetPosition,
  type WidgetTheme,
} from '../api';
import { CHAT_THEMES, useLightMode } from './chatThemes';
import WidgetWallpaperPicker from './WidgetWallpaperPicker';
import { imageTooBig } from '../smallPhoto';

const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';
const primaryBtn =
  'apple-press w-full sm:w-auto min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full transition-colors disabled:bg-white/[0.08] disabled:text-zinc-500 disabled:hover:bg-white/[0.08] disabled:cursor-not-allowed';
// Default footer text saved by projects before the rename; shown as the new default.
const LEGACY_POWERED_BY = 'Powered by InstaFlow';

const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-4 sm:p-5 space-y-4';

function readNotice(): { kind: 'ok' | 'error'; text: string } | null {
  const params = new URLSearchParams(window.location.search);
  const mailbox = params.get('email_connected');
  if (mailbox) {
    return {
      kind: 'ok',
      text: `Signed in with Microsoft: ${mailbox} is connected. New emails in its folder will appear in the Inbox within a minute.`,
    };
  }
  const err = params.get('email_error');
  return err ? { kind: 'error', text: err } : null;
}

export type SettingsSection = 'general' | 'channels' | 'chat-editor' | 'updates' | 'banners';

/** Phone-size switcher between the Settings sections (the sidebar has them on computers). */
export function SettingsTabs({
  section,
  onChange,
  showBanners,
}: {
  section: SettingsSection;
  onChange: (s: SettingsSection) => void;
  showBanners: boolean;
}) {
  const tabs: [SettingsSection, string, typeof MessageSquare][] = [
    ['general', 'General', SlidersHorizontal],
    ['channels', 'Channels', Radio],
    ['chat-editor', 'Chat Editor', MessageSquare],
    ['updates', 'Updates', Newspaper],
  ];
  if (showBanners) tabs.push(['banners', 'Banners', Megaphone]);
  const bar = useShowActive<HTMLDivElement>(section);
  return (
    <div ref={bar} className={`flex md:hidden items-center gap-1 border-b border-white/[0.06] pb-3 ${SWIPE_ROW}`}>
      {tabs.map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          onClick={() => onChange(id)}
          data-active={section === id}
          className={`apple-press flex-auto shrink-0 whitespace-nowrap inline-flex items-center justify-center gap-1.5 text-xs font-medium px-2 max-[340px]:px-1.5 py-2 rounded-full transition-colors ${
            section === id ? 'bg-white text-[#0a0a0a]' : 'bg-white/[0.05] text-zinc-300 hover:bg-white/[0.1]'
          }`}
        >
          {/* Four tabs only fit a phone without their icons. */}
          {tabs.length <= 3 && <Icon className="w-3.5 h-3.5" />}
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

export function ProjectSettings({
  projectId,
  role = 'admin',
  section,
  onSectionChange,
  onProjectChanged,
}: {
  projectId: number;
  role?: 'admin' | 'agent';
  section: SettingsSection;
  onSectionChange: (s: SettingsSection) => void;
  onProjectChanged: () => void;
}) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiSystemPrompt, setAiSystemPrompt] = useState('');
  const [handoffMessage, setHandoffMessage] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState(readNotice);
  const [preview, setPreview] = useState<PreviewValues | null>(null);
  const [phonePreview, setPhonePreview] = useState(false);
  const nav = useGeneralPage();
  const editorNav = useTopicPage<EditorPage>(EDITOR_PAGES, 'brand');
  const [editorKey, setEditorKey] = useState(0);  // a new one starts the editor again from what is saved
  const [unsaved, setUnsaved] = useState({ website: false, hours: false });
  const websiteUnsaved = useCallback((v: boolean) => setUnsaved((u) => ({ ...u, website: v })), []);
  const hoursUnsaved = useCallback((v: boolean) => setUnsaved((u) => ({ ...u, hours: v })), []);

  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  useEffect(() => {
    setProject(null);
    const url = role === 'agent' ? `/api/projects/${projectId}/chat-editor` : `/api/projects/${projectId}`;
    api(url)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Forbidden'))))
      .then((d: ProjectDetail) => {
        setProject(d);
        setAiEnabled(Boolean(d.ai_enabled));
        setAiSystemPrompt(d.ai_system_prompt ?? '');
        setHandoffMessage(d.handoff_message ?? '');
      })
      .catch(() => setError('Could not load settings'));
  }, [projectId, role]);

  const save = async (data: Record<string, unknown>, label: string) => {
    setError(null);
    const url = role === 'agent' ? `/api/projects/${projectId}/chat-editor` : `/api/projects/${projectId}`;
    const res = await api(url, { method: 'PATCH', ...jsonBody(data) });
    if (!res.ok) {
      setError((await res.json().catch(() => null))?.detail ?? 'Could not save');
      return;
    }
    setProject(await res.json());
    onProjectChanged();
    setSaved(label);
    setTimeout(() => setSaved(null), 2000);
  };

  if (!project) {
    return (
      <div className="flex-1 min-w-0 min-h-0 bg-[#141416] border border-[#262629] rounded-xl p-4 md:p-6 overflow-hidden">
        <BonePage tiles={0} label="Loading settings" />
      </div>
    );
  }

  const isGeneral = role === 'admin' && section === 'general';
  const isChatEditor = role === 'agent' || section === 'chat-editor';
  const teamChatEditor = Boolean(project.widget_settings?.team_chat_editor);
  const aiDirty =
    aiEnabled !== project.ai_enabled ||
    aiSystemPrompt !== project.ai_system_prompt ||
    handoffMessage !== project.handoff_message;

  const bannersOn = Boolean(project.widget_settings?.banners_enabled);
  const gravatarOn = project.widget_settings?.gravatar_photos !== false; // on unless switched off
  const mobileSwitcher = role === 'admin' && (
    <SettingsTabs section={isGeneral ? 'general' : 'chat-editor'} onChange={onSectionChange} showBanners={bannersOn} />
  );

  const sites = project.widget_origins?.length ?? 0;  // team members aren't told the websites
  const topics: { title: string; rows: GeneralRow[] }[] = [
    {
      title: 'Chatbot',
      rows: [
        { id: 'ai', title: 'AI replies', detail: project.ai_enabled ? 'On' : 'Off', unsaved: aiDirty, icon: Sparkles, tint: 'bg-violet-500/15 text-violet-300' },
        {
          id: 'website',
          title: 'Website chatbot',
          detail:
            sites === 0
              ? 'Not set up'
              : `${sites} ${sites === 1 ? 'website' : 'websites'}`,
          unsaved: unsaved.website,
          icon: Globe,
          tint: 'bg-sky-500/15 text-sky-300',
        },
        { id: 'banners', title: 'Website banners', detail: bannersOn ? 'On' : 'Off', icon: Megaphone, tint: 'bg-amber-500/15 text-amber-300' },
      ],
    },
    {
      title: 'Team',
      rows: [
        { id: 'hours', title: 'Team availability', unsaved: unsaved.hours, icon: Clock, tint: 'bg-emerald-500/15 text-emerald-300' },
        { id: 'teams', title: 'Teams', icon: UsersRound, tint: 'bg-violet-500/15 text-violet-300' },
        { id: 'replies', title: 'Saved replies', icon: MessageSquare, tint: 'bg-emerald-500/15 text-emerald-300' },
      ],
    },
    {
      title: 'Customers',
      rows: [
        { id: 'fields', title: 'Custom fields', icon: ListChecks, tint: 'bg-sky-500/15 text-sky-300' },
        { id: 'photos', title: 'Customer photos', detail: gravatarOn ? 'On' : 'Off', icon: CircleUserRound, tint: 'bg-teal-500/15 text-teal-300' },
      ],
    },
  ];

  const banners = (
    <>
      {notice && (
        <div
          className={`max-w-lg mb-4 text-xs px-3 py-2 rounded-xl border flex justify-between gap-3 ${notice.kind === 'ok'
            ? 'text-emerald-300 bg-emerald-950/40 border-emerald-900/50'
            : 'text-rose-300 bg-rose-950/40 border-rose-900/50'
            }`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="text-zinc-400 hover:text-white">
            ✕
          </button>
        </div>
      )}
      {error && (
        <div className="max-w-lg mb-4 text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 px-3 py-2 rounded-xl">
          {error}
        </div>
      )}
    </>
  );

  if (isChatEditor) {
    const previewButton = (
      <button
        type="button"
        onClick={() => setPhonePreview(true)}
        className="xl:hidden apple-press inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full bg-white text-[#0a0a0a] text-xs font-medium"
      >
        <Eye className="w-3.5 h-3.5" />
        Preview
      </button>
    );
    return (
      <div className="flex-1 min-w-0 min-h-0 flex flex-col xl:flex-row gap-1.5 apple-enter">
        {/* Left Card: Chat Editor Controls */}
        <section className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#141416] border border-[#262629] rounded-xl overflow-hidden">
          <header className="shrink-0 px-5 py-3 md:py-0 md:h-[60px] border-b border-[#262629] flex flex-col justify-center gap-3">
            {mobileSwitcher}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <div className="flex items-center justify-between gap-3 w-full sm:w-auto">
                <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-white">Chat Editor</h2>
                {previewButton}
              </div>
              {role === 'admin' && (
                <div className="flex items-center gap-2">
                  {saved === 'team-access' && <span className="text-xs text-emerald-400">Saved</span>}
                  <div
                    className="inline-flex items-center gap-1 rounded-full bg-white/[0.05] border border-white/[0.08] p-1"
                    role="group"
                    aria-label="Chat Editor access"
                  >
                    <span
                      className="inline-flex items-center gap-1.5 h-7 px-3.5 rounded-full bg-white/[0.14] text-white text-xs font-medium select-none"
                      title="Admins always have access to Chat Editor"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Admin</span>
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={teamChatEditor}
                      onClick={() =>
                        void save(
                          {
                            widget_settings: {
                              ...project.widget_settings,
                              team_chat_editor: !teamChatEditor,
                            },
                          },
                          'team-access',
                        )
                      }
                      className={`inline-flex items-center gap-2 h-7 pl-3.5 pr-1.5 rounded-full text-xs font-medium transition-colors duration-200 select-none ${teamChatEditor
                        ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35'
                        : 'text-zinc-400 hover:text-white hover:bg-white/[0.06] border border-transparent'
                        }`}
                      title={
                        teamChatEditor
                          ? 'Team members can access Chat Editor (click to restrict to Admin only)'
                          : 'Only Admins can access Chat Editor (click to allow Team members)'
                      }
                    >
                      <Users className="w-3.5 h-3.5 shrink-0" />
                      <span>Team</span>
                      <span
                        className={`w-8 text-center text-[10px] font-semibold py-0.5 rounded-full transition-colors duration-200 ${teamChatEditor
                          ? 'bg-emerald-500 text-white'
                          : 'bg-white/[0.08] text-zinc-400'
                          }`}
                      >
                        {teamChatEditor ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </header>
          <div className="shrink-0 px-4 pt-4 empty:hidden">{banners}</div>
          <ChatEditorSettings
            key={editorKey}
            project={project}
            onSave={save}
            saved={saved}
            onPreviewChange={setPreview}
            nav={editorNav}
            onUndo={() => setEditorKey((k) => k + 1)}
            onOpenGeneral={role === 'admin' ? () => onSectionChange?.('general') : undefined}
          />
        </section>

        {/* Right Card: Live Preview */}
        <LivePreview
          widgetKey={project.widget_key}
          values={preview}
          topic={editorNav.page}
          phoneOpen={phonePreview}
          onPhoneClose={() => setPhonePreview(false)}
        />
      </div>
    );
  }

  return (
    <div ref={nav.box} className="min-w-0 space-y-4 max-md:space-y-5">
      {nav.phone && nav.page && isGeneral ? <SettingsBack label="General" onBack={nav.back} /> : mobileSwitcher}

      {/* Main Settings Content */}
      <div className="min-w-0">
        {banners}

        {isGeneral && (
          <div className="w-full min-w-0 space-y-4">
            <header className={nav.phone && nav.page ? 'hidden' : ''}>
              <h2 className="page-title text-white">General & Setup</h2>
            </header>

            {/* Same sizes as the Help Center: a 240px list, and the rest of the width beside it. */}
            <div className="md:grid md:grid-cols-[240px_minmax(0,1fr)] md:gap-5 md:items-start">
              {/* Stays in view on computers while the topic beside it scrolls. */}
              <div className={`md:sticky md:top-4 ${nav.phone && nav.page ? 'hidden' : ''}`}>
                {nav.phone ? (
                  <SettingsPhoneList groups={topics} cameBack={nav.cameBack} onOpen={nav.open} />
                ) : (
                  <SideList label="General settings" groups={topics} page={nav.page} onOpen={nav.open} />
                )}
              </div>

              <div className={`min-w-0 ${nav.page ? '' : 'hidden'}`}>
                <SettingsGroup id="ai" nav={nav}>
                <SectionTitle
                  icon={<Sparkles className="w-4 h-4 text-violet-300" />}
                  tint="bg-violet-500/15"
                  title="AI replies"
                  info="Configure your AI chatbot's auto-replies, personality/tone, and hand-off message. It uses your Knowledge page to answer questions and hands off to your team when it doesn't know."
                />
                <div className={card}>
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-1.5 text-sm font-medium text-white min-w-0">
                      <span>Reply with AI</span>
                      <InfoTip text="When ON, the AI answers messages using your Knowledge base whenever no Automation rule matches (and pauses for 24 hours after a teammate replies). When OFF, the chat widget stays on your site, but all messages go straight to your human team in Live Inbox." />
                    </div>
                    <Switch checked={aiEnabled} onChange={setAiEnabled} label="Reply with AI" />
                  </div>
                  <div className="border-t border-white/[0.06]" />
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1.5">Instructions for the bot</label>
                    <textarea
                      rows={4}
                      value={aiSystemPrompt}
                      onChange={(e) => setAiSystemPrompt(e.target.value)}
                      placeholder="You answer questions about our brand. Be warm, helpful, and brief."
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="flex items-center gap-1.5 text-xs text-zinc-400 mb-1.5">
                      <span>Hand-off message</span>
                      <InfoTip text="Sent when the bot can't answer and passes the chat to your team." />
                    </label>
                    <textarea
                      rows={2}
                      value={handoffMessage}
                      onChange={(e) => setHandoffMessage(e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      disabled={!aiDirty}
                      onClick={() =>
                        save(
                          { ai_enabled: aiEnabled, ai_system_prompt: aiSystemPrompt, handoff_message: handoffMessage },
                          'ai',
                        )
                      }
                      className={primaryBtn}
                    >
                      Save
                    </button>
                    {saved === 'ai' && <span className="text-xs text-emerald-400">Saved</span>}
                  </div>
                </div>

                </SettingsGroup>

                <SettingsGroup id="hours" nav={nav}>
                <WorkingHoursCard project={project} onSave={save} saved={saved === 'hours'} onUnsaved={hoursUnsaved} />
                </SettingsGroup>

                <SettingsGroup id="replies" nav={nav}>
                  <div className="flex items-center gap-2.5 pt-6">
                    <span className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 bg-emerald-500/15">
                      <MessageSquare className="w-5 h-5 text-emerald-300" />
                    </span>
                    <div>
                      <h2 className="flex items-center gap-1.5 text-[15px] font-semibold tracking-[-0.01em] text-white">
                        <span>Saved replies</span>
                        <InfoTip text="Why use it: Save reusable answers for common questions so your team replies faster and stays consistent. How to use: 1) Click + Add reply and write your message. 2) Optionally add macro actions to auto-tag, assign, or close/snooze the chat (or enable 1-click send). 3) In Live Inbox, type / in the reply box to pick and insert it." />
                      </h2>
                    </div>
                  </div>
                  <div className={card}>
                    <SavedRepliesCard projectId={projectId} />
                  </div>
                </SettingsGroup>

                <SettingsGroup id="teams" nav={nav}>
                <SectionTitle
                  icon={<UsersRound className="w-4 h-4 text-violet-300" />}
                  tint="bg-violet-500/15"
                  title="Teams"
                  info="Why use it: Group existing teammates into departments (like Billing or Delivery) so chats go to a shared queue instead of waiting on one person. (To add or invite people first, use the Team page in the sidebar.) How to use: 1) Create a team here and pick its members. 2) In any chat, assign it under Inbox → Details → Team. 3) Members see it under TEAMS in their Inbox sidebar and get notified."
                />
                <div className={card}>
                  <InboxTeamsCard key={projectId} />
                </div>
                </SettingsGroup>

                <SettingsGroup id="fields" nav={nav}>
                <SectionTitle
                  icon={<ListChecks className="w-4 h-4 text-sky-300" />}
                  tint="bg-sky-500/15"
                  title="Custom fields"
                  info="Why use it: Track key details (like Order ID, Issue type, or Priority) so teammates see context at a glance without scrolling through messages, can filter urgent queues, and can see what drives support volume. How to use: 1) Add fields here for Chats or Tickets. 2) Fill them in inside Inbox → Details → Information (or on a Ticket). 3) Filter Inbox views, view breakdowns in Reports, or export them to CSV. (Optional—leave empty if you don't need structured tracking yet.)"
                />
                <div className={card}>
                  <CustomFieldsCard key={projectId} />
                </div>
                </SettingsGroup>

                <SettingsGroup id="banners" nav={nav}>
                <SectionTitle
                  icon={<Megaphone className="w-4 h-4 text-amber-300" />}
                  tint="bg-amber-500/15"
                  title="Website banners"
                  info="A message bar on your website, like “Sale ends Sunday” or “Closed on 25 Dec”, with a button that opens a link, starts a chat or collects emails. It's shown by your chat script, so there's nothing new to install. Switching this off hides every banner from the website straight away; your banners are kept."
                />
                <div className={card}>
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm text-white">Use website banners</p>
                      <p className="text-xs text-zinc-500 mt-0.5">
                        {bannersOn
                          ? 'On: “Website banners” is in the Settings menu.'
                          : 'Off: no banners show on your website, and the page is hidden from the menu.'}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      {saved === 'banners' && <span className="text-xs text-emerald-400">Saved</span>}
                      <Switch
                        checked={bannersOn}
                        onChange={(v) =>
                          void save({ widget_settings: { ...project.widget_settings, banners_enabled: v } }, 'banners')
                        }
                        label="Use website banners"
                      />
                    </div>
                  </div>
                  {bannersOn && (
                    <button
                      type="button"
                      onClick={() => onSectionChange('banners')}
                      className="apple-press inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.1] text-white"
                    >
                      <Megaphone className="w-3.5 h-3.5" /> Open website banners
                    </button>
                  )}
                </div>
                </SettingsGroup>

                <SettingsGroup id="photos" nav={nav}>
                <SectionTitle
                  icon={<CircleUserRound className="w-4 h-4 text-teal-300" />}
                  tint="bg-teal-500/15"
                  title="Customer photos"
                  info="Gravatar is a free public service where people attach a photo to their email address. When a customer gives an email and has a photo there, the Inbox shows it instead of initials. Gravatar receives a scrambled code (a hash) of the email, never the address itself. A photo is not proof of who someone is: anyone can type any email. Switching this off removes the photos that came from Gravatar."
                />
                <div className={card}>
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm text-white">Use Gravatar photos</p>
                      <p className="text-xs text-zinc-500 mt-0.5">
                        {gravatarOn
                          ? 'On: customers with a public photo for their email show it. Others keep initials.'
                          : 'Off: no emails are checked, and these customers show initials.'}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      {saved === 'gravatar' && <span className="text-xs text-emerald-400">Saved</span>}
                      <Switch
                        checked={gravatarOn}
                        onChange={(v) =>
                          void save({ widget_settings: { ...project.widget_settings, gravatar_photos: v } }, 'gravatar')
                        }
                        label="Use Gravatar photos"
                      />
                    </div>
                  </div>
                </div>
                </SettingsGroup>

                <SettingsGroup id="website" nav={nav}>
                <WebsiteChatSetup
                  project={project}
                  onSave={save}
                  onProjectUpdated={setProject}
                  saved={saved === 'widget-setup'}
                  onUnsaved={websiteUnsaved}
                />
                </SettingsGroup>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface PreviewValues {
  title: string;
  color: string;
  greeting: string;
  theme: WidgetTheme;
  avatarUrl: string;
  position: WidgetPosition;
  sideOffset: number;
  bottomOffset: number;
  launcherStyle: LauncherStyle;
  launcherLabel: string;
  launcherIcon: LauncherIcon;
  launcherLogoUrl: string;
  headerStyle: HeaderStyle;
  headerColor: string;
  headerColor2: string;
  headerGradientType: HeaderGradientType;
  headerGradientAngle: number;
  headerGradientHeight: number;
  headerSolidHeight: number;
  inputPlaceholder: string;
  showAttachments: boolean;
  showEmoji: boolean;
  showVoice: boolean;
  helpTab: boolean;
  soundEnabled: boolean;
  springyMessages: boolean;
  emailAsk: boolean;
  backTime: boolean;
  endChat: boolean;
  botName: string;
  privacyUrl: string;
  privacyText: string;
  proactiveEnabled: boolean;
  proactiveMessage: string;
  proactiveDelaySeconds: number;
  proactiveRules: ProactiveRule[];
  awayText: string;
  csatPrompt: string;
  homeHeadline: string;
  homeSubtitle: string;
  homeHeadlineColor: string;
  homeSubtitleColor: string;
  homeLogoPosition: HomeLogoPosition;
  headerAlign: HeaderAlign;
  headerUnderline: boolean;
  headerUnderlineHome: boolean;
  starterPrompts: string[];
  homeLinks: HomeLink[];
  homeAsk: boolean;
  homeStretch: boolean;
  homeCover: HomeCover;
  homeCoverUrl: string;
  helpIcons: boolean;
  suggestedPreview: { id: number; title: string }[];
  suggestedIds: string;
  responseTimeText: string;
  chatWallpaper: ChatWallpaper;
  bubbleStyle: BubbleStyle;
  fontFamily: FontFamily;
  headingFont: FontFamily | '';
  textSize: TextSize;
  visitorBubbleColor: string;
  botBubbleColor: string;
  showPoweredBy: boolean;
  poweredByText: string;
  poweredByUrl: string;
}

const THEMES: { id: WidgetTheme; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'auto', label: "Match visitor's device" },
];

const HEADER_STYLES: { id: HeaderStyle; label: string }[] = [
  { id: 'default', label: 'Default' },
  { id: 'solid', label: 'Solid' },
  { id: 'gradient', label: 'Gradient' },
];

const HOME_COVERS: { id: HomeCover; label: string }[] = [
  { id: 'none', label: 'Off' },
  { id: 'color', label: 'Brand colour' },
  { id: 'image', label: 'My picture' },
];

const GRADIENT_TYPES: { id: HeaderGradientType; label: string }[] = [
  { id: 'glow', label: 'Intercom glow' },
  { id: 'diagonal', label: 'Diagonal' },
  { id: 'vertical', label: 'Vertical' },
  { id: 'horizontal', label: 'Horizontal' },
  { id: 'custom', label: 'Custom angle' },
];

const HOME_LOGO_POSITIONS: { id: HomeLogoPosition; label: string }[] = [
  { id: 'left', label: 'Top-left' },
  { id: 'center', label: 'Centered' },
];

const HEADER_ALIGNS: { id: HeaderAlign; label: string }[] = [
  { id: 'left', label: 'Top-left' },
  { id: 'center', label: 'Top-middle' },
  { id: 'right', label: 'Top-right' },
];

const POSITIONS: { id: WidgetPosition; label: string }[] = [
  { id: 'right', label: 'Bottom-right' },
  { id: 'left', label: 'Bottom-left' },
];

const LAUNCHER_STYLES: { id: LauncherStyle; label: string }[] = [
  { id: 'circle', label: 'Circle' },
  { id: 'pill', label: 'Pill with label' },
];

const LAUNCHER_ICONS: { id: LauncherIcon; label: string }[] = [
  { id: 'robot', label: 'Robot' },
  { id: 'chat', label: 'Chat bubble' },
  { id: 'sparkles', label: 'Sparkles' },
  { id: 'logo', label: 'Logo' },
];

// Page rules are edited as one rule per line and saved as a list.
function listToLines(list: unknown): string {
  return Array.isArray(list) ? list.map((x) => String(x)).join('\n') : '';
}
function linesToList(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const rule = line.trim();
    if (rule && !out.includes(rule)) out.push(rule);
  }
  return out.slice(0, 30);
}

function cleanProactiveRules(list: ProactiveRule[]): ProactiveRule[] {
  return list
    .map((r): ProactiveRule | null => {
      const match = (r.match || '').trim().slice(0, 120);
      const message = (r.message || '').trim().slice(0, 160);
      if (!match || !message) return null;
      const hasDelay = r.delay_seconds != null && Number.isFinite(Number(r.delay_seconds));
      return {
        match,
        message,
        ...(hasDelay
          ? { delay_seconds: Math.max(0, Math.min(120, Math.round(Number(r.delay_seconds)))) }
          : {}),
      };
    })
    .filter((x): x is ProactiveRule => x !== null);
}

type PreviewMode = 'home' | 'messages' | 'chat' | 'launcher';

/** A common phone's screen, without the browser's bars. */
const PHONE = { width: 390, height: 664 };
/** How far below the header the cards beside the preview start. */
const CARD_LINE = 16;

function LivePreview({
  widgetKey,
  values,
  topic,
  phoneOpen,
  onPhoneClose,
}: {
  widgetKey: string;
  values: PreviewValues | null;
  topic: EditorPage | null;
  phoneOpen: boolean;
  onPhoneClose: () => void;
}) {
  const [src, setSrc] = useState('');
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [previewMode, setPreviewMode] = useState<PreviewMode>('home');
  const [hostTheme, setHostTheme] = useState<'dark' | 'light'>(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const prevValuesRef = useRef<PreviewValues | null>(null);
  const previewModeRef = useRef(previewMode);
  previewModeRef.current = previewMode;
  const skipNextReloadRef = useRef(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 }); // the room there is for the preview

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // Opening a topic shows the screen it changes.
  useEffect(() => {
    if (topic) setPreviewMode(EDITOR_VIEW[topic]);
  }, [topic]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === 'instaflow-preview-view' && (e.data.view === 'home' || e.data.view === 'chat')) {
        setPreviewMode((cur) => {
          if (cur !== e.data.view) skipNextReloadRef.current = true;
          return e.data.view;
        });
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  useEffect(() => {
    if (!values) return;
    const prev = prevValuesRef.current;
    prevValuesRef.current = values;
    // The article titles load a moment after the page does: that is no edit.
    const edits = (v: PreviewValues) => JSON.stringify({ ...v, suggestedPreview: null });
    if (!prev || edits(prev) === edits(values)) return;

    const launcherChanged =
      values.position !== prev.position ||
      values.sideOffset !== prev.sideOffset ||
      values.bottomOffset !== prev.bottomOffset ||
      values.launcherStyle !== prev.launcherStyle ||
      values.launcherLabel !== prev.launcherLabel ||
      values.launcherIcon !== prev.launcherIcon ||
      values.launcherLogoUrl !== prev.launcherLogoUrl ||
      values.proactiveEnabled !== prev.proactiveEnabled ||
      values.proactiveMessage !== prev.proactiveMessage ||
      values.proactiveDelaySeconds !== prev.proactiveDelaySeconds ||
      JSON.stringify(values.proactiveRules) !== JSON.stringify(prev.proactiveRules);

    const homeChanged =
      values.homeHeadline !== prev.homeHeadline ||
      values.homeSubtitle !== prev.homeSubtitle ||
      values.homeHeadlineColor !== prev.homeHeadlineColor ||
      values.homeSubtitleColor !== prev.homeSubtitleColor ||
      values.homeLogoPosition !== prev.homeLogoPosition ||
      values.headerAlign !== prev.headerAlign ||
      values.headerUnderline !== prev.headerUnderline ||
      values.headerUnderlineHome !== prev.headerUnderlineHome ||
      values.responseTimeText !== prev.responseTimeText ||
      values.awayText !== prev.awayText ||
      values.backTime !== prev.backTime ||
      values.helpTab !== prev.helpTab ||
      values.homeAsk !== prev.homeAsk ||
      values.homeStretch !== prev.homeStretch ||
      values.homeCover !== prev.homeCover ||
      values.homeCoverUrl !== prev.homeCoverUrl ||
      JSON.stringify(values.starterPrompts) !== JSON.stringify(prev.starterPrompts) ||
      JSON.stringify(values.homeLinks) !== JSON.stringify(prev.homeLinks) ||
      values.suggestedIds !== prev.suggestedIds;

    const chatChanged =
      values.greeting !== prev.greeting ||
      values.botName !== prev.botName ||
      values.privacyUrl !== prev.privacyUrl ||
      values.privacyText !== prev.privacyText ||
      values.inputPlaceholder !== prev.inputPlaceholder ||
      values.showAttachments !== prev.showAttachments ||
      values.showEmoji !== prev.showEmoji ||
      values.showVoice !== prev.showVoice ||
      values.chatWallpaper !== prev.chatWallpaper ||
      values.bubbleStyle !== prev.bubbleStyle ||
      values.fontFamily !== prev.fontFamily ||
      values.headingFont !== prev.headingFont ||
      values.textSize !== prev.textSize ||
      values.visitorBubbleColor !== prev.visitorBubbleColor ||
      values.botBubbleColor !== prev.botBubbleColor ||
      values.csatPrompt !== prev.csatPrompt;

    if (values.headerUnderline !== prev.headerUnderline) setPreviewMode('messages');
    else if (
      values.headerGradientHeight !== prev.headerGradientHeight ||
      values.headerSolidHeight !== prev.headerSolidHeight
    ) {
      setPreviewMode('home');
    }
    else if (values.headerUnderlineHome !== prev.headerUnderlineHome) setPreviewMode('home');
    else if (launcherChanged) setPreviewMode('launcher');
    else if (homeChanged) setPreviewMode('home');
    else if (chatChanged) setPreviewMode('chat');
    else if (previewModeRef.current === 'launcher') setPreviewMode('home');
  }, [values]);

  useEffect(() => {
    if (skipNextReloadRef.current) {
      skipNextReloadRef.current = false;
      return;
    }
    // Reload shortly after typing stops, not on every keystroke.
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const params = new URLSearchParams({
        key: widgetKey,
        embedded: 'true',
        open: String(previewMode !== 'launcher'),
        view: previewMode === 'home' ? 'home' : previewMode === 'messages' ? 'messages' : 'chat',
        host_theme: hostTheme,
      });
      if (values?.title) params.set('title', values.title);
      if (values?.color) params.set('color', values.color);
      if (values?.greeting) params.set('greeting', values.greeting);
      if (values?.theme) params.set('theme', values.theme);
      if (values?.avatarUrl) params.set('avatar', values.avatarUrl);
      if (values?.position) params.set('position', values.position);
      if (values?.sideOffset != null) params.set('side_offset', String(values.sideOffset));
      if (values?.bottomOffset != null) params.set('bottom_offset', String(values.bottomOffset));
      if (values?.launcherStyle) params.set('launcher_style', values.launcherStyle);
      if (values?.launcherLabel) params.set('launcher_label', values.launcherLabel);
      if (values?.launcherIcon) params.set('launcher_icon', values.launcherIcon);
      if (values?.launcherLogoUrl) params.set('launcher_logo', values.launcherLogoUrl);
      if (values?.headerStyle) params.set('header_style', values.headerStyle);
      if (values?.headerColor) params.set('header_color', values.headerColor);
      if (values?.headerColor2) params.set('header_color_2', values.headerColor2);
      if (values?.headerGradientType) params.set('header_gradient_type', values.headerGradientType);
      if (values?.headerGradientAngle != null) {
        params.set('header_gradient_angle', String(values.headerGradientAngle));
      }
      if (values?.headerGradientHeight != null) {
        params.set('header_gradient_height', String(values.headerGradientHeight));
      }
      if (values?.headerSolidHeight != null) {
        params.set('header_solid_height', String(values.headerSolidHeight));
      }
      if (values?.inputPlaceholder) params.set('input_placeholder', values.inputPlaceholder);
      if (values?.showAttachments != null) params.set('show_attachments', String(values.showAttachments));
      if (values?.showEmoji != null) params.set('show_emoji', String(values.showEmoji));
      if (values?.showVoice != null) params.set('show_voice', String(values.showVoice));
      if (values?.helpTab != null) params.set('help_tab', String(values.helpTab));
      if (values?.soundEnabled != null) params.set('sound_enabled', String(values.soundEnabled));
      if (values?.springyMessages != null) params.set('springy_messages', String(values.springyMessages));
      if (values?.emailAsk != null) params.set('email_ask', String(values.emailAsk));
      if (values?.backTime != null) params.set('back_time', String(values.backTime));
      if (values?.endChat != null) params.set('end_chat', String(values.endChat));
      if (values?.botName) params.set('bot_name', values.botName);
      if (values?.privacyUrl) params.set('privacy_url', values.privacyUrl);
      if (values?.privacyText) params.set('privacy_text', values.privacyText);
      if (values?.proactiveEnabled != null) params.set('proactive_enabled', String(values.proactiveEnabled));
      if (values?.proactiveMessage) params.set('proactive_message', values.proactiveMessage);
      if (values?.proactiveDelaySeconds != null) params.set('proactive_delay_seconds', String(values.proactiveDelaySeconds));
      if (values?.proactiveRules?.length) params.set('proactive_rules', JSON.stringify(values.proactiveRules));
      if (values?.awayText) params.set('away_text', values.awayText);
      if (values?.csatPrompt) params.set('csat_prompt', values.csatPrompt);
      if (values?.homeHeadline) params.set('home_headline', values.homeHeadline);
      if (values?.homeSubtitle) params.set('home_subtitle', values.homeSubtitle);
      if (values?.homeHeadlineColor) params.set('home_headline_color', values.homeHeadlineColor);
      if (values?.homeSubtitleColor) params.set('home_subtitle_color', values.homeSubtitleColor);
      if (values?.homeLogoPosition) params.set('home_logo_position', values.homeLogoPosition);
      if (values?.headerAlign) params.set('header_align', values.headerAlign);
      if (values?.headerUnderline !== undefined) params.set('header_underline', String(values.headerUnderline));
      if (values?.headerUnderlineHome !== undefined) params.set('header_underline_home', String(values.headerUnderlineHome));
      if (values?.starterPrompts?.length) params.set('starter_prompts', JSON.stringify(values.starterPrompts));
      if (values?.homeLinks?.length) params.set('home_links', JSON.stringify(values.homeLinks));
      if (values) {
        params.set('home_ask', String(values.homeAsk));
        params.set('home_stretch', String(values.homeStretch));
        params.set('home_cover', values.homeCover);
        if (values.homeCoverUrl) params.set('home_cover_url', values.homeCoverUrl);
        params.set('help_icons', String(values.helpIcons));
      }
      if (values?.suggestedPreview) params.set('suggested_articles', JSON.stringify(values.suggestedPreview));
      if (values?.responseTimeText) params.set('response_time_text', values.responseTimeText);
      if (values?.chatWallpaper) params.set('chat_wallpaper', values.chatWallpaper);
      if (values?.bubbleStyle) params.set('bubble_style', values.bubbleStyle);
      if (values?.fontFamily) params.set('font_family', values.fontFamily);
      if (values?.headingFont) params.set('heading_font', values.headingFont);
      if (values?.textSize) params.set('text_size', values.textSize);
      if (values?.visitorBubbleColor) params.set('visitor_bubble_color', values.visitorBubbleColor);
      if (values?.botBubbleColor) params.set('bot_bubble_color', values.botBubbleColor);
      if (values?.showPoweredBy !== undefined) params.set('show_powered_by', String(values.showPoweredBy));
      if (values?.poweredByText) params.set('powered_by_text', values.poweredByText);
      if (values?.poweredByUrl) params.set('powered_by_url', values.poweredByUrl);
      setSrc(`/widget/test?${params.toString()}`);
    }, 500);
    return () => clearTimeout(timer.current);
  }, [
    widgetKey,
    hostTheme,
    previewMode,
    values?.title,
    values?.color,
    values?.greeting,
    values?.theme,
    values?.avatarUrl,
    values?.position,
    values?.sideOffset,
    values?.bottomOffset,
    values?.launcherStyle,
    values?.launcherLabel,
    values?.launcherIcon,
    values?.launcherLogoUrl,
    values?.headerStyle,
    values?.headerColor,
    values?.headerColor2,
    values?.headerGradientType,
    values?.headerGradientAngle,
    values?.headerGradientHeight,
    values?.headerSolidHeight,
    values?.inputPlaceholder,
    values?.showAttachments,
    values?.showEmoji,
    values?.showVoice,
    values?.helpTab,
    values?.soundEnabled,
    values?.springyMessages,
    values?.emailAsk,
    values?.backTime,
    values?.endChat,
    values?.botName,
    values?.privacyUrl,
    values?.privacyText,
    values?.proactiveEnabled,
    values?.proactiveMessage,
    values?.proactiveDelaySeconds,
    values?.proactiveRules,
    values?.awayText,
    values?.csatPrompt,
    values?.homeHeadline,
    values?.homeSubtitle,
    values?.homeHeadlineColor,
    values?.homeSubtitleColor,
    values?.homeLogoPosition,
    values?.headerAlign,
    values?.headerUnderline,
    values?.headerUnderlineHome,
    values?.starterPrompts,
    values?.homeLinks,
    values?.homeAsk,
    values?.homeStretch,
    values?.homeCover,
    values?.homeCoverUrl,
    values?.helpIcons,
    values?.suggestedPreview,
    values?.responseTimeText,
    values?.chatWallpaper,
    values?.bubbleStyle,
    values?.fontFamily,
    values?.headingFont,
    values?.textSize,
    values?.visitorBubbleColor,
    values?.botBubbleColor,
    values?.showPoweredBy,
    values?.poweredByText,
    values?.poweredByUrl,
  ]);

  const previewToggleCls = (active: boolean) =>
    `relative z-10 inline-flex items-center gap-1.5 h-7 text-xs font-medium px-3 rounded-full transition-colors duration-200 select-none ${active
      ? 'text-white'
      : 'text-zinc-400 hover:text-white'
    }`;

  // The chat gets the room it has on a real page, so it opens at its real size: the page in the
  // preview is as tall as this window, cut off just above the chat. The chat's top sits on the same
  // line as the cards beside it. Where it can't fit, everything shrinks together instead of the
  // chat getting shorter than visitors see it.
  const isPhone = device === 'mobile';
  const fills = !isPhone && box.w <= 480; // on a phone the chat fills the screen anyway
  const windowH = window.innerHeight;
  const chatH = Math.min(560, windowH - 112);
  const lift = values?.bottomOffset ?? 20;
  // From the chat's top to the page's end. Alone, the button may move up into the chat's place.
  const need = isPhone ? PHONE.height + 12 : chatH + 66 + (previewMode === 'launcher' ? 20 : Math.max(20, lift));
  const spare = isPhone ? -CARD_LINE : Math.min(10, Math.max(0, lift - 8)); // empty page under the button
  const scale = fills ? 1 : Math.min(1, (box.h - CARD_LINE + spare) / need);
  const page = isPhone
    ? { ...PHONE, top: CARD_LINE, left: (box.w - (PHONE.width + 12) * scale) / 2 }
    : fills
      ? { width: box.w, height: box.h, top: 0, left: 0 }
      : { width: box.w / scale, height: windowH, top: CARD_LINE + (need - windowH) * scale, left: 0 };

  const screens = (
    <div className="relative grid grid-cols-4 xl:flex gap-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] p-1" role="group" aria-label="Screen to preview">
      <SlidingPill activeKey={previewMode} className="bg-white/[0.14] shadow-sm" />
      {(
        [
          ['home', 'Home'],
          ['messages', 'Messages'],
          ['chat', 'Chat'],
          ['launcher', 'Button'],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          onClick={() => setPreviewMode(id)}
          aria-pressed={previewMode === id}
          data-active={previewMode === id}
          className={`${previewToggleCls(previewMode === id)} justify-center`}
        >
          {label}
        </button>
      ))}
    </div>
  );
  const roundBtn =
    'apple-press w-[38px] h-[38px] rounded-full items-center justify-center bg-white/[0.05] border border-white/[0.08] text-zinc-300 hover:text-white hover:bg-white/[0.1] transition-colors';
  const deviceLabel = isPhone ? 'Shown on a phone. Switch to a computer' : 'Shown on a computer. Switch to a phone';
  const themeLabel = hostTheme === 'dark' ? 'Dark website. Switch to a light one' : 'Light website. Switch to a dark one';

  return (
    <aside
      className={`${phoneOpen ? 'fixed inset-0 z-[70] flex' : 'hidden'} xl:static xl:z-auto xl:flex xl:w-[524px] xl:shrink-0 min-h-0 flex-col bg-[#141416] xl:border border-[#262629] xl:rounded-xl overflow-hidden`}
    >
      <div className="shrink-0 px-4 py-2.5 xl:py-0 xl:h-[60px] border-b border-[#262629] flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-1.5 text-[17px] font-semibold tracking-[-0.02em] text-white">
          Preview
          <InfoTip
            text={`Chats you send here are real and appear in your Inbox. ${
              scale < 0.995 ? `Shown at ${Math.round(scale * 100)}% so it fits this window.` : 'Shown at its real size.'
            }`}
          />
        </h2>
        <div className="hidden xl:block">{screens}</div>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => setDevice(isPhone ? 'desktop' : 'mobile')} className={`hidden xl:inline-flex ${roundBtn}`} title={deviceLabel} aria-label={deviceLabel}>
            {isPhone ? <Smartphone className="w-4 h-4" /> : <Monitor className="w-4 h-4" />}
          </button>
          <button type="button" onClick={() => setHostTheme(hostTheme === 'dark' ? 'light' : 'dark')} className={`inline-flex ${roundBtn}`} title={themeLabel} aria-label={themeLabel}>
            {hostTheme === 'dark' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onPhoneClose}
            className="xl:hidden apple-press h-9 px-4 rounded-full bg-white text-[#0a0a0a] text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
      <div className="xl:hidden shrink-0 p-3">{screens}</div>
      <div ref={boxRef} className={`flex-1 min-h-0 relative overflow-hidden ${hostTheme === 'light' ? 'bg-[#f4f4f5]' : 'bg-[#1e1e20]'}`}>
        <div
          className={`absolute origin-top-left overflow-hidden ${
            isPhone ? 'box-content rounded-[32px] border-[6px] border-zinc-800 shadow-2xl' : ''
          }`}
          style={{ ...page, transform: scale < 1 ? `scale(${scale})` : undefined }}
        >
          {src && box.h > 0 && <iframe key={src} src={src} title="Widget preview" className="w-full h-full block" />}
        </div>
      </div>
    </aside>
  );
}

type IdentifyMode = 'anonymous' | 'form' | 'login';
type Stack = 'nextjs' | 'php' | 'python' | 'spa' | 'html';

type EnvStack = 'nextjs' | 'vite' | 'other';
const ENV_STACKS: { id: EnvStack; label: string }[] = [
  { id: 'nextjs', label: 'Next.js' },
  { id: 'vite', label: 'Vite (React, Vue, Svelte)' },
  { id: 'other', label: 'PHP, Python, WordPress, other' },
];

const MODES: { id: IdentifyMode; title: string; detail: string }[] = [
  {
    id: 'anonymous',
    title: 'Anonymous',
    detail: 'Anyone can chat. Chats show as “Website visitor”.',
  },
  {
    id: 'form',
    title: 'Ask for name and email',
    detail: 'Visitors fill a short form before their first message. No code changes.',
  },
  {
    id: 'login',
    title: 'My website has logins',
    detail: 'Your website tells the chat who is logged in. Real names with a Verified badge.',
  },
];

function initialMode(project: ProjectDetail): IdentifyMode {
  const saved = project.widget_settings.identify_mode;
  if (saved === 'anonymous' || saved === 'form' || saved === 'login') return saved;
  return project.widget_settings.ask_contact ? 'form' : 'anonymous';
}

function installCode(stack: Stack, origin: string, key: string): string {
  switch (stack) {
    case 'html':
      return `<script src="${origin}/widget.js" data-key="${key}" async></script>`;
    case 'nextjs':
      return `// app/layout.tsx (a Server Component). Put the secret in .env as INSTAFLOW_WIDGET_SECRET
import Script from "next/script";
import crypto from "crypto";

const user = await getCurrentUser(); // your own function; null when logged out
const hash = user
  ? crypto.createHmac("sha256", process.env.INSTAFLOW_WIDGET_SECRET!)
      .update(user.email.toLowerCase()).digest("hex")
  : undefined;

// Inside <body>, just before </body>:
<Script
  src="${origin}/widget.js"
  data-key="${key}"
  data-user-name={user?.name}
  data-user-email={user?.email}
  data-user-hash={hash}
  data-user-pic={user?.image} // optional: their profile picture URL
  strategy="afterInteractive"
/>`;
    case 'php':
      return `<?php // Put the secret in your server's environment as INSTAFLOW_WIDGET_SECRET
$hash = $user ? hash_hmac('sha256', strtolower($user->email), getenv('INSTAFLOW_WIDGET_SECRET')) : '';
?>
<script src="${origin}/widget.js" data-key="${key}"
  <?php if ($user): ?>
  data-user-name="<?= htmlspecialchars($user->name) ?>"
  data-user-email="<?= htmlspecialchars($user->email) ?>"
  data-user-hash="<?= $hash ?>"
  data-user-pic="<?= htmlspecialchars($user->avatar_url ?? '') ?>"
  <?php endif; ?>
  async></script>`;
    case 'python':
      return `# Django / Flask view. Put the secret in your environment as INSTAFLOW_WIDGET_SECRET
import hashlib, hmac, os

user_hash = hmac.new(
    os.environ["INSTAFLOW_WIDGET_SECRET"].encode(),
    user.email.lower().encode(),
    hashlib.sha256,
).hexdigest()

# In the template, before </body>:
# <script src="${origin}/widget.js" data-key="${key}"
#   data-user-name="{{ user.name }}" data-user-email="{{ user.email }}"
#   data-user-hash="{{ user_hash }}" data-user-pic="{{ user.avatar_url }}" async></script>`;
    case 'spa':
      return `<!-- 1. In index.html, before </body>: -->
<script src="${origin}/widget.js" data-key="${key}" async></script>

// 2. After login (your API computes the hash on the server, never in the browser):
window.HelpAssistChat.identify({ name: user.name, email: user.email, hash: userHashFromYourApi, pic: user.avatarUrl });

// 3. After logout, so the next person on this browser starts a fresh chat:
window.HelpAssistChat.reset();`;
  }
}

function Step({ n, title, info, children }: { n: number; title: string; info?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 pt-5 first:pt-0 border-t border-white/[0.06] first:border-t-0">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
        <span className="w-5 h-5 shrink-0 rounded-full bg-white/[0.12] text-zinc-100 text-[11px] font-semibold flex items-center justify-center">
          {n}
        </span>
        <span>{title}</span>
        {info && <InfoTip text={info} />}
      </h3>
      {children}
    </section>
  );
}

const chipBtn = (active: boolean) =>
  `apple-press text-xs px-3.5 py-1.5 rounded-full border transition-colors ${active
    ? 'bg-white/[0.14] text-white border-white/[0.2] font-medium'
    : 'text-zinc-400 border-white/[0.08] hover:text-zinc-200 hover:bg-white/[0.05]'
  }`;
const smallBtn = 'apple-press shrink-0 inline-flex items-center justify-center gap-1.5 text-xs font-medium min-w-[36px] min-h-[36px] px-2.5 sm:px-3.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100';

function buildAiPrompt(opts: {
  mode: IdentifyMode;
  askLoggedOut: boolean;
  origin: string;
  widgetKey: string;
  allowedSites: string[];
}): string {
  const { mode, askLoggedOut, origin, widgetKey, allowedSites } = opts;
  const sites = allowedSites.length ? allowedSites.join(', ') : '(none yet)';
  // Suggest a common dev address that isn't allowed yet, so the example is actually useful.
  const exampleDevSite =
    ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:8080', 'http://localhost:4321'].find(
      (site) => !allowedSites.includes(site),
    ) ?? 'http://127.0.0.1:3000';
  const lines: string[] = [
    'Add the HelpAssist chat widget to this website.',
    '',
    '## 1. Settings go in environment variables, not in code',
    'The HelpAssist address and widget key differ between local development and production, so never hard-code them.',
    'Add these two public settings (they are not secret) using the convention this project already uses:',
    `- HelpAssist address: ${origin}`,
    `- Widget key: ${widgetKey}`,
    'Names to use:',
    '- Next.js: NEXT_PUBLIC_INSTAFLOW_URL and NEXT_PUBLIC_INSTAFLOW_WIDGET_KEY',
    '- Vite (React, Vue, Svelte): VITE_INSTAFLOW_URL and VITE_INSTAFLOW_WIDGET_KEY',
    '- Server-rendered sites (PHP, Laravel, Django, Flask, Rails, WordPress): INSTAFLOW_URL and INSTAFLOW_WIDGET_KEY',
    'Put the values above in the local env file (.env.local or .env), add the names with empty values to .env.example if it exists,',
    'and if this project already loads the widget from a hard-coded address, replace that with these variables.',
    `At the end, give me the exact variable names and values to set in the production hosting provider (Vercel, Netlify, Coolify, etc.) using this project's naming convention, with the production HelpAssist address (${origin}) and widget key (${widgetKey})${mode === 'login' ? ', plus the name for the secret (value: I will paste it from the HelpAssist settings page)' : ''}. Remind me that public variables that are baked in at build time require a redeploy after they are set.`,
    '',
    '## 2. Load the widget on every page',
    'Add the script once, in the shared root layout/template (not on individual pages), just before </body>:',
    '<script src="{INSTAFLOW_URL}/widget.js" data-key="{INSTAFLOW_WIDGET_KEY}" async></script>',
    '',
    'Use the right place for this project:',
    '- Next.js App Router: app/layout.tsx inside <body>, with next/script:',
    '  <Script src={`${process.env.NEXT_PUBLIC_INSTAFLOW_URL}/widget.js`} data-key={process.env.NEXT_PUBLIC_INSTAFLOW_WIDGET_KEY} strategy="afterInteractive" />',
    '  Keep the root layout static: do not make it async and do not read cookies, headers or the session in it.',
    '- Next.js Pages Router: pages/_app.tsx (next/script) or pages/_document.tsx.',
    '- Vite / Create React App / Vue / Svelte single-page apps: index.html before </body> (or inject it from main.ts using the env variables).',
    '- WordPress: the theme footer (footer.php, before wp_footer()) or a header/footer scripts plugin.',
    '- PHP, Django, Flask, Rails, Laravel or plain HTML: the base template, before </body>.',
    'Load it only once.',
    'Only render the script when both the address and the widget key are set (non-empty). If either is missing, render nothing,',
    'so a forgotten variable never produces a broken "undefined/widget.js" request.',
  ];

  if (mode === 'login') {
    lines.push(
      '',
      '## 3. Tell the widget who is logged in (required)',
      'When a user is logged in, the widget must receive their name, email and a signature, so HelpAssist shows their real name with a "Verified" badge.',
      '',
      'a) Find how this project already gets the logged-in user (for example NextAuth getServerSession, Clerk currentUser, Supabase auth, a session cookie, Django request.user, Laravel Auth::user()). Use that; do not add a new login system.',
      'b) On the server only, compute the signature:',
      '   hash = HMAC-SHA256(key = the INSTAFLOW_WIDGET_SECRET environment variable, message = the user\'s email, trimmed and lower-cased), as a lowercase hex string.',
      '   Node: crypto.createHmac("sha256", process.env.INSTAFLOW_WIDGET_SECRET!).update(email.trim().toLowerCase()).digest("hex")',
      '   PHP: hash_hmac(\'sha256\', strtolower(trim($email)), getenv(\'INSTAFLOW_WIDGET_SECRET\'))',
      '   Python: hmac.new(os.environ["INSTAFLOW_WIDGET_SECRET"].encode(), email.strip().lower().encode(), hashlib.sha256).hexdigest()',
      'c) Send it to the widget. Pick the approach that matches this project:',
      '',
      '   Next.js, React, Vue and other JavaScript apps (keeps pages static and cacheable):',
      '   - Add a server endpoint, e.g. GET /api/helpassist/identity, that returns { name, email, hash, pic } for the logged-in user (pic = their profile picture URL, if the project has one),',
      '     returns 401 when nobody is logged in, and sends Cache-Control: no-store.',
      '   - Add a small client component (or app start-up code) that calls this endpoint once the page loads and, if it succeeds, calls',
      '     window.HelpAssistChat.identify({ name, email, hash, pic }). The widget script loads asynchronously, so wait until',
      '     window.HelpAssistChat exists (check every few hundred milliseconds, give up after about 10 seconds).',
      '     In Next.js, render this client component from the root layout; the layout itself stays static.',
      '   - Call window.HelpAssistChat.identify again after a successful login, and window.HelpAssistChat.reset() after logout.',
      '',
      '   Server-rendered templates (PHP, Laravel, Django, Flask, Rails, WordPress), where pages are built per request anyway:',
      '   - Add these attributes to the script tag when a user is logged in, and leave all three out when nobody is:',
      '     data-user-name="<user\'s name>" data-user-email="<user\'s email>" data-user-hash="<hash>" data-user-pic="<profile picture URL>"',
      '   - Escape the values for HTML.',
      '',
      'Security rules (important):',
      '- Read the secret only on the server, from the environment variable INSTAFLOW_WIDGET_SECRET.',
      '- Never hard-code the secret, never send it to the browser, and never give it a public prefix such as NEXT_PUBLIC_ or VITE_ (the address and widget key are public; the secret is not).',
      '- Never compute the hash in browser code.',
      '- Add an empty line INSTAFLOW_WIDGET_SECRET= to .env.example if it exists. Do not write the real secret anywhere; I will put it in .env myself.',
    );
    if (askLoggedOut) {
      lines.push(
        '',
        'Visitors who are not logged in will be asked for their name and email inside the chat itself; that needs no extra code.',
      );
    }
  } else if (mode === 'form') {
    lines.push(
      '',
      'Visitors are asked for their name and email inside the chat itself, so no other code is needed.',
    );
  }

  lines.push(
    '',
    `## ${mode === 'login' ? '4' : '3'}. Check that it works`,
    '- The project builds and type-checks without errors.',
    '- The round chat bubble appears in the bottom-right corner of the site, and the chat answers.',
  );
  if (mode === 'login') {
    lines.push(
      '- Logged in: send a chat message, then check that the HelpAssist Inbox shows your real name with a "Verified" badge.',
      '- Logged out: the chat still works.',
      '- Next.js: public pages that were static before are still static in the build output.',
    );
  }
  lines.push(
    `- The chat only loads on websites allowed in HelpAssist. Currently allowed: ${sites}.`,
    `  If you test on an address that isn't listed (for example ${exampleDevSite}), tell me so I can add it in HelpAssist under Settings, Website Chat Widget, step 1.`,
    '',
    'When you are done, list the files you changed and the environment variables I need to set in production.',
  );
  return lines.join('\n');
}

/** Visual appearance & launcher settings for the website chat widget (Chat Editor page). */
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "10:00" → "10 am", as visitors read it. */
function clock(time: string): string {
  const [h, m] = time.split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

/** "Mon–Fri, 10 am to 7 pm" */
function hoursLabel(s: TicketSettings): string {
  const days = [...s.days].sort((a, b) => a - b);
  const inARow = days.length > 2 && days[days.length - 1] - days[0] === days.length - 1;
  const names = inARow ? `${DAY_NAMES[days[0]]}–${DAY_NAMES[days[days.length - 1]]}` : days.map((d) => DAY_NAMES[d]).join(', ');
  return `${names || 'no days'}, ${clock(s.start)} to ${clock(s.end)}`;
}

const EDITOR_PAGES = [
  'brand', 'text', 'wallpaper', 'button', 'home', 'links', 'help', 'messages', 'waiting', 'popup', 'where',
] as const;
type EditorPage = (typeof EDITOR_PAGES)[number];
type EditorRow = SideRow<EditorPage>;

const EDITOR_INFO: Record<EditorPage, string> = {
  brand: 'The name, logo and colours visitors see, light or dark, and the small line at the bottom.',
  text: 'Fonts, text size, and the shape and colour of the message bubbles.',
  wallpaper: 'The background behind the messages.',
  button: 'The round button that opens the chat: where it sits on your website and how it looks.',
  home: 'The first screen visitors see: its headline, cover picture and layout.',
  links: 'Questions visitors can tap instead of typing, and cards that open a page of your website.',
  help: 'Let visitors find answers in your Help Center without leaving the chat.',
  messages: "The bot's first message, and what visitors can use while they write.",
  waiting: 'What visitors read while they wait for your team, and how you ask for a rating afterwards.',
  popup: 'A small message next to the chat button that invites visitors to chat.',
  where: 'Which pages and devices show the chat. The preview here always shows it.',
};

/** The screen the live preview turns to when a topic is opened. */
const EDITOR_VIEW: Record<EditorPage, PreviewMode> = {
  brand: 'home', text: 'chat', wallpaper: 'chat', button: 'launcher', home: 'home', links: 'home',
  help: 'home', messages: 'chat', waiting: 'home', popup: 'launcher', where: 'launcher',
};

/** A web address or a page of the same site ("/privacy"), as the server accepts it. */
const PRIVACY_LINK = /^(https?:\/\/\S+|\/(?!\/)\S*)$/i;

function ChatEditorSettings({
  project,
  onSave,
  saved,
  onPreviewChange,
  nav,
  onUndo,
  onOpenGeneral,
}: {
  nav: ReturnType<typeof useTopicPage<EditorPage>>;
  onUndo: () => void;
  onOpenGeneral?: () => void;
  project: ProjectDetail;
  onSave: (data: Record<string, unknown>, label: string) => Promise<void>;
  saved: string | null;
  onPreviewChange: (values: PreviewValues) => void;
}) {
  const ws = project.widget_settings;
  const [title, setTitle] = useState(ws.title ?? '');
  const [color, setColor] = useState(ws.color ?? '#111827');
  const [headerStyle, setHeaderStyle] = useState<HeaderStyle>(ws.header_style ?? 'default');
  const [headerColor, setHeaderColor] = useState(ws.header_color || '#071b3d');
  const [headerColor2, setHeaderColor2] = useState(ws.header_color_2 || ws.color || '#0b5cff');
  const [headerGradientType, setHeaderGradientType] = useState<HeaderGradientType>(
    ws.header_gradient_type ?? 'glow',
  );
  const [headerGradientAngle, setHeaderGradientAngle] = useState<number>(
    ws.header_gradient_angle ?? 135,
  );
  const [headerGradientHeight, setHeaderGradientHeight] = useState<number>(
    ws.header_gradient_height ?? 80,
  );
  const [headerSolidHeight, setHeaderSolidHeight] = useState<number>(
    ws.header_solid_height ?? 50,
  );
  const [greeting, setGreeting] = useState(ws.greeting ?? '');
  const [avatarUrl, setAvatarUrl] = useState(ws.avatar_url ?? '');
  const [theme, setTheme] = useState<WidgetTheme>(ws.theme ?? 'light');
  const [position, setPosition] = useState<WidgetPosition>(ws.position ?? 'right');
  const [sideOffset, setSideOffset] = useState<number>(ws.side_offset ?? 20);
  const [bottomOffset, setBottomOffset] = useState<number>(ws.bottom_offset ?? 20);
  const [launcherStyle, setLauncherStyle] = useState<LauncherStyle>(ws.launcher_style ?? 'circle');
  const [launcherLabel, setLauncherLabel] = useState(ws.launcher_label ?? 'Chat with us');
  const [launcherIcon, setLauncherIcon] = useState<LauncherIcon>(ws.launcher_icon ?? 'robot');
  const [launcherLogoUrl, setLauncherLogoUrl] = useState(ws.launcher_logo_url ?? '');
  const [inputPlaceholder, setInputPlaceholder] = useState(ws.input_placeholder ?? 'Ask a question…');
  const [showAttachments, setShowAttachments] = useState<boolean>(ws.show_attachments ?? true);
  const [showEmoji, setShowEmoji] = useState<boolean>(ws.show_emoji ?? true);
  const [showVoice, setShowVoice] = useState<boolean>(ws.show_voice ?? true);
  const [helpTab, setHelpTab] = useState<boolean>(Boolean(ws.help_tab));
  const [publishedArticles, setPublishedArticles] = useState<number | null>(null);
  const [articleChoices, setArticleChoices] = useState<{ id: number; title: string }[]>([]);
  useEffect(() => {
    api(`/api/projects/${project.id}/chat-editor/help-articles`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { published: number; articles?: { id: number; title: string }[] } | null) => {
        setPublishedArticles(d ? d.published : null);
        setArticleChoices(d?.articles ?? []);
      })
      .catch(() => setPublishedArticles(null));
  }, [project.id]);
  const [suggestedIds, setSuggestedIds] = useState<number[]>(ws.suggested_articles?.article_ids ?? []);
  const [suggestedRules, setSuggestedRules] = useState<{ page: string; article_ids: number[] }[]>(
    ws.suggested_articles?.rules ?? [],
  );
  const suggestedPayload = {
    article_ids: suggestedIds.slice(0, 5),
    rules: suggestedRules
      .map((r) => ({ page: r.page.trim(), article_ids: r.article_ids.slice(0, 5) }))
      .filter((r) => r.page && r.article_ids.length),
  };
  const titleOf = (id: number) => articleChoices.find((a) => a.id === id)?.title;
  const [soundEnabled, setSoundEnabled] = useState<boolean>(ws.sound_enabled ?? true);
  const [springyMessages, setSpringyMessages] = useState<boolean>(ws.springy_messages ?? true);
  const [emailAsk, setEmailAsk] = useState<boolean>(ws.email_ask ?? true);
  const savedBackTime = ws.back_time ?? !ws.away_text; // as the server decides until it is saved
  const [backTime, setBackTime] = useState<boolean>(savedBackTime);
  const [endChat, setEndChat] = useState<boolean>(ws.end_chat ?? true);
  const [botName, setBotName] = useState(ws.bot_name ?? '');
  const [privacyUrl, setPrivacyUrl] = useState(ws.privacy_url ?? '');
  const [privacyText, setPrivacyText] = useState(ws.privacy_text ?? '');
  const hours = project.ticket_settings;
  const [proactiveEnabled, setProactiveEnabled] = useState<boolean>(Boolean(ws.proactive_enabled));
  const [proactiveMessage, setProactiveMessage] = useState(
    ws.proactive_message ?? 'Need help? Ask us anything!',
  );
  const [proactiveDelaySeconds, setProactiveDelaySeconds] = useState<number>(
    ws.proactive_delay_seconds ?? 5,
  );
  const [proactiveRules, setProactiveRules] = useState<ProactiveRule[]>(
    Array.isArray(ws.proactive_rules) ? ws.proactive_rules : [],
  );
  const [awayText, setAwayText] = useState(ws.away_text ?? '');
  const [csatPrompt, setCsatPrompt] = useState(ws.csat_prompt ?? '');
  const [homeHeadline, setHomeHeadline] = useState(ws.home_headline ?? 'Hi there 👋');
  const [homeSubtitle, setHomeSubtitle] = useState(ws.home_subtitle ?? 'How can we help?');
  const [homeHeadlineColor, setHomeHeadlineColor] = useState(ws.home_headline_color ?? '');
  const [homeSubtitleColor, setHomeSubtitleColor] = useState(ws.home_subtitle_color ?? '');
  const [homeLogoPosition, setHomeLogoPosition] = useState<HomeLogoPosition>(
    ws.home_logo_position ?? 'left',
  );
  const [headerAlign, setHeaderAlign] = useState<HeaderAlign>(ws.header_align ?? 'left');
  const [headerUnderline, setHeaderUnderline] = useState<boolean>(Boolean(ws.header_underline));
  const [headerUnderlineHome, setHeaderUnderlineHome] = useState<boolean>(Boolean(ws.header_underline_home));
  const [layoutTab, setLayoutTab] = useState<'logo' | 'align' | 'underline'>('logo');
  const [starterPrompts, setStarterPrompts] = useState<string[]>(
    Array.isArray(ws.starter_prompts) ? ws.starter_prompts.slice(0, 4) : [],
  );
  const [homeLinks, setHomeLinks] = useState<HomeLink[]>(
    Array.isArray(ws.home_links) ? ws.home_links : [],
  );
  const [homeAsk, setHomeAsk] = useState<boolean>(Boolean(ws.home_ask));
  const [homeStretch, setHomeStretch] = useState<boolean>(Boolean(ws.home_stretch));
  const [homeCover, setHomeCover] = useState<HomeCover>(ws.home_cover ?? 'none');
  const [homeCoverUrl, setHomeCoverUrl] = useState(ws.home_cover_url ?? '');
  const [helpIcons, setHelpIcons] = useState<boolean>(Boolean(ws.help_icons));
  const [uploadingCover, setUploadingCover] = useState(false);
  const [coverError, setCoverError] = useState<string | null>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [responseTimeText, setResponseTimeText] = useState(ws.response_time_text ?? '');
  const [chatWallpaper, setChatWallpaper] = useState<ChatWallpaper>(ws.chat_wallpaper ?? 'none');
  const [bubbleStyle, setBubbleStyle] = useState<BubbleStyle>(ws.bubble_style ?? 'rounded');
  const savedFont: FontFamily = ws.font_family && FONT_IDS.has(ws.font_family) ? ws.font_family : 'system';
  const savedHeadingFont: FontFamily | '' = ws.heading_font && FONT_IDS.has(ws.heading_font) ? ws.heading_font : '';
  const savedTextSize: TextSize = ws.text_size ?? 'medium';
  const [fontFamily, setFontFamily] = useState<FontFamily>(savedFont);
  const [headingFont, setHeadingFont] = useState<FontFamily | ''>(savedHeadingFont);
  const [textSize, setTextSize] = useState<TextSize>(savedTextSize);
  const [visitorBubbleColor, setVisitorBubbleColor] = useState(ws.visitor_bubble_color ?? '');
  const [botBubbleColor, setBotBubbleColor] = useState(ws.bot_bubble_color ?? '');
  const [showPoweredBy, setShowPoweredBy] = useState(Boolean(ws.show_powered_by));
  const [showOnMobile, setShowOnMobile] = useState(ws.show_on_mobile !== false);
  const [hideOnPaths, setHideOnPaths] = useState(listToLines(ws.hide_on_paths));
  const [showOnlyOnPaths, setShowOnlyOnPaths] = useState(listToLines(ws.show_only_on_paths));
  const [poweredByText, setPoweredByText] = useState(ws.powered_by_text && ws.powered_by_text !== LEGACY_POWERED_BY ? ws.powered_by_text : 'Powered by HelpAssist');
  const [poweredByUrl, setPoweredByUrl] = useState(ws.powered_by_url ?? '');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [uploadingLauncherLogo, setUploadingLauncherLogo] = useState(false);
  const [launcherLogoError, setLauncherLogoError] = useState<string | null>(null);
  const launcherLogoInputRef = useRef<HTMLInputElement>(null);

  const clampOffset = (v: number) => Math.max(0, Math.min(120, Number.isFinite(v) ? Math.round(v) : 20));

  const cleanHomeLinks = (list: HomeLink[]): HomeLink[] =>
    list
      .map((item): HomeLink | null => {
        const linkTitle = (item.title || '').trim().slice(0, 50);
        let url = (item.url || '').trim().slice(0, 500);
        if (!linkTitle || !url) return null;
        if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) {
          if (!url.includes('://') && url.includes('.')) url = `https://${url}`;
          else return null;
        }
        return {
          title: linkTitle,
          subtitle: (item.subtitle || '').trim().slice(0, 80),
          url,
          icon: item.icon || 'link',
          new_tab: item.new_tab !== false,
        };
      })
      .filter((x): x is HomeLink => x !== null);

  useEffect(() => {
    onPreviewChange({
      title: title.trim(),
      color,
      greeting: greeting.trim(),
      theme,
      avatarUrl: avatarUrl.trim(),
      position,
      sideOffset: clampOffset(sideOffset),
      bottomOffset: clampOffset(bottomOffset),
      launcherStyle,
      launcherLabel: launcherLabel.trim(),
      launcherIcon,
      launcherLogoUrl: launcherLogoUrl.trim(),
      headerStyle,
      headerColor: headerStyle === 'default' ? '' : headerColor,
      headerColor2: headerStyle === 'gradient' ? headerColor2 : '',
      headerGradientType,
      headerGradientAngle: Math.max(0, Math.min(360, Number.isFinite(headerGradientAngle) ? Math.round(headerGradientAngle) : 135)),
      headerGradientHeight: Math.max(10, Math.min(100, Number.isFinite(headerGradientHeight) ? Math.round(headerGradientHeight) : 80)),
      headerSolidHeight: Math.max(10, Math.min(100, Number.isFinite(headerSolidHeight) ? Math.round(headerSolidHeight) : 50)),
      inputPlaceholder: inputPlaceholder.trim() || 'Ask a question…',
      showAttachments,
      showEmoji,
      showVoice,
      helpTab,
      soundEnabled,
      springyMessages,
      emailAsk,
      backTime,
      endChat,
      botName: botName.trim(),
      privacyUrl: privacyUrl.trim(),
      privacyText: privacyText.trim(),
      proactiveEnabled,
      proactiveMessage: proactiveMessage.trim(),
      proactiveDelaySeconds: clampOffset(proactiveDelaySeconds),
      proactiveRules: cleanProactiveRules(proactiveRules),
      awayText: awayText.trim(),
      csatPrompt: csatPrompt.trim(),
      homeHeadline: homeHeadline.trim() || 'Hi there 👋',
      homeSubtitle: homeSubtitle.trim() || 'How can we help?',
      homeHeadlineColor: homeHeadlineColor.trim(),
      homeSubtitleColor: homeSubtitleColor.trim(),
      homeLogoPosition,
      headerAlign,
      headerUnderline,
      headerUnderlineHome,
      starterPrompts: starterPrompts.map((p) => p.trim()).filter(Boolean).slice(0, 4),
      homeLinks: cleanHomeLinks(homeLinks),
      homeAsk,
      homeStretch,
      homeCover,
      homeCoverUrl: homeCoverUrl.trim(),
      helpIcons,
      suggestedIds: suggestedIds.join(),
      suggestedPreview: suggestedIds
        .map((id) => ({ id, title: titleOf(id) ?? '' }))
        .filter((a) => a.title),
      responseTimeText: responseTimeText.trim(),
      chatWallpaper,
      bubbleStyle,
      fontFamily,
      headingFont,
      textSize,
      visitorBubbleColor: visitorBubbleColor.trim(),
      botBubbleColor: botBubbleColor.trim(),
      showPoweredBy,
      poweredByText: poweredByText.trim() || 'Powered by HelpAssist',
      poweredByUrl: poweredByUrl.trim(),
    });
  }, [
    title,
    color,
    greeting,
    theme,
    avatarUrl,
    position,
    sideOffset,
    bottomOffset,
    launcherStyle,
    launcherLabel,
    launcherIcon,
    launcherLogoUrl,
    headerStyle,
    headerColor,
    headerColor2,
    headerGradientType,
    headerGradientAngle,
    headerGradientHeight,
    headerSolidHeight,
    inputPlaceholder,
    showAttachments,
    showEmoji,
    showVoice,
    helpTab,
    soundEnabled,
    springyMessages,
    emailAsk,
    backTime,
    endChat,
    botName,
    privacyUrl,
    privacyText,
    proactiveEnabled,
    proactiveMessage,
    proactiveDelaySeconds,
    proactiveRules,
    awayText,
    csatPrompt,
    homeHeadline,
    homeSubtitle,
    homeHeadlineColor,
    homeSubtitleColor,
    homeLogoPosition,
    headerAlign,
    headerUnderline,
    headerUnderlineHome,
    starterPrompts,
    homeLinks,
    homeAsk,
    homeStretch,
    homeCover,
    homeCoverUrl,
    helpIcons,
    suggestedIds,
    articleChoices,
    responseTimeText,
    chatWallpaper,
    bubbleStyle,
    fontFamily,
    headingFont,
    textSize,
    visitorBubbleColor,
    botBubbleColor,
    showPoweredBy,
    poweredByText,
    poweredByUrl,
    onPreviewChange,
  ]);

  const buildPayload = (overrides?: { avatar_url?: string; launcher_logo_url?: string; home_cover_url?: string }) => ({
    widget_settings: {
      ...project.widget_settings,
      title: title.trim(),
      color,
      header_style: headerStyle,
      header_color: headerStyle === 'default' ? '' : headerColor,
      header_color_2: headerStyle === 'gradient' ? headerColor2 : '',
      header_gradient_type: headerGradientType,
      header_gradient_angle: Math.max(0, Math.min(360, Number.isFinite(headerGradientAngle) ? Math.round(headerGradientAngle) : 135)),
      header_gradient_height: Math.max(10, Math.min(100, Number.isFinite(headerGradientHeight) ? Math.round(headerGradientHeight) : 80)),
      header_solid_height: Math.max(10, Math.min(100, Number.isFinite(headerSolidHeight) ? Math.round(headerSolidHeight) : 50)),
      greeting: greeting.trim(),
      avatar_url: overrides?.avatar_url !== undefined ? overrides.avatar_url : avatarUrl.trim(),
      theme,
      position,
      side_offset: clampOffset(sideOffset),
      bottom_offset: clampOffset(bottomOffset),
      launcher_style: launcherStyle,
      launcher_label: launcherLabel.trim() || 'Chat with us',
      launcher_icon: launcherIcon,
      launcher_logo_url:
        overrides?.launcher_logo_url !== undefined ? overrides.launcher_logo_url : launcherLogoUrl.trim(),
      input_placeholder: inputPlaceholder.trim() || 'Ask a question…',
      show_attachments: showAttachments,
      show_emoji: showEmoji,
      show_voice: showVoice,
      help_tab: helpTab,
      sound_enabled: soundEnabled,
      springy_messages: springyMessages,
      email_ask: emailAsk,
      back_time: backTime,
      end_chat: endChat,
      bot_name: botName.trim(),
      privacy_url: PRIVACY_LINK.test(privacyUrl.trim()) ? privacyUrl.trim() : '',
      privacy_text: privacyText.trim(),
      proactive_enabled: proactiveEnabled,
      proactive_message: proactiveMessage.trim() || 'Need help? Ask us anything!',
      proactive_delay_seconds: clampOffset(proactiveDelaySeconds),
      proactive_rules: cleanProactiveRules(proactiveRules),
      away_text: awayText.trim(),
      csat_prompt: csatPrompt.trim(),
      home_headline: homeHeadline.trim() || 'Hi there 👋',
      home_subtitle: homeSubtitle.trim() || 'How can we help?',
      home_headline_color: homeHeadlineColor.trim(),
      home_subtitle_color: homeSubtitleColor.trim(),
      home_logo_position: homeLogoPosition,
      header_align: headerAlign,
      header_underline: headerUnderline,
      header_underline_home: headerUnderlineHome,
      starter_prompts: starterPrompts.map((p) => p.trim()).filter(Boolean).slice(0, 4),
      home_links: cleanHomeLinks(homeLinks),
      home_ask: homeAsk,
      home_stretch: homeStretch,
      home_cover: homeCover,
      home_cover_url: overrides?.home_cover_url ?? homeCoverUrl.trim(),
      help_icons: helpIcons,
      suggested_articles: suggestedPayload,
      response_time_text: responseTimeText.trim(),
      chat_wallpaper: chatWallpaper,
      bubble_style: bubbleStyle,
      font_family: fontFamily,
      heading_font: headingFont,
      text_size: textSize,
      visitor_bubble_color: visitorBubbleColor.trim(),
      bot_bubble_color: botBubbleColor.trim(),
      show_powered_by: showPoweredBy,
      show_on_mobile: showOnMobile,
      hide_on_paths: linesToList(hideOnPaths),
      show_only_on_paths: linesToList(showOnlyOnPaths),
      powered_by_text: poweredByText.trim() || 'Powered by HelpAssist',
      powered_by_url: poweredByUrl.trim(),
    },
  });

  const uploadImage = async (
    file: File,
    opts: {
      setUploading: (v: boolean) => void;
      setErr: (msg: string | null) => void;
      inputRef: React.RefObject<HTMLInputElement>;
      onSuccess: (url: string) => Promise<void>;
    },
  ) => {
    const tooBig = imageTooBig(file);
    opts.setErr(tooBig);
    if (tooBig) {
      if (opts.inputRef.current) opts.inputRef.current.value = '';
      return;
    }
    opts.setUploading(true);
    const form = new FormData();
    form.append('file', file);
    const res = await api('/api/media/upload', { method: 'POST', body: form });
    opts.setUploading(false);
    if (opts.inputRef.current) opts.inputRef.current.value = '';
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      opts.setErr(typeof data?.detail === 'string' ? data.detail : 'Upload failed');
      return;
    }
    const data = await res.json();
    if (data?.url) await opts.onSuccess(data.url);
  };

  const uploadAvatar = (file: File) =>
    uploadImage(file, {
      setUploading: setUploadingAvatar,
      setErr: setAvatarError,
      inputRef: avatarInputRef,
      onSuccess: async (url) => {
        setAvatarUrl(url);
        await onSave(buildPayload({ avatar_url: url }), 'chat-editor');
      },
    });

  const uploadLauncherLogo = (file: File) =>
    uploadImage(file, {
      setUploading: setUploadingLauncherLogo,
      setErr: setLauncherLogoError,
      inputRef: launcherLogoInputRef,
      onSuccess: async (url) => {
        setLauncherLogoUrl(url);
        await onSave(buildPayload({ launcher_logo_url: url }), 'chat-editor');
      },
    });

  const uploadCover = (file: File) =>
    uploadImage(file, {
      setUploading: setUploadingCover,
      setErr: setCoverError,
      inputRef: coverInputRef,
      onSuccess: async (url) => {
        setHomeCoverUrl(url);
        await onSave(buildPayload({ home_cover_url: url }), 'chat-editor');
      },
    });

  /** What was typed but not saved yet, topic by topic. */
  const dirty: Record<EditorPage, boolean> = {
    brand:
      title !== (ws.title ?? '') ||
      color !== (ws.color ?? '#111827') ||
      avatarUrl !== (ws.avatar_url ?? '') ||
      theme !== (ws.theme ?? 'light') ||
      headerStyle !== (ws.header_style ?? 'default') ||
      (headerStyle !== 'default' && headerColor !== (ws.header_color || '#071b3d')) ||
      (headerStyle === 'solid' && headerSolidHeight !== (ws.header_solid_height ?? 50)) ||
      (headerStyle === 'gradient' &&
        (headerColor2 !== (ws.header_color_2 || ws.color || '#0b5cff') ||
          headerGradientType !== (ws.header_gradient_type ?? 'glow') ||
          headerGradientHeight !== (ws.header_gradient_height ?? 80) ||
          (headerGradientType === 'custom' &&
            headerGradientAngle !== (ws.header_gradient_angle ?? 135)))) ||
      showPoweredBy !== Boolean(ws.show_powered_by) ||
      poweredByText !== (ws.powered_by_text && ws.powered_by_text !== LEGACY_POWERED_BY ? ws.powered_by_text : 'Powered by HelpAssist') ||
      poweredByUrl !== (ws.powered_by_url ?? '') ||
      (PRIVACY_LINK.test(privacyUrl.trim()) ? privacyUrl.trim() : '') !== (ws.privacy_url ?? '') ||
      privacyText.trim() !== (ws.privacy_text ?? ''),
    text:
      bubbleStyle !== (ws.bubble_style ?? 'rounded') ||
      fontFamily !== savedFont ||
      headingFont !== savedHeadingFont ||
      textSize !== savedTextSize ||
      visitorBubbleColor !== (ws.visitor_bubble_color ?? '') ||
      botBubbleColor !== (ws.bot_bubble_color ?? ''),
    wallpaper: chatWallpaper !== (ws.chat_wallpaper ?? 'none'),
    home:
      homeHeadline !== (ws.home_headline ?? 'Hi there 👋') ||
      homeSubtitle !== (ws.home_subtitle ?? 'How can we help?') ||
      homeHeadlineColor !== (ws.home_headline_color ?? '') ||
      homeSubtitleColor !== (ws.home_subtitle_color ?? '') ||
      homeLogoPosition !== (ws.home_logo_position ?? 'left') ||
      headerAlign !== (ws.header_align ?? 'left') ||
      headerUnderline !== Boolean(ws.header_underline) ||
      headerUnderlineHome !== Boolean(ws.header_underline_home) ||
      homeAsk !== Boolean(ws.home_ask) ||
      homeStretch !== Boolean(ws.home_stretch) ||
      homeCover !== (ws.home_cover ?? 'none') ||
      homeCoverUrl.trim() !== (ws.home_cover_url ?? ''),
    links:
      JSON.stringify(starterPrompts.map((p) => p.trim()).filter(Boolean).slice(0, 4)) !==
      JSON.stringify((ws.starter_prompts ?? []).map((p) => p.trim()).filter(Boolean).slice(0, 4)) ||
      JSON.stringify(cleanHomeLinks(homeLinks)) !==
      JSON.stringify(cleanHomeLinks(ws.home_links ?? [])),
    help:
      helpTab !== Boolean(ws.help_tab) ||
      helpIcons !== Boolean(ws.help_icons) ||
      JSON.stringify(suggestedPayload) !==
        JSON.stringify({
          article_ids: ws.suggested_articles?.article_ids ?? [],
          rules: ws.suggested_articles?.rules ?? [],
        }),
    button:
      position !== (ws.position ?? 'right') ||
      clampOffset(sideOffset) !== (ws.side_offset ?? 20) ||
      clampOffset(bottomOffset) !== (ws.bottom_offset ?? 20) ||
      launcherStyle !== (ws.launcher_style ?? 'circle') ||
      launcherLabel !== (ws.launcher_label ?? 'Chat with us') ||
      launcherIcon !== (ws.launcher_icon ?? 'robot') ||
      launcherLogoUrl !== (ws.launcher_logo_url ?? ''),
    messages:
      greeting !== (ws.greeting ?? '') ||
      botName.trim() !== (ws.bot_name ?? '') ||
      inputPlaceholder !== (ws.input_placeholder ?? 'Ask a question…') ||
      showAttachments !== (ws.show_attachments ?? true) ||
      showEmoji !== (ws.show_emoji ?? true) ||
      showVoice !== (ws.show_voice ?? true) ||
      soundEnabled !== (ws.sound_enabled ?? true) ||
      springyMessages !== (ws.springy_messages ?? true),
    waiting:
      responseTimeText !== (ws.response_time_text ?? '') ||
      awayText !== (ws.away_text ?? '') ||
      emailAsk !== (ws.email_ask ?? true) ||
      backTime !== savedBackTime ||
      endChat !== (ws.end_chat ?? true) ||
      csatPrompt !== (ws.csat_prompt ?? ''),
    popup:
      proactiveEnabled !== Boolean(ws.proactive_enabled) ||
      proactiveMessage !== (ws.proactive_message ?? 'Need help? Ask us anything!') ||
      clampOffset(proactiveDelaySeconds) !== (ws.proactive_delay_seconds ?? 5) ||
      JSON.stringify(cleanProactiveRules(proactiveRules)) !==
      JSON.stringify(cleanProactiveRules(ws.proactive_rules ?? [])),
    where:
      showOnMobile !== (ws.show_on_mobile !== false) ||
      JSON.stringify(linesToList(hideOnPaths)) !== JSON.stringify(linesToList(listToLines(ws.hide_on_paths))) ||
      JSON.stringify(linesToList(showOnlyOnPaths)) !== JSON.stringify(linesToList(listToLines(ws.show_only_on_paths))),
  };

  const row = (id: EditorPage, title: string, icon: EditorRow['icon'], tint: string, detail?: string): EditorRow => ({
    id, title, icon, tint, detail, unsaved: dirty[id],
  });
  const onOff = (on: boolean) => (on ? 'On' : 'Off');
  const groups: { title: string; rows: EditorRow[] }[] = [
    {
      title: 'Look',
      rows: [
        row('brand', 'Logo & colours', Palette, 'bg-sky-500/15 text-sky-300'),
        row('text', 'Text & bubbles', Type, 'bg-violet-500/15 text-violet-300'),
        row('wallpaper', 'Wallpaper', ImageIcon, 'bg-teal-500/15 text-teal-300'),
      ],
    },
    {
      title: 'Screens',
      rows: [
        row('button', 'Chat button', MousePointerClick, 'bg-emerald-500/15 text-emerald-300'),
        row('home', 'Home screen', Home, 'bg-amber-500/15 text-amber-300'),
        row('links', 'Questions & links', Link2, 'bg-sky-500/15 text-sky-300'),
        row('help', 'Help articles', BookOpen, 'bg-violet-500/15 text-violet-300', onOff(helpTab)),
      ],
    },
    {
      title: 'Chatting',
      rows: [
        row('messages', 'Messages', MessageSquare, 'bg-emerald-500/15 text-emerald-300'),
        row('waiting', 'Waiting & rating', Clock, 'bg-amber-500/15 text-amber-300'),
      ],
    },
    {
      title: 'On your website',
      rows: [
        row('popup', 'Welcome pop-up', Megaphone, 'bg-teal-500/15 text-teal-300', onOff(proactiveEnabled)),
        row('where', 'Where it shows', Globe, 'bg-sky-500/15 text-sky-300'),
      ],
    },
  ];

  // A doodle wallpaper brings its own visitor bubble colour, unless one is picked below.
  // "Auto" follows each visitor's device; here it is shown in the dashboard's own mode.
  const dashboardLight = useLightMode();
  const wallpaperLight = theme === 'light' || (theme === 'auto' && dashboardLight);
  const doodleTheme = CHAT_THEMES.find((t) => t.group === 'doodle' && t.id === chatWallpaper);
  const doodleBubble = (wallpaperLight && doodleTheme?.meLight) || doodleTheme?.me;
  // Black and grey brands get blue visitor bubbles in the widget, so the small previews do too.
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) || 0);
  const greyBrand = Math.max(r, g, b) < 70 || (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b) < 0.35;
  const wallpaperAccent = visitorBubbleColor || (greyBrand ? '#007aff' : color);

  const isTextDefault =
    bubbleStyle === 'rounded' &&
    fontFamily === 'system' &&
    headingFont === '' &&
    textSize === 'medium' &&
    visitorBubbleColor === '' &&
    botBubbleColor === '';

  const resetText = () => {
    setBubbleStyle('rounded');
    setFontFamily('system');
    setHeadingFont('');
    setTextSize('medium');
    setVisitorBubbleColor('');
    setBotBubbleColor('');
  };

  // Phones: the list, then a page per topic. Computers: the list, and the chosen topic beside it.
  const rows = groups.flatMap((g) => g.rows);
  const unsaved = rows.filter((r) => r.unsaved);
  const topic = (id: EditorPage, children: React.ReactNode) => {
    const row = rows.find((r) => r.id === id)!;
    const Icon = row.icon;
    return (
      <SettingsGroup id={id} nav={nav}>
        <SectionTitle icon={<Icon />} tint={row.tint} title={row.title} info={EDITOR_INFO[id]} />
        <div className={card}>{children}</div>
      </SettingsGroup>
    );
  };

  return (
    <div ref={nav.box} className="topic-cards flex-1 min-h-0 flex">
      {!nav.phone && (
        <div className="w-[252px] shrink-0 min-h-0 p-4 pr-0">
          <SideList label="Chat Editor topics" groups={groups} page={nav.page} onOpen={nav.open} scrolls />
        </div>
      )}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        <div data-topic-scroll className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden no-scrollbar relative p-4">
          {nav.phone && !nav.page && <SettingsPhoneList groups={groups} cameBack={nav.cameBack} onOpen={nav.open} />}
          {nav.phone && nav.page && (
            <div className="mb-3">
              <SettingsBack label="Chat Editor" onBack={nav.back} />
            </div>
          )}
          {topic('brand', <>
            <div className="grid grid-cols-[1fr_auto] gap-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Chat title</label>
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={project.name} maxLength={60} className={inputCls} />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Accent colour</label>
                <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Accent colour" className="h-[42px] w-16 bg-black/20 border border-white/[0.08] rounded-xl p-1 cursor-pointer" />
              </div>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Chatbot avatar / logo (optional)</label>
              <div className="flex flex-wrap items-center gap-2">
                {avatarUrl.trim().startsWith('http') && (
                  <img
                    src={avatarUrl.trim()}
                    alt=""
                    className="w-9 h-9 rounded-full object-cover border border-white/[0.1] shrink-0"
                  />
                )}
                <input
                  value={avatarUrl}
                  onChange={(e) => setAvatarUrl(e.target.value)}
                  placeholder="https://yoursite.com/logo.png or upload"
                  maxLength={1000}
                  className={`${inputCls} flex-1 min-w-[160px]`}
                />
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
                  className="apple-press shrink-0 min-h-[40px] md:min-h-0 px-3.5 py-2 rounded-full text-xs font-medium bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 disabled:opacity-50"
                >
                  {uploadingAvatar ? 'Uploading…' : 'Upload'}
                </button>
                {avatarUrl.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setAvatarUrl('');
                      void onSave(buildPayload({ avatar_url: '' }), 'chat-editor');
                    }}
                    className="shrink-0 px-3 py-2 rounded-full text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                  >
                    Clear
                  </button>
                )}
              </div>
              {avatarError && <p className="text-[11px] text-rose-400 mt-1">{avatarError}</p>}
            </div>
            <div>
              <label className="flex items-center gap-1.5 text-xs text-zinc-400 mb-1">
                <span>Theme</span>
                <InfoTip text="Light or dark to match each visitor's phone or computer. The preview follows your own device." />
              </label>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Chat theme">
                {THEMES.map((t) => (
                  <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} onClick={() => setTheme(t.id)} className={chipBtn(theme === t.id)}>
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-2.5">
              <label className="block text-xs text-zinc-400">Header and Home background</label>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Header style">
                  {HEADER_STYLES.map((hs) => (
                    <button
                      key={hs.id}
                      type="button"
                      role="radio"
                      aria-checked={headerStyle === hs.id}
                      onClick={() => setHeaderStyle(hs.id)}
                      className={chipBtn(headerStyle === hs.id)}
                    >
                      {hs.label}
                    </button>
                  ))}
                </div>
                {headerStyle === 'solid' && (
                  <input
                    type="color"
                    value={headerColor}
                    onChange={(e) => setHeaderColor(e.target.value)}
                    aria-label="Header colour"
                    className="h-[34px] w-14 bg-black/20 border border-white/[0.08] rounded-xl p-1 cursor-pointer"
                  />
                )}
              </div>
              {headerStyle === 'solid' && (
                <div className="flex items-center gap-3 rounded-xl bg-black/20 border border-white/[0.06] p-3">
                  <span className="text-xs text-zinc-400 shrink-0" title="How far down the Home screen the colour reaches">
                    Colour height
                  </span>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={10}
                    value={headerSolidHeight}
                    onChange={(e) => setHeaderSolidHeight(Number(e.target.value))}
                    aria-label="Colour height"
                    className="flex-1 accent-white"
                  />
                  <span className="text-xs text-zinc-200 w-10 text-right">{headerSolidHeight}%</span>
                </div>
              )}
              {headerStyle === 'gradient' && (
                <div className="space-y-2.5 rounded-xl bg-black/20 border border-white/[0.06] p-3">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                      <span>Start</span>
                      <input
                        type="color"
                        value={headerColor}
                        onChange={(e) => setHeaderColor(e.target.value)}
                        aria-label="Gradient start colour"
                        className="h-8 w-12 bg-black/30 border border-white/[0.08] rounded-lg p-0.5 cursor-pointer"
                      />
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                      <span>Glow / End</span>
                      <input
                        type="color"
                        value={headerColor2}
                        onChange={(e) => setHeaderColor2(e.target.value)}
                        aria-label="Gradient end colour"
                        className="h-8 w-12 bg-black/30 border border-white/[0.08] rounded-lg p-0.5 cursor-pointer"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Gradient style">
                    {GRADIENT_TYPES.map((gt) => (
                      <button
                        key={gt.id}
                        type="button"
                        role="radio"
                        aria-checked={headerGradientType === gt.id}
                        onClick={() => setHeaderGradientType(gt.id)}
                        className={chipBtn(headerGradientType === gt.id)}
                      >
                        {gt.label}
                      </button>
                    ))}
                  </div>
                  {headerGradientType === 'custom' && (
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-zinc-400">Angle</span>
                      <input
                        type="range"
                        min={0}
                        max={360}
                        value={headerGradientAngle}
                        onChange={(e) => setHeaderGradientAngle(Number(e.target.value))}
                        className="flex-1 accent-white"
                      />
                      <span className="text-xs text-zinc-200 w-10 text-right">{headerGradientAngle}°</span>
                    </div>
                  )}
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-zinc-400 shrink-0" title="How far down the Home screen the colour reaches">
                      Gradient height
                    </span>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      step={10}
                      value={headerGradientHeight}
                      onChange={(e) => setHeaderGradientHeight(Number(e.target.value))}
                      aria-label="Gradient height"
                      className="flex-1 accent-white"
                    />
                    <span className="text-xs text-zinc-200 w-10 text-right">{headerGradientHeight}%</span>
                  </div>
                </div>
              )}
            </div>
            <div className="pt-2 border-t border-white/[0.06]">
              <div className="flex items-center justify-between gap-4 py-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-zinc-300">Show “Powered by” footer</span>
                  <InfoTip text="Optional small branding footer at the bottom of the widget (off for white-label)" />
                </div>
                <Switch checked={showPoweredBy} onChange={setShowPoweredBy} label="Show Powered by footer" />
              </div>
              {showPoweredBy && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Footer text</label>
                    <input
                      value={poweredByText}
                      onChange={(e) => setPoweredByText(e.target.value)}
                      placeholder="Powered by HelpAssist"
                      maxLength={60}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Footer link (optional)</label>
                    <input
                      value={poweredByUrl}
                      onChange={(e) => setPoweredByUrl(e.target.value)}
                      placeholder="https://yoursite.com"
                      maxLength={300}
                      className={inputCls}
                    />
                  </div>
                </div>
              )}
              <div className="py-1">
                <label htmlFor="privacy-link" className="flex items-center gap-1.5 text-xs text-zinc-400 mb-1 mt-2">
                  <span>Privacy policy link <span className="text-zinc-500 font-normal">· optional</span></span>
                  <InfoTip text="Adds a small line under the typing box until the visitor sends a first message, and under the name and email form. Leave it empty to hide the line." />
                </label>
                <input
                  id="privacy-link"
                  value={privacyUrl}
                  onChange={(e) => setPrivacyUrl(e.target.value)}
                  onBlur={() => {
                    const link = privacyUrl.trim();
                    if (/^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/.test(link)) setPrivacyUrl(`https://${link}`);
                  }}
                  placeholder="https://yoursite.com/privacy"
                  maxLength={300}
                  className={inputCls}
                />
                {privacyUrl.trim() && !PRIVACY_LINK.test(privacyUrl.trim()) && (
                  <p className="text-[11px] text-rose-400 mt-1">Enter a full link, like https://yoursite.com/privacy</p>
                )}
                {PRIVACY_LINK.test(privacyUrl.trim()) && (
                  <div className="mt-2">
                    <label htmlFor="privacy-text" className="block text-xs text-zinc-400 mb-1">Privacy line</label>
                    <input
                      id="privacy-text"
                      value={privacyText}
                      onChange={(e) => setPrivacyText(e.target.value)}
                      placeholder="By chatting, you agree to our privacy policy."
                      maxLength={120}
                      className={inputCls}
                    />
                  </div>
                )}
              </div>
            </div>
          </>)}
          {topic('text', <>
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5">Body font</label>
                  <FontPicker label="Body font" value={fontFamily} onChange={(v) => setFontFamily((v || 'system') as FontFamily)} />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5">Heading font</label>
                  <FontPicker label="Heading font" value={headingFont} onChange={setHeadingFont} allowSame />
                </div>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">Message text size</label>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ['small', 'Small'],
                      ['medium', 'Medium'],
                      ['large', 'Large'],
                    ] as const
                  ).map(([id, label]) => (
                    <button key={id} type="button" onClick={() => setTextSize(id)} className={chipBtn(textSize === id)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="pt-2 border-t border-white/[0.06]">
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">Bubble corners</label>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ['rounded', 'Rounded'],
                      ['compact', 'Compact'],
                      ['pill', 'Pill'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setBubbleStyle(id)}
                      className={chipBtn(bubbleStyle === id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/[0.06]">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs text-zinc-400">Visitor bubble colour</label>
                  {visitorBubbleColor && (
                    <button
                      type="button"
                      onClick={() => setVisitorBubbleColor('')}
                      className="text-[11px] text-zinc-400 hover:text-white"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={visitorBubbleColor || doodleBubble || '#007aff'}
                    onChange={(e) => setVisitorBubbleColor(e.target.value)}
                    className="w-10 h-9 rounded-lg border border-white/[0.08] bg-white/[0.04] cursor-pointer"
                  />
                  <span className="text-[11px] text-zinc-500">
                    {visitorBubbleColor || (doodleBubble ? 'From the wallpaper' : 'Default (accent)')}
                  </span>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs text-zinc-400">Bot / team bubble colour</label>
                  {botBubbleColor && (
                    <button
                      type="button"
                      onClick={() => setBotBubbleColor('')}
                      className="text-[11px] text-zinc-400 hover:text-white"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={botBubbleColor || '#2c2c2e'}
                    onChange={(e) => setBotBubbleColor(e.target.value)}
                    className="w-10 h-9 rounded-lg border border-white/[0.08] bg-white/[0.04] cursor-pointer"
                  />
                  <span className="text-[11px] text-zinc-500">
                    {botBubbleColor || 'Default (neutral)'}
                  </span>
                </div>
              </div>
            </div>
            <div className="flex justify-end pt-2 border-t border-white/[0.06]">
              <button
                type="button"
                disabled={isTextDefault}
                onClick={resetText}
                className="text-xs text-zinc-400 hover:text-white disabled:opacity-40 disabled:pointer-events-none px-3 py-1.5 rounded-full hover:bg-white/[0.06] transition-colors"
              >
                Reset to defaults
              </button>
            </div>
          </>)}
          {topic('wallpaper', <>
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">Chat wallpaper</label>
              <WidgetWallpaperPicker
                value={chatWallpaper}
                onChange={setChatWallpaper}
                accent={wallpaperAccent}
                light={wallpaperLight}
              />
            </div>
          </>)}
          {topic('home', <>
            <div className="grid grid-cols-1 sm:grid-cols-2 items-end gap-3">
              <div>
                <div className="flex items-center gap-1.5 mb-1">
                  <label className="block text-xs text-zinc-400">Home headline</label>
                  <InfoTip text='Use {name} (or "Hi there") to greet logged-in visitors by first name — falls back to "there" for anonymous visitors.' />
                </div>
                <input
                  value={homeHeadline}
                  onChange={(e) => setHomeHeadline(e.target.value)}
                  placeholder="Hi there 👋"
                  maxLength={60}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Home subtitle</label>
                <input
                  value={homeSubtitle}
                  onChange={(e) => setHomeSubtitle(e.target.value)}
                  placeholder="How can we help?"
                  maxLength={100}
                  className={inputCls}
                />
              </div>
            </div>
            <div className="space-y-2.5 pt-3 border-t border-white/[0.06]">
              <div>
                <div className="text-xs text-zinc-200">Cover at the top of Home</div>
                <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                  A band of colour or your own picture, with your logo on its edge.
                  {headerStyle !== 'default' && ' On Home it takes the place of the header colour.'}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Cover at the top of Home">
                {HOME_COVERS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={homeCover === c.id}
                    onClick={() => setHomeCover(c.id)}
                    className={chipBtn(homeCover === c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              {homeCover === 'image' && (
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    {homeCoverUrl.trim().startsWith('http') && (
                      <img
                        src={homeCoverUrl.trim()}
                        alt=""
                        className="w-20 h-9 rounded-lg object-cover border border-white/[0.1] shrink-0"
                      />
                    )}
                    <input
                      value={homeCoverUrl}
                      onChange={(e) => setHomeCoverUrl(e.target.value)}
                      placeholder="https://yoursite.com/cover.jpg or upload"
                      aria-label="Cover picture link"
                      maxLength={1000}
                      className={`${inputCls} flex-1 min-w-[160px]`}
                    />
                    <input
                      ref={coverInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void uploadCover(file);
                      }}
                    />
                    <button
                      type="button"
                      disabled={uploadingCover}
                      onClick={() => coverInputRef.current?.click()}
                      className="apple-press shrink-0 min-h-[40px] md:min-h-0 px-3.5 py-2 rounded-full text-xs font-medium bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 disabled:opacity-50"
                    >
                      {uploadingCover ? 'Uploading…' : 'Upload'}
                    </button>
                  </div>
                  {coverError ? (
                    <p className="text-[11px] text-rose-400 mt-1">{coverError}</p>
                  ) : (
                    <p className="text-[11px] text-zinc-500 mt-1.5">
                      {homeCoverUrl.trim()
                        ? 'Wide pictures look best, about 960 × 280.'
                        : 'Add a picture first. Until then, visitors see Home without a cover.'}
                    </p>
                  )}
                </div>
              )}
              {homeCover !== 'none' && (
                <div className="flex items-start justify-between gap-4 pt-1">
                  <div>
                    <div className="text-xs text-zinc-200">Stretchy cover</div>
                    <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                      Scroll up at the top of Home and the cover stretches like a rubber band, then springs back.
                    </p>
                  </div>
                  <Switch checked={homeStretch} onChange={setHomeStretch} label="Stretchy cover" />
                </div>
              )}
            </div>
            <div className="flex items-start justify-between gap-4 pt-3 border-t border-white/[0.06]">
              <div className="min-w-0">
                <div className="text-xs text-zinc-200">Question box on Home</div>
                <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                  Visitors type their question right on the first screen, instead of tapping "Send us a
                  message" first. The chat opens with it already sent.
                </p>
              </div>
              <Switch checked={homeAsk} onChange={setHomeAsk} label="Question box on Home" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Headline colour</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={homeHeadlineColor || '#a1a1aa'}
                    onChange={(e) => setHomeHeadlineColor(e.target.value)}
                    aria-label="Home headline colour"
                    className="h-9 w-14 bg-black/20 border border-white/[0.08] rounded-xl p-1 cursor-pointer"
                  />
                  {homeHeadlineColor ? (
                    <button
                      type="button"
                      onClick={() => setHomeHeadlineColor('')}
                      className="px-2.5 py-1 rounded-full text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                    >
                      Auto
                    </button>
                  ) : (
                    <span className="text-[11px] text-zinc-500">Auto</span>
                  )}
                </div>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Subtitle colour</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={homeSubtitleColor || '#ffffff'}
                    onChange={(e) => setHomeSubtitleColor(e.target.value)}
                    aria-label="Home subtitle colour"
                    className="h-9 w-14 bg-black/20 border border-white/[0.08] rounded-xl p-1 cursor-pointer"
                  />
                  {homeSubtitleColor ? (
                    <button
                      type="button"
                      onClick={() => setHomeSubtitleColor('')}
                      className="px-2.5 py-1 rounded-full text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                    >
                      Auto
                    </button>
                  ) : (
                    <span className="text-[11px] text-zinc-500">Auto</span>
                  )}
                </div>
              </div>
            </div>
            <div>
              <div className="flex items-center gap-4 border-b border-white/[0.08] mb-2.5" role="tablist">
                {(
                  [
                    { id: 'logo', label: 'Logo position' },
                    { id: 'align', label: 'Alignment' },
                    { id: 'underline', label: 'Underline' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={layoutTab === t.id}
                    onClick={() => setLayoutTab(t.id)}
                    className={`pb-2 text-xs font-medium whitespace-nowrap border-b-2 -mb-px transition-colors ${
                      layoutTab === t.id
                        ? 'border-white text-white'
                        : 'border-transparent text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {layoutTab === 'logo' && (
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Home logo position">
                  {HOME_LOGO_POSITIONS.map((lp) => (
                    <button
                      key={lp.id}
                      type="button"
                      role="radio"
                      aria-checked={homeLogoPosition === lp.id}
                      onClick={() => setHomeLogoPosition(lp.id)}
                      className={chipBtn(homeLogoPosition === lp.id)}
                    >
                      {lp.label}
                    </button>
                  ))}
                </div>
              )}

              {layoutTab === 'align' && (
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Heading alignment">
                  {HEADER_ALIGNS.map((ha) => (
                    <button
                      key={ha.id}
                      type="button"
                      role="radio"
                      aria-checked={headerAlign === ha.id}
                      onClick={() => setHeaderAlign(ha.id)}
                      className={chipBtn(headerAlign === ha.id)}
                    >
                      {ha.label}
                    </button>
                  ))}
                </div>
              )}

              {layoutTab === 'underline' && (
                <div className="flex flex-wrap items-center gap-5 py-0.5">
                  <div className="flex items-center gap-2">
                    <Switch checked={headerUnderlineHome} onChange={setHeaderUnderlineHome} label="Home underline" />
                    <span className="text-xs text-zinc-300">Home</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch checked={headerUnderline} onChange={setHeaderUnderline} label="Messages and Tickets underline" />
                    <span className="text-xs text-zinc-300">Messages &amp; Tickets</span>
                  </div>
                </div>
              )}
            </div>
          </>)}
          {topic('links', <>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs text-zinc-400">Questions to tap (up to 4)</label>
                {starterPrompts.length < 4 && (
                  <button
                    type="button"
                    onClick={() => setStarterPrompts((cur) => [...cur, ''])}
                    className="apple-press shrink-0 whitespace-nowrap text-xs font-medium px-3 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100"
                  >
                    + Add question
                  </button>
                )}
              </div>
              {starterPrompts.length === 0 ? (
                <p className="text-[11px] text-zinc-500">
                  No starter questions yet. Add chips like “Pricing”, “Track order”, or “Book a demo”.
                </p>
              ) : (
                <div className="space-y-2">
                  {starterPrompts.map((prompt, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <input
                        value={prompt}
                        onChange={(e) =>
                          setStarterPrompts((cur) => cur.map((item, i) => (i === idx ? e.target.value : item)))
                        }
                        placeholder={['Pricing', 'Track my order', 'Book a demo', 'Talk to support'][idx] ?? 'Starter question'}
                        maxLength={60}
                        className={inputCls}
                      />
                      <button
                        type="button"
                        onClick={() => setStarterPrompts((cur) => cur.filter((_, i) => i !== idx))}
                        className="shrink-0 px-3 py-2 rounded-full text-xs text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="pt-2 border-t border-white/[0.06]">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-1.5">
                  <label className="text-xs text-zinc-400">Link cards</label>
                  <InfoTip text="Show clickable cards on the Home screen for Help Center, Pricing, Book a demo, etc." />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setHomeLinks((cur) => [
                      ...cur,
                      { title: '', subtitle: '', url: '', icon: 'book', new_tab: true },
                    ])
                  }
                  className="apple-press shrink-0 whitespace-nowrap text-xs font-medium px-3 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100"
                >
                  + Add link
                </button>
              </div>
              {homeLinks.length === 0 ? (
                <p className="text-[11px] text-zinc-500">
                  No custom link cards yet. Add links like “Help Center”, “Book a demo”, or “Pricing”.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {homeLinks.map((link, idx) => {
                    const iconOptions: { id: HomeLinkIcon; label: string; Icon: typeof BookOpen }[] = [
                      { id: 'book', label: 'Docs', Icon: BookOpen },
                      { id: 'calendar', label: 'Demo', Icon: Calendar },
                      { id: 'tag', label: 'Pricing', Icon: Tag },
                      { id: 'sparkles', label: 'Feature', Icon: Sparkles },
                      { id: 'globe', label: 'Web', Icon: Globe },
                      { id: 'link', label: 'Link', Icon: Link2 },
                    ];
                    return (
                      <div key={idx} className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1">
                            {iconOptions.map(({ id, label, Icon }) => {
                              const active = (link.icon || 'link') === id;
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  title={label}
                                  onClick={() =>
                                    setHomeLinks((cur) => cur.map((x, i) => (i === idx ? { ...x, icon: id } : x)))
                                  }
                                  className={`p-1.5 rounded-lg border text-xs transition-colors ${active
                                    ? 'border-white/25 bg-white/[0.12] text-white'
                                    : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]'
                                    }`}
                                >
                                  <Icon className="w-3.5 h-3.5" />
                                </button>
                              );
                            })}
                          </div>
                          <div className="flex items-center gap-1">
                            {idx > 0 && (
                              <button
                                type="button"
                                title="Move up"
                                onClick={() =>
                                  setHomeLinks((cur) => {
                                    const next = [...cur];
                                    [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                    return next;
                                  })
                                }
                                className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {idx < homeLinks.length - 1 && (
                              <button
                                type="button"
                                title="Move down"
                                onClick={() =>
                                  setHomeLinks((cur) => {
                                    const next = [...cur];
                                    [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                                    return next;
                                  })
                                }
                                className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setHomeLinks((cur) => cur.filter((_, i) => i !== idx))}
                              className="px-2.5 py-1 rounded-full text-xs text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            value={link.title}
                            onChange={(e) =>
                              setHomeLinks((cur) => cur.map((x, i) => (i === idx ? { ...x, title: e.target.value } : x)))
                            }
                            placeholder={['Help Center', 'Book a demo', 'Pricing'][idx] ?? 'Link title'}
                            maxLength={50}
                            className={inputCls}
                          />
                          <input
                            value={link.subtitle ?? ''}
                            onChange={(e) =>
                              setHomeLinks((cur) => cur.map((x, i) => (i === idx ? { ...x, subtitle: e.target.value } : x)))
                            }
                            placeholder="Subtitle (optional)"
                            maxLength={80}
                            className={inputCls}
                          />
                        </div>
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                          <input
                            value={link.url}
                            onChange={(e) =>
                              setHomeLinks((cur) => cur.map((x, i) => (i === idx ? { ...x, url: e.target.value } : x)))
                            }
                            placeholder="https://docs.yoursite.com"
                            maxLength={500}
                            className={`${inputCls} flex-1`}
                          />
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 shrink-0 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={link.new_tab !== false}
                              onChange={(e) =>
                                setHomeLinks((cur) =>
                                  cur.map((x, i) => (i === idx ? { ...x, new_tab: e.target.checked } : x)),
                                )
                              }
                              className="accent-white rounded"
                            />
                            Open in new tab
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>)}
          {topic('help', <>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs text-zinc-200">Help tab</div>
                <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                  Adds Help next to Home and Messages, plus a "Search for help" box on Home. Visitors
                  can search and read your published Help Center articles without leaving the chat.
                  It shows once at least one article is published.
                </p>
                {helpTab && publishedArticles === 0 && (
                  <p className="text-[11px] text-amber-300 mt-1.5 leading-relaxed">
                    This project has no published Help Center articles yet, so visitors won't see the
                    Help tab. Publish an article in Help Center and it appears by itself.
                  </p>
                )}
                {helpTab && publishedArticles != null && publishedArticles > 0 && (
                  <p className="text-[11px] text-emerald-400 mt-1.5">
                    {publishedArticles} published article{publishedArticles === 1 ? '' : 's'} will show.
                  </p>
                )}
              </div>
              <Switch checked={helpTab} onChange={setHelpTab} label="Help tab" />
            </div>
            {helpTab && (
              <div className="flex items-start justify-between gap-4 pt-3 border-t border-white/[0.06]">
                <div className="min-w-0">
                  <div className="text-xs text-zinc-200">Icons in the Help tab</div>
                  <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                    Shows each collection's icon and its one-line description. Both come from your Help
                    Center.
                  </p>
                </div>
                <Switch checked={helpIcons} onChange={setHelpIcons} label="Icons in the Help tab" />
              </div>
            )}
            <div className="pt-3 border-t border-white/[0.06] space-y-3">
              <div>
                <div className="text-xs text-zinc-200">Suggested articles on Home</div>
                <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                  Up to 5 articles shown on the Home screen, so visitors can find answers without typing.
                  You can show different articles on certain pages of your website.
                </p>
              </div>
              {articleChoices.length === 0 ? (
                <p className="text-[11px] text-zinc-500">
                  No published Help Center articles yet. Publish some in Help Center to suggest them here.
                </p>
              ) : (
                <>
                  <ArticlePicks
                    ids={suggestedIds}
                    onChange={setSuggestedIds}
                    choices={articleChoices}
                    label="On every page"
                  />
                  {suggestedRules.map((rule, idx) => (
                    <div key={idx} className="rounded-xl bg-black/20 border border-white/[0.06] p-3 space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-zinc-400 shrink-0">On page</span>
                        <input
                          value={rule.page}
                          onChange={(e) =>
                            setSuggestedRules((cur) => cur.map((r, i) => (i === idx ? { ...r, page: e.target.value } : r)))
                          }
                          placeholder="/pricing or /docs/*"
                          maxLength={120}
                          className={`${inputCls} flex-1`}
                        />
                        <button
                          type="button"
                          onClick={() => setSuggestedRules((cur) => cur.filter((_, i) => i !== idx))}
                          className="text-zinc-500 hover:text-rose-400 p-1.5 rounded-lg hover:bg-white/[0.06]"
                          aria-label="Remove this page"
                          title="Remove this page"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <ArticlePicks
                        ids={rule.article_ids}
                        onChange={(ids) =>
                          setSuggestedRules((cur) => cur.map((r, i) => (i === idx ? { ...r, article_ids: ids } : r)))
                        }
                        choices={articleChoices}
                      />
                    </div>
                  ))}
                  {suggestedRules.length < 10 && (
                    <button
                      type="button"
                      onClick={() => setSuggestedRules((cur) => [...cur, { page: '', article_ids: [] }])}
                      className="text-[11px] text-sky-400 hover:text-sky-300"
                    >
                      + Different articles on a certain page
                    </button>
                  )}
                </>
              )}
            </div>
          </>)}
          {topic('button', <>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Position</label>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Launcher position">
                {POSITIONS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={position === p.id}
                    onClick={() => setPosition(p.id)}
                    className={chipBtn(position === p.id)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Space from the side (px)</label>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={sideOffset}
                  onChange={(e) => setSideOffset(Number(e.target.value))}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Space from the bottom (px)</label>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={bottomOffset}
                  onChange={(e) => setBottomOffset(Number(e.target.value))}
                  className={inputCls}
                />
              </div>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Button shape</label>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Button shape">
                {LAUNCHER_STYLES.map((ls) => (
                  <button
                    key={ls.id}
                    type="button"
                    role="radio"
                    aria-checked={launcherStyle === ls.id}
                    onClick={() => setLauncherStyle(ls.id)}
                    className={chipBtn(launcherStyle === ls.id)}
                  >
                    {ls.label}
                  </button>
                ))}
              </div>
            </div>
            {launcherStyle === 'pill' && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Words on the button</label>
                <input
                  value={launcherLabel}
                  onChange={(e) => setLauncherLabel(e.target.value)}
                  placeholder="Chat with us"
                  maxLength={30}
                  className={inputCls}
                />
              </div>
            )}
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Button icon</label>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Button icon">
                {LAUNCHER_ICONS.map((li) => (
                  <button
                    key={li.id}
                    type="button"
                    role="radio"
                    aria-checked={launcherIcon === li.id}
                    onClick={() => setLauncherIcon(li.id)}
                    className={chipBtn(launcherIcon === li.id)}
                  >
                    {li.label}
                  </button>
                ))}
              </div>
            </div>
            {launcherIcon === 'logo' && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Button logo (under 5 MB)</label>
                <div className="flex flex-wrap items-center gap-2">
                  {launcherLogoUrl.trim().startsWith('http') && (
                    <img
                      src={launcherLogoUrl.trim()}
                      alt=""
                      className="w-9 h-9 rounded-full object-cover border border-white/[0.1] shrink-0"
                    />
                  )}
                  <input
                    value={launcherLogoUrl}
                    onChange={(e) => setLauncherLogoUrl(e.target.value)}
                    placeholder="https://yoursite.com/launcher.png or upload"
                    maxLength={1000}
                    className={`${inputCls} flex-1 min-w-[160px]`}
                  />
                  <input
                    ref={launcherLogoInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadLauncherLogo(file);
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploadingLauncherLogo}
                    onClick={() => launcherLogoInputRef.current?.click()}
                    className="apple-press shrink-0 min-h-[40px] md:min-h-0 px-3.5 py-2 rounded-full text-xs font-medium bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 disabled:opacity-50"
                  >
                    {uploadingLauncherLogo ? 'Uploading…' : 'Upload'}
                  </button>
                  {launcherLogoUrl.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        setLauncherLogoUrl('');
                        void onSave(buildPayload({ launcher_logo_url: '' }), 'chat-editor');
                      }}
                      className="shrink-0 px-3 py-2 rounded-full text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {launcherLogoError && <p className="text-[11px] text-rose-400 mt-1">{launcherLogoError}</p>}
              </div>
            )}
          </>)}
          {topic('messages', <>
            <div>
              <label htmlFor="bot-name" className="block text-xs text-zinc-400 mb-1">
                Bot name <span className="text-zinc-500 font-normal">· optional</span>
              </label>
              <input
                id="bot-name"
                value={botName}
                onChange={(e) => setBotName(e.target.value)}
                placeholder="Maya"
                maxLength={40}
                className={inputCls}
              />
              <p className="text-[11px] text-zinc-500 mt-1 leading-relaxed">
                Shown above the bot's messages, so visitors can tell it from your team.
              </p>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Greeting <span className="text-zinc-500 font-normal">· each new line creates a separate bubble</span>
              </label>
              <textarea
                rows={3}
                value={greeting}
                onChange={(e) => setGreeting(e.target.value)}
                placeholder={'Hi! How can we help you today?\nAsk me anything.'}
                maxLength={500}
                className={`${inputCls} resize-y min-h-[72px]`}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Hint in the typing box</label>
              <input
                value={inputPlaceholder}
                onChange={(e) => setInputPlaceholder(e.target.value)}
                placeholder="Ask a question…"
                maxLength={80}
                className={inputCls}
              />
            </div>
            <div className="space-y-3 pt-1 border-t border-white/[0.06]">
              <div className="flex items-center justify-between gap-4 text-xs text-zinc-300 pt-2">
                <span>File & image attachments</span>
                <Switch checked={showAttachments} onChange={setShowAttachments} label="File and image attachments" />
              </div>
              <div className="flex items-center justify-between gap-4 text-xs text-zinc-300">
                <span>Emoji picker</span>
                <Switch checked={showEmoji} onChange={setShowEmoji} label="Emoji picker" />
              </div>
              <div className="flex items-center justify-between gap-4 text-xs text-zinc-300">
                <span>Voice input (microphone)</span>
                <Switch checked={showVoice} onChange={setShowVoice} label="Voice input" />
              </div>
              <div className="flex items-center justify-between gap-4 text-xs text-zinc-300">
                <span>Notification sound</span>
                <Switch checked={soundEnabled} onChange={setSoundEnabled} label="Notification sound" />
              </div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs text-zinc-300">Springy messages</div>
                  <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                    Messages move apart softly while a visitor scrolls, then settle.
                  </p>
                </div>
                <Switch checked={springyMessages} onChange={setSpringyMessages} label="Springy messages" />
              </div>
            </div>
          </>)}
          {topic('waiting', <>
            <p className="text-xs text-zinc-500">Visitors see one of these at a time, under the chat title and on Home.</p>
            <div>
              <label htmlFor="reply-online" className="block text-xs text-zinc-400 mb-1">When someone is online</label>
              <input
                id="reply-online"
                value={responseTimeText}
                onChange={(e) => setResponseTimeText(e.target.value)}
                placeholder="Automatic, from your real reply times"
                maxLength={80}
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="reply-away" className="block text-xs text-zinc-400 mb-1">
                {backTime && hours?.hours_enabled ? 'When nobody is online during your hours' : 'When nobody is online'}
              </label>
              <input
                id="reply-away"
                value={awayText}
                onChange={(e) => setAwayText(e.target.value)}
                placeholder={responseTimeText.trim() || 'We reply within 24 hours'}
                maxLength={120}
                className={inputCls}
              />
            </div>
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-xs text-zinc-400">When you're closed, say when you're back</div>
                <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                  {hours?.hours_enabled ? (
                    <>
                      Outside your hours ({hoursLabel(hours)}) visitors see{' '}
                      {backTime ? `“We're back tomorrow at ${clock(hours.start)}”, in their own time zone.` : 'the text above.'}
                    </>
                  ) : (
                    <>
                      Works once your working hours are set in General & Setup, under Team availability.{' '}
                      {onOpenGeneral && (
                        <button type="button" onClick={onOpenGeneral} className="text-sky-400 hover:underline">
                          Open General & Setup
                        </button>
                      )}
                    </>
                  )}
                </p>
              </div>
              <Switch checked={backTime} onChange={setBackTime} label="When closed, say when you're back" />
            </div>
            <div className="pt-3 border-t border-white/[0.06]">
              <label htmlFor="rating-question" className="flex items-center gap-1.5 text-xs text-zinc-400 mb-1">
                <span>Rating question</span>
                <InfoTip text="Question shown when asking a visitor to rate a closed chat or resolved ticket." />
              </label>
              <input
                id="rating-question"
                value={csatPrompt}
                onChange={(e) => setCsatPrompt(e.target.value)}
                placeholder="How did we do?"
                maxLength={120}
                className={inputCls}
              />
            </div>
            <div className="pt-3 border-t border-white/[0.06]">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs text-zinc-300">Offer replies by email</div>
                  <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                    While a visitor waits for your team, they can leave their email to get the reply there too.
                  </p>
                </div>
                <Switch checked={emailAsk} onChange={setEmailAsk} label="Offer replies by email" />
              </div>
              <div className="flex items-start justify-between gap-4 mt-3">
                <div>
                  <div className="text-xs text-zinc-300">Visitors can end the chat</div>
                  <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                    Adds “End chat” to the menu in the chat, then asks for a rating. Open tickets stay open.
                  </p>
                </div>
                <Switch checked={endChat} onChange={setEndChat} label="Visitors can end the chat" />
              </div>
            </div>
          </>)}
          {topic('popup', <>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-4 text-xs text-zinc-300">
                <span className="flex items-center gap-1.5">
                  <span>Show a welcome pop-up</span>
                  <InfoTip text="A small message next to the chat button, shown after a visitor spends a few seconds on your website." />
                </span>
                <Switch checked={proactiveEnabled} onChange={setProactiveEnabled} label="Show a welcome pop-up" />
              </div>
              {proactiveEnabled && (
                <div className="grid grid-cols-[1fr_7rem] gap-3">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Greeting message</label>
                    <input
                      value={proactiveMessage}
                      onChange={(e) => setProactiveMessage(e.target.value)}
                      placeholder="Need help? Ask us anything!"
                      maxLength={160}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Delay (sec)</label>
                    <input
                      type="number"
                      min={0}
                      max={120}
                      value={proactiveDelaySeconds}
                      onChange={(e) => setProactiveDelaySeconds(Number(e.target.value))}
                      className={inputCls}
                    />
                  </div>
                  <div className="sm:col-span-3 pt-2 border-t border-white/[0.06]">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-1.5">
                        <label className="text-xs text-zinc-400">Other messages on certain pages</label>
                        <InfoTip text="Show a specific proactive message on matching URLs (e.g. /pricing or /docs). First match wins; otherwise falls back to the default message above." />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setProactiveRules((cur) => [...cur, { match: '', message: '' }])
                        }
                        className="apple-press shrink-0 whitespace-nowrap text-xs font-medium px-3 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100"
                      >
                        + Add URL rule
                      </button>
                    </div>
                    {proactiveRules.length === 0 ? (
                      <p className="text-[11px] text-zinc-500">
                        No page rules yet. Add rules like <code className="text-zinc-300">/pricing</code> → “Questions about plans?”.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {proactiveRules.map((rule, idx) => (
                          <div key={idx} className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-2.5 space-y-2">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <input
                                value={rule.match}
                                onChange={(e) =>
                                  setProactiveRules((cur) => cur.map((x, i) => (i === idx ? { ...x, match: e.target.value } : x)))
                                }
                                placeholder="/pricing"
                                maxLength={120}
                                className={inputCls}
                              />
                              <input
                                value={rule.message}
                                onChange={(e) =>
                                  setProactiveRules((cur) => cur.map((x, i) => (i === idx ? { ...x, message: e.target.value } : x)))
                                }
                                placeholder="Questions about plans?"
                                maxLength={160}
                                className={`${inputCls} sm:col-span-2`}
                              />
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="text-[11px] text-zinc-500">Delay override (sec)</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={120}
                                  value={rule.delay_seconds ?? ''}
                                  onChange={(e) =>
                                    setProactiveRules((cur) =>
                                      cur.map((x, i) =>
                                        i === idx
                                          ? { ...x, delay_seconds: e.target.value === '' ? undefined : Number(e.target.value) }
                                          : x,
                                      ),
                                    )
                                  }
                                  placeholder={String(proactiveDelaySeconds)}
                                  className="w-20 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-xs text-white"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => setProactiveRules((cur) => cur.filter((_, i) => i !== idx))}
                                className="px-2.5 py-1 rounded-full text-xs text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </>)}
          {topic('where', <>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-4 text-xs text-zinc-300">
                <span className="flex items-center gap-1.5">
                  <span>Show on phones</span>
                  <InfoTip text="On phones the chat opens full screen, like an app. Turn off to hide the chat button on small screens." />
                </span>
                <Switch checked={showOnMobile} onChange={setShowOnMobile} label="Show on phones" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center gap-1.5 mb-1">
                    <label className="text-xs text-zinc-400">Hide on these pages</label>
                    <InfoTip text="One page per line. /checkout also hides /checkout/payment. Use * as a wildcard, e.g. /account/*/orders. / means the home page only." />
                  </div>
                  <textarea
                    value={hideOnPaths}
                    onChange={(e) => setHideOnPaths(e.target.value)}
                    placeholder={'/checkout\n/login'}
                    rows={3}
                    className={`${inputCls} resize-y font-mono text-[12px]`}
                  />
                </div>
                <div>
                  <div className="flex items-center gap-1.5 mb-1">
                    <label className="text-xs text-zinc-400">Show only on these pages</label>
                    <InfoTip text="Optional. Leave empty to show on every page. If filled, the chat shows only on these pages (minus any hidden ones)." />
                  </div>
                  <textarea
                    value={showOnlyOnPaths}
                    onChange={(e) => setShowOnlyOnPaths(e.target.value)}
                    placeholder="Every page"
                    rows={3}
                    className={`${inputCls} resize-y font-mono text-[12px]`}
                  />
                </div>
              </div>
            </div>
          </>)}
          <OverlayScrollbar keep="chat-editor" topInset={0} />
        </div>
        {/* One Save for everything, always in reach. */}
        {(!nav.phone || nav.page || unsaved.length > 0) && (
          <footer className="shrink-0 min-h-[60px] px-4 py-2 border-t border-[#262629] flex items-center justify-between gap-3">
            <p className="min-w-0 truncate text-xs text-zinc-500" role="status">
              {unsaved.length > 0 ? (
                <span className="text-amber-300">Not saved: {unsaved.map((r) => r.title).join(', ')}</span>
              ) : saved === 'chat-editor' ? (
                <span className="text-emerald-400">Saved</span>
              ) : (
                'Everything is saved'
              )}
            </p>
            <div className="shrink-0 flex items-center gap-1.5">
              {unsaved.length > 0 && (
                <button
                  type="button"
                  onClick={onUndo}
                  className="apple-press min-h-[44px] md:min-h-0 px-3.5 py-2 rounded-full text-sm text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                >
                  Undo
                </button>
              )}
              <button
                disabled={unsaved.length === 0}
                onClick={() => void onSave(buildPayload(), 'chat-editor')}
                className={`${primaryBtn} !w-auto`}
              >
                Save
              </button>
            </div>
          </footer>
        )}
      </div>
    </div>
  );
}

/** Website chat domain allowlist, visitor identification, and install code (General page). */
function WebsiteChatSetup({
  project,
  onSave,
  onProjectUpdated,
  saved,
  onUnsaved,
}: {
  project: ProjectDetail;
  onSave: (data: Record<string, unknown>, label: string) => Promise<void>;
  onProjectUpdated: (p: ProjectDetail) => void;
  saved: boolean;
  onUnsaved: (unsaved: boolean) => void;
}) {
  const [origins, setOrigins] = useState(project.widget_origins.join('\n'));
  const [mode, setMode] = useState<IdentifyMode>(() => initialMode(project));
  // With logins, visitors who aren't logged in can still be asked for their details.
  const [askLoggedOut, setAskLoggedOut] = useState(
    initialMode(project) === 'login' && Boolean(project.widget_settings.ask_contact),
  );
  const [alwaysAskTicketContact, setAlwaysAskTicketContact] = useState(
    Boolean(project.widget_settings.always_ask_ticket_contact),
  );
  const savedPoweredBy = project.widget_settings.email_powered_by !== false;
  const [emailPoweredBy, setEmailPoweredBy] = useState(savedPoweredBy);
  const [stack, setStack] = useState<Stack>('nextjs');
  const [installWith, setInstallWith] = useState<'ai' | 'manual'>('ai');
  const [envStack, setEnvStack] = useState<EnvStack>('nextjs');
  const [showSecret, setShowSecret] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [rotateConfirm, setRotateConfirm] = useState<'key' | 'secret' | null>(null);
  const [rotating, setRotating] = useState(false);
  const [rotateNotice, setRotateNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [justRotated, setJustRotated] = useState<'key' | 'secret' | null>(null);
  const highlightedKeyRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (justRotated === 'key' && highlightedKeyRef.current) {
      highlightedKeyRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [justRotated, project.widget_key]);

  // Re-sync only when the saved setup itself changes (after saving it, or switching project).
  // Saving another section reloads the project too, and must not wipe unsaved edits here.
  const savedOrigins = project.widget_origins.join('\n');
  const savedMode = initialMode(project);
  const savedAskContact = Boolean(project.widget_settings.ask_contact);
  const savedAlwaysAsk = Boolean(project.widget_settings.always_ask_ticket_contact);
  useEffect(() => {
    setOrigins(savedOrigins);
  }, [project.id, savedOrigins]);
  useEffect(() => {
    setMode(savedMode);
    setAskLoggedOut(savedMode === 'login' && savedAskContact);
    setAlwaysAskTicketContact(savedAlwaysAsk);
    setEmailPoweredBy(savedPoweredBy);
  }, [project.id, savedMode, savedAskContact, savedAlwaysAsk, savedPoweredBy]);

  const origin = window.location.origin;
  const code = installCode(mode === 'login' ? stack : 'html', origin, project.widget_key);
  const aiPrompt = buildAiPrompt({
    mode,
    askLoggedOut,
    origin,
    widgetKey: project.widget_key,
    allowedSites: origins.split('\n').map((x) => x.trim()).filter(Boolean),
  });

  const envPrefix = envStack === 'nextjs' ? 'NEXT_PUBLIC_' : envStack === 'vite' ? 'VITE_' : '';
  const envRows: { name: string; value: string; secret?: boolean }[] = [
    { name: `${envPrefix}INSTAFLOW_URL`, value: origin },
    { name: `${envPrefix}INSTAFLOW_WIDGET_KEY`, value: project.widget_key },
    ...(mode === 'login'
      ? [{ name: 'INSTAFLOW_WIDGET_SECRET', value: project.widget_secret, secret: true }]
      : []),
  ];

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      window.prompt('Copy this:', text);
    }
  };

  const confirmRotate = async () => {
    if (!rotateConfirm) return;
    const target = rotateConfirm;
    setRotating(true);
    setRotateNotice(null);
    try {
      const endpoint = target === 'key' ? 'widget-key' : 'widget-secret';
      const res = await api(`/api/projects/${project.id}/${endpoint}`, { method: 'POST' });
      if (!res.ok) {
        const detail = await res.json().catch(() => ({}));
        setRotateNotice({ kind: 'err', text: detail.detail || 'Could not update credentials. Please try again.' });
        setRotateConfirm(null);
        return;
      }
      onProjectUpdated(await res.json());
      setRotateConfirm(null);
      setJustRotated(target);
      setRotateNotice({
        kind: 'ok',
        text:
          target === 'key'
            ? 'New widget key created — replace the key in your website code.'
            : 'New widget secret created — update the secret on your website.',
      });
      setTimeout(() => {
        setRotateNotice(null);
        setJustRotated(null);
      }, 5000);
    } finally {
      setRotating(false);
    }
  };

  const setupDirty =
    origins !== project.widget_origins.join('\n') ||
    mode !== savedMode ||
    (mode === 'login' && askLoggedOut !== Boolean(project.widget_settings.ask_contact)) ||
    alwaysAskTicketContact !== Boolean(project.widget_settings.always_ask_ticket_contact) ||
    emailPoweredBy !== savedPoweredBy;
  useEffect(() => onUnsaved(setupDirty), [onUnsaved, setupDirty]);

  const saveSetup = () =>
    onSave(
      {
        widget_origins: origins.split('\n').map((s) => s.trim()).filter(Boolean),
        widget_settings: {
          ...project.widget_settings,
          identify_mode: mode,
          ask_contact: mode === 'form' || (mode === 'login' && askLoggedOut),
          always_ask_ticket_contact: alwaysAskTicketContact,
          email_powered_by: emailPoweredBy,
        },
      },
      'widget-setup',
    );

  const stacks: { id: Stack; label: string }[] = [
    { id: 'nextjs', label: 'Next.js' },
    { id: 'php', label: 'PHP / WordPress' },
    { id: 'python', label: 'Python' },
    { id: 'spa', label: 'React / Vue app' },
  ];

  return (
    <>
      <SectionTitle
        icon={<Globe className="w-4 h-4 text-sky-300" />}
        tint="bg-sky-500/15"
        title="Website chatbot"
        info="Set it up in three steps, then save"
      />
      <div className={`${card} !space-y-0`}>
        <Step n={1} title="Where can the chat appear?" info="One website per line. The chat won't load anywhere else.">
          <textarea
            rows={2}
            value={origins}
            onChange={(e) => setOrigins(e.target.value)}
            placeholder={'example.com\nshop.example.com'}
            aria-label="Websites allowed to show the chat"
            className={inputCls}
          />
        </Step>

        <Step n={2} title="Who is chatting?" info="Choose how names and emails reach your Inbox.">
          <div className="grid gap-2" role="radiogroup" aria-label="How visitors are identified">
            {MODES.map((m) => (
              <label
                key={m.id}
                className={`flex gap-3 items-start rounded-xl border p-3 cursor-pointer transition-colors ${mode === m.id ? 'border-white/[0.25] bg-white/[0.06]' : 'border-white/[0.07] hover:bg-white/[0.03]'
                  }`}
              >
                <input type="radio" name="identify-mode" checked={mode === m.id} onChange={() => setMode(m.id)} className="mt-0.5 accent-white" />
                <span className="min-w-0">
                  <span className="block text-sm text-white font-medium">
                    {m.title}
                    {m.id === 'login' && <span className="ml-1.5 text-[10px] font-medium text-emerald-400">Recommended if you have logins</span>}
                  </span>
                  <span className="block text-xs text-zinc-400">{m.detail}</span>
                </span>
              </label>
            ))}
          </div>
          {mode === 'login' && (
            <div className="flex items-center justify-between gap-4 text-xs text-zinc-300">
              <span className="flex items-center gap-1.5">
                <span>Also ask visitors who aren't logged in for their name and email</span>
                <InfoTip text="Visitors who aren't signed in on your site will fill a short name & email form before chatting." />
              </span>
              <Switch checked={askLoggedOut} onChange={setAskLoggedOut} label="Also ask logged-out visitors for their details" />
            </div>
          )}
          <div className="flex items-center justify-between gap-4 text-xs text-zinc-300 pt-1">
            <span className="flex items-center gap-1.5">
              <span>Always ask for email and phone before raising a ticket</span>
              <InfoTip text="When off, visitors aren't asked again if their email or phone is already saved." />
            </span>
            <Switch
              checked={alwaysAskTicketContact}
              onChange={setAlwaysAskTicketContact}
              label="Always ask for email and phone before raising a ticket"
            />
          </div>
          <div className="flex items-center justify-between gap-4 text-xs text-zinc-300 pt-1">
            <span className="flex items-center gap-1.5">
              <span>Show “Powered by HelpAssist” in reply emails</span>
              <InfoTip text="A small grey line at the bottom of every email reply: the ones visitors get when they miss a reply, and the ones sent from your connected mailbox." />
            </span>
            <Switch
              checked={emailPoweredBy}
              onChange={setEmailPoweredBy}
              label="Show Powered by HelpAssist in reply emails"
            />
          </div>
        </Step>

        <Step n={3} title="Add it to your website">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="How to install">
            <button role="tab" aria-selected={installWith === 'ai'} onClick={() => setInstallWith('ai')} className={chipBtn(installWith === 'ai')}>
              ✨ Ask your AI <span className="opacity-70">(easiest)</span>
            </button>
            <button role="tab" aria-selected={installWith === 'manual'} onClick={() => setInstallWith('manual')} className={chipBtn(installWith === 'manual')}>
              Do it myself
            </button>
            {installWith === 'ai' && (
              <InfoTip text="Your AI coding tool (Claude Code, Cursor, Copilot, Antigravity…) can add the chat for you. It finds the right files in your project by itself." />
            )}
          </div>

          {installWith === 'ai' ? (
            <div className="space-y-3">
              {mode === 'login' && (
                <div>
                  <div className="text-xs font-medium text-white mb-1">a) Put this line in your website's .env file</div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 min-w-0 bg-black/20 border border-white/[0.06] rounded-xl px-3 py-2 text-[11px] text-zinc-300 break-all">
                      INSTAFLOW_WIDGET_SECRET=
                      {showSecret ? (
                        <RotatingText
                          texts={[project.widget_secret]}
                          effect="slide"
                          direction="up"
                          staggerFrom="first"
                          staggerDuration={0.015}
                          auto={false}
                          splitLevelClassName="overflow-hidden"
                          elementLevelClassName={justRotated === 'secret' ? 'text-emerald-300' : undefined}
                        />
                      ) : (
                        '•'.repeat(24)
                      )}
                    </code>
                    <button
                      type="button"
                      aria-label={showSecret ? 'Hide secret' : 'Show secret'}
                      title={showSecret ? 'Hide' : 'Show'}
                      onClick={() => setShowSecret((v) => !v)}
                      className={smallBtn}
                    >
                      {showSecret ? <EyeOff className="w-3.5 h-3.5 sm:hidden" /> : <Eye className="w-3.5 h-3.5 sm:hidden" />}
                      <span className="hidden sm:inline">{showSecret ? 'Hide' : 'Show'}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={copied === 'envline' ? 'Copied' : 'Copy secret line'}
                      title={copied === 'envline' ? 'Copied' : 'Copy'}
                      onClick={() => copy(`INSTAFLOW_WIDGET_SECRET=${project.widget_secret}`, 'envline')}
                      className={smallBtn}
                    >
                      {copied === 'envline' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400 sm:hidden" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 sm:hidden" />
                      )}
                      <span className="hidden sm:inline">{copied === 'envline' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <p className="text-[11px] text-zinc-500 mt-1">
                    You paste this yourself. The prompt below doesn't contain the secret, so it never ends up in an AI chat.
                  </p>
                </div>
              )}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="text-xs font-medium text-white">
                    {mode === 'login' ? 'b) ' : ''}Copy this prompt and paste it into your AI tool, inside your website's project
                  </div>
                  <button onClick={() => copy(aiPrompt, 'prompt')} className="apple-press shrink-0 text-xs px-3.5 py-1.5 rounded-full bg-white text-[#0a0a0a] font-medium hover:bg-zinc-200">
                    {copied === 'prompt' ? 'Copied!' : 'Copy prompt'}
                  </button>
                </div>
                <pre className="bg-black/20 border border-white/[0.06] rounded-xl p-3 text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap break-words max-h-72 overflow-y-auto no-scrollbar relative">
                  {aiPrompt.split('\n').map((line, i, arr) => {
                    const isKeyLine = line.startsWith('- Widget key: ');
                    return (
                      <span key={i} ref={isKeyLine ? highlightedKeyRef : undefined}>
                        {isKeyLine ? (
                          <>
                            {'- Widget key: '}
                            <RotatingText
                              texts={[project.widget_key]}
                              effect="slide"
                              direction="up"
                              staggerFrom="first"
                              staggerDuration={0.015}
                              auto={false}
                              splitLevelClassName="overflow-hidden"
                              elementLevelClassName={justRotated === 'key' ? 'text-emerald-300' : undefined}
                            />
                          </>
                        ) : (
                          line
                        )}
                        {i < arr.length - 1 ? '\n' : ''}
                      </span>
                    );
                  })}
                <OverlayScrollbar as="span" />
                </pre>
              </div>
              <div>
                <div className="text-xs font-medium text-white mb-1">
                  {mode === 'login' ? 'c) ' : ''}Add these to your hosting provider and redeploy
                </div>
                <p className="text-[11px] text-zinc-400 mb-2">
                  Your .env file stays on your computer, so the live site needs the same values in Vercel, Netlify,
                  Coolify or wherever it's hosted (usually Settings → Environment Variables). Then redeploy: these values
                  only take effect in a new build.
                </p>
                <div className="flex flex-wrap items-center gap-1.5 mb-2" role="radiogroup" aria-label="Website type">
                  {ENV_STACKS.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      role="radio"
                      aria-checked={envStack === s.id}
                      onClick={() => setEnvStack(s.id)}
                      className={chipBtn(envStack === s.id)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-black/20 divide-y divide-white/[0.06]">
                  {envRows.map((row) => (
                    <div key={row.name} className="flex items-center gap-2 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-mono text-zinc-100 break-all">{row.name}</div>
                        <div className="text-[11px] font-mono text-zinc-500 break-all">
                          {row.secret && !showSecret ? '•'.repeat(24) : row.value}
                          {row.secret && <span className="font-sans text-amber-300/80"> · secret, mark it as Sensitive</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`Copy ${row.name} value`}
                        onClick={() => copy(row.value, `env-${row.name}`)}
                        className={smallBtn}
                      >
                        {copied === `env-${row.name}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2 mt-1.5">
                  <p className="text-[11px] text-zinc-500">
                    Copy all gives every line at once: paste it into Vercel's Key field, or Coolify's Developer view.
                  </p>
                  <button
                    type="button"
                    onClick={() => copy(envRows.map((r) => `${r.name}=${r.value}`).join('\n'), 'env-all')}
                    className={`${smallBtn} shrink-0`}
                  >
                    {copied === 'env-all' ? 'Copied' : 'Copy all'}
                  </button>
                </div>
              </div>
              <div>
                <div className="text-xs font-medium text-white mb-1">{mode === 'login' ? 'd) ' : ''}Test it</div>
                <p className="text-[11px] text-zinc-400">
                  Open your website and send a chat message
                  {mode === 'login' ? " — it should appear in your Inbox with the person's name and a Verified badge when they're logged in" : ' — it should appear in your Inbox'}.
                  The prompt follows your choices above, so set steps 1 to 3 first.
                </p>
              </div>
            </div>
          ) : (
            <>
              {mode === 'login' ? (
                <>
                  <ol className="text-xs text-zinc-300 space-y-1 list-decimal pl-4">
                    <li>
                      Copy this secret into your website's server settings as{' '}
                      <code className="text-zinc-100">INSTAFLOW_WIDGET_SECRET</code>. Never put it in browser code.
                    </li>
                    <li>Pick your website type and paste the code, using your own “current user”.</li>
                  </ol>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 min-w-0 bg-black/20 border border-white/[0.06] rounded-xl px-3 py-2 text-[11px] text-zinc-300 break-all">
                      {showSecret ? (
                        <RotatingText
                          texts={[project.widget_secret]}
                          effect="slide"
                          direction="up"
                          staggerFrom="first"
                          staggerDuration={0.015}
                          auto={false}
                          splitLevelClassName="overflow-hidden"
                          elementLevelClassName={justRotated === 'secret' ? 'text-emerald-300' : undefined}
                        />
                      ) : (
                        '•'.repeat(32)
                      )}
                    </code>
                    <button
                      type="button"
                      aria-label={showSecret ? 'Hide secret' : 'Show secret'}
                      title={showSecret ? 'Hide' : 'Show'}
                      onClick={() => setShowSecret((v) => !v)}
                      className={smallBtn}
                    >
                      {showSecret ? <EyeOff className="w-3.5 h-3.5 sm:hidden" /> : <Eye className="w-3.5 h-3.5 sm:hidden" />}
                      <span className="hidden sm:inline">{showSecret ? 'Hide' : 'Show'}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={copied === 'secret' ? 'Copied' : 'Copy secret'}
                      title={copied === 'secret' ? 'Copied' : 'Copy'}
                      onClick={() => copy(project.widget_secret, 'secret')}
                      className={smallBtn}
                    >
                      {copied === 'secret' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400 sm:hidden" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 sm:hidden" />
                      )}
                      <span className="hidden sm:inline">{copied === 'secret' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Website type">
                    {stacks.map((t) => (
                      <button key={t.id} role="tab" aria-selected={stack === t.id} onClick={() => setStack(t.id)} className={chipBtn(stack === t.id)}>
                        {t.label}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-xs text-zinc-300">
                  Paste this just before <code className="text-zinc-100">&lt;/body&gt;</code> on every page that should show the chat.
                </p>
              )}
              <div className="relative min-w-0 max-w-full">
                <pre className="bg-black/20 border border-white/[0.06] rounded-xl p-3 pr-16 text-[11px] leading-relaxed text-zinc-300 overflow-x-auto whitespace-pre max-w-full">
                  {code.split('\n').map((line, i, arr) => {
                    const keyIdx = line.indexOf(project.widget_key);
                    const isKeyLine = keyIdx !== -1;
                    return (
                      <span key={i} ref={isKeyLine ? highlightedKeyRef : undefined}>
                        {isKeyLine ? (
                          <>
                            {line.slice(0, keyIdx)}
                            <RotatingText
                              texts={[project.widget_key]}
                              effect="slide"
                              direction="up"
                              staggerFrom="first"
                              staggerDuration={0.015}
                              auto={false}
                              splitLevelClassName="overflow-hidden"
                              elementLevelClassName={justRotated === 'key' ? 'text-emerald-300' : undefined}
                            />
                            {line.slice(keyIdx + project.widget_key.length)}
                          </>
                        ) : (
                          line
                        )}
                        {i < arr.length - 1 ? '\n' : ''}
                      </span>
                    );
                  })}
                </pre>
                <button onClick={() => copy(code, 'code')} className="absolute top-2 right-2 text-[11px] font-medium px-2.5 py-1 rounded-full bg-white/[0.1] hover:bg-white/[0.16] text-zinc-100">
                  {copied === 'code' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <a href={`/widget/test?key=${encodeURIComponent(project.widget_key)}`} target="_blank" rel="noreferrer" className="apple-press inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100">
              Open preview in a new tab
            </a>
            <button type="button" onClick={() => setRotateConfirm('key')} className="apple-press text-xs font-medium px-3.5 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100">
              Create new widget key
            </button>
            {mode === 'login' && (
              <button type="button" onClick={() => setRotateConfirm('secret')} className="apple-press text-xs font-medium px-3.5 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100">
                Create new secret
              </button>
            )}
          </div>
          {rotateConfirm && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.08] px-3 py-2 text-xs">
              <span className="text-amber-200">
                {rotateConfirm === 'key'
                  ? 'Replace widget key? Existing embeds stop working until updated.'
                  : 'Replace widget secret? Logged-in users show as unverified until updated.'}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={rotating}
                  onClick={confirmRotate}
                  className="rounded-full bg-white text-zinc-950 px-3 py-1 text-[11px] font-semibold hover:bg-zinc-200 disabled:opacity-50"
                >
                  {rotating ? 'Updating...' : 'Confirm'}
                </button>
                <button
                  type="button"
                  disabled={rotating}
                  onClick={() => setRotateConfirm(null)}
                  className="rounded-full px-2.5 py-1 text-[11px] text-zinc-300 hover:text-white"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {rotateNotice && (
            <div
              className={`mt-2 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${rotateNotice.kind === 'ok'
                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/25 bg-rose-500/10 text-rose-300'
                }`}
            >
              {rotateNotice.kind === 'ok' && <Check className="w-3.5 h-3.5 shrink-0" />}
              <span>{rotateNotice.text}</span>
            </div>
          )}
        </Step>

        <div className="flex flex-wrap items-center gap-3 pt-5 border-t border-white/[0.06]">
          <button disabled={!setupDirty} onClick={saveSetup} className={primaryBtn}>
            Save
          </button>
          {saved && <span className="text-xs text-emerald-400">Saved</span>}
        </div>
      </div>
    </>
  );
}

/** Chosen help articles as removable chips, plus a menu to add more (up to 5). */
function ArticlePicks({
  ids,
  onChange,
  choices,
  label,
}: {
  ids: number[];
  onChange: (ids: number[]) => void;
  choices: { id: number; title: string }[];
  label?: string;
}) {
  const known = ids.filter((id) => choices.some((c) => c.id === id));
  const left = choices.filter((c) => !ids.includes(c.id));
  return (
    <div className="space-y-1.5">
      {label && <div className="text-[11px] text-zinc-400">{label}</div>}
      <div className="flex flex-wrap gap-1.5">
        {known.map((id) => (
          <span
            key={id}
            className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-white/[0.06] border border-white/[0.08] text-[11px] text-zinc-200 max-w-full"
          >
            <span className="truncate">{choices.find((c) => c.id === id)?.title}</span>
            <button
              type="button"
              onClick={() => onChange(ids.filter((x) => x !== id))}
              className="w-4 h-4 rounded-full text-zinc-500 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0"
              aria-label="Remove article"
            >
              ×
            </button>
          </span>
        ))}
        {known.length < 5 && left.length > 0 && (
          <select
            value=""
            onChange={(e) => {
              const id = Number(e.target.value);
              if (id) onChange([...known, id]);
            }}
            aria-label="Add an article"
            className="h-7 rounded-full bg-black/20 border border-white/[0.08] text-[11px] text-zinc-300 px-2.5 cursor-pointer focus:outline-none"
          >
            <option value="">+ Add an article…</option>
            {left.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
