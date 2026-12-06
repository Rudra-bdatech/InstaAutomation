import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Instagram,
  MessageSquare,
  Palette,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { InfoTip, SectionTitle, Switch } from './SettingsUi';
import { WorkingHoursCard } from './WorkingHoursCard';
import { api, jsonBody, type ProjectDetail, type WidgetTheme } from '../api';

const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2] transition-colors';
const primaryBtn =
  'apple-press w-full sm:w-auto min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full transition-colors disabled:bg-white/[0.08] disabled:text-zinc-500 disabled:hover:bg-white/[0.08] disabled:cursor-not-allowed';
const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-4 sm:p-5 space-y-4';

function readNotice(): { kind: 'ok' | 'error'; text: string } | null {
  const params = new URLSearchParams(window.location.search);
  if (params.get('connected')) return { kind: 'ok', text: 'Instagram connected.' };
  const err = params.get('meta_error');
  return err ? { kind: 'error', text: err } : null;
}

export type SettingsSection = 'general' | 'chat-editor';

export function ProjectSettings({
  projectId,
  section,
  onSectionChange,
  onProjectChanged,
}: {
  projectId: number;
  section: SettingsSection;
  onSectionChange: (s: SettingsSection) => void;
  onProjectChanged: () => void;
}) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [igToken, setIgToken] = useState('');
  const [igUserId, setIgUserId] = useState('');
  const [igHandle, setIgHandle] = useState('');
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiSystemPrompt, setAiSystemPrompt] = useState('');
  const [handoffMessage, setHandoffMessage] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState(readNotice);
  const [preview, setPreview] = useState<PreviewValues | null>(null);

  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  useEffect(() => {
    setProject(null);
    api(`/api/projects/${projectId}`)
      .then((r) => r.json())
      .then((d: ProjectDetail) => {
        setProject(d);
        setIgUserId(d.ig_user_id);
        setIgHandle(d.ig_handle);
        setIgToken('');
        setAiEnabled(d.ai_enabled);
        setAiSystemPrompt(d.ai_system_prompt);
        setHandoffMessage(d.handoff_message);
      });
  }, [projectId]);

  const save = async (data: Record<string, unknown>, label: string) => {
    setError(null);
    const res = await api(`/api/projects/${projectId}`, { method: 'PATCH', ...jsonBody(data) });
    if (!res.ok) {
      setError((await res.json().catch(() => null))?.detail ?? 'Could not save');
      return;
    }
    setProject(await res.json());
    if (label === 'credentials') setIgToken('');
    onProjectChanged();
    setSaved(label);
    setTimeout(() => setSaved(null), 2000);
  };

  const disconnect = async () => {
    if (!window.confirm('Disconnect Instagram from this project? Automations stop until you reconnect.')) return;
    const res = await api(`/api/projects/${projectId}/disconnect-instagram`, { method: 'POST' });
    if (res.ok) {
      const d: ProjectDetail = await res.json();
      setProject(d);
      setIgUserId('');
      setIgHandle('');
      onProjectChanged();
    }
  };

  if (!project) return <div className="text-sm text-zinc-500">Loading…</div>;

  const isGeneral = section === 'general';
  const isChatEditor = section === 'chat-editor';
  const igDirty =
    igHandle !== project.ig_handle || igUserId !== project.ig_user_id || igToken !== '';
  const aiDirty =
    aiEnabled !== project.ai_enabled ||
    aiSystemPrompt !== project.ai_system_prompt ||
    handoffMessage !== project.handoff_message;

  return (
    <div className="min-w-0 space-y-4">
      {/* Mobile / small-screen 2-page switcher */}
      <div className="flex md:hidden items-center gap-2 border-b border-white/[0.06] pb-3">
        <button
          type="button"
          onClick={() => onSectionChange('general')}
          className={`apple-press inline-flex items-center gap-2 text-xs font-medium px-3.5 py-2 rounded-full transition-colors ${
            isGeneral
              ? 'bg-white text-[#0a0a0a]'
              : 'bg-white/[0.05] text-zinc-300 hover:bg-white/[0.1]'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>General & Setup</span>
        </button>
        <button
          type="button"
          onClick={() => onSectionChange('chat-editor')}
          className={`apple-press inline-flex items-center gap-2 text-xs font-medium px-3.5 py-2 rounded-full transition-colors ${
            isChatEditor
              ? 'bg-white text-[#0a0a0a]'
              : 'bg-white/[0.05] text-zinc-300 hover:bg-white/[0.1]'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          <span>Chat Editor</span>
        </button>
      </div>

      {/* Main Settings Content */}
      <div className="min-w-0">
        {notice && (
          <div
            className={`max-w-lg mb-4 text-xs px-3 py-2 rounded-xl border flex justify-between gap-3 ${
              notice.kind === 'ok'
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

        {isGeneral ? (
          <div className="w-full min-w-0 space-y-4">
            <header>
              <h2 className="text-2xl font-semibold tracking-[-0.025em] text-white">General & Setup</h2>
              <p className="text-xs text-zinc-500 mt-1">
                Instagram connection, AI replies, team availability, and website chat setup.
              </p>
            </header>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              <div className="min-w-0 space-y-4">

            <SectionTitle
              icon={<Instagram className="w-4 h-4 text-pink-300" />}
              tint="bg-pink-500/15"
              title="Instagram"
              info="The account this project replies from"
            />
            <div className={card}>
              <div className="flex flex-wrap justify-between items-center gap-3">
                <span className="inline-flex items-center gap-2 text-sm text-white">
                  <span className={`w-2 h-2 rounded-full ${project.ig_connected ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
                  {project.ig_connected
                    ? `Connected${project.ig_handle ? ` · @${project.ig_handle}` : ''}`
                    : 'Not connected'}
                </span>
                <div className="flex gap-2">
                  {project.ig_connected && (
                    <button
                      onClick={disconnect}
                      className="apple-press inline-flex items-center min-h-[36px] text-xs font-medium px-3.5 py-1.5 rounded-full text-rose-300 hover:bg-rose-500/10"
                    >
                      Disconnect
                    </button>
                  )}
                  <a
                    href={`/auth/meta/start?project_id=${projectId}`}
                    className="apple-press inline-flex items-center min-h-[36px] text-xs font-medium px-3.5 py-1.5 rounded-full bg-white hover:bg-zinc-200 text-[#0a0a0a]"
                  >
                    {project.ig_connected ? 'Reconnect with Meta' : 'Log in with Meta'}
                  </a>
                </div>
              </div>
              <details className="text-xs text-zinc-400">
                <summary className="cursor-pointer select-none hover:text-zinc-200">Enter the account details by hand instead</summary>
                <div className="space-y-3 pt-3">
                  <input value={igHandle} onChange={(e) => setIgHandle(e.target.value)} placeholder="Instagram @username" className={inputCls} />
                  <input value={igUserId} onChange={(e) => setIgUserId(e.target.value)} placeholder="Instagram Business Account ID" className={inputCls} />
                  <input type="password" value={igToken} onChange={(e) => setIgToken(e.target.value)} placeholder="Long-Lived Access Token" className={inputCls} />
                  <button
                    disabled={!igDirty}
                    onClick={() =>
                      save(
                        { ig_handle: igHandle, ig_user_id: igUserId, ...(igToken ? { ig_token: igToken } : {}) },
                        'credentials',
                      )
                    }
                    className={primaryBtn}
                  >
                    Save details
                  </button>
                  {saved === 'credentials' && <span className="ml-3 text-emerald-400">Saved</span>}
                </div>
              </details>
            </div>

            <SectionTitle
              icon={<Sparkles className="w-4 h-4 text-violet-300" />}
              tint="bg-violet-500/15"
              title="AI replies"
              info="Your chatbot, on the free Gemini tier"
            />
            <div className={card}>
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-1.5 text-sm font-medium text-white min-w-0">
                  <span>Reply with AI</span>
                  <InfoTip text="Answers messages when no automation matches. Pauses for 24 hours after a teammate replies." />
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

            <WorkingHoursCard project={project} onSave={save} saved={saved === 'hours'} />
              </div>

              <div className="min-w-0 space-y-4">
                <WebsiteChatSetup
                  project={project}
                  onSave={save}
                  onProjectUpdated={setProject}
                  saved={saved === 'widget-setup'}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="min-w-0 lg:grid lg:grid-cols-[minmax(0,32rem)_minmax(0,1fr)] lg:gap-6 lg:items-start">
            <div className="max-w-lg w-full min-w-0 space-y-4">
              <header>
                <h2 className="text-2xl font-semibold tracking-[-0.025em] text-white">Chat Editor</h2>
                <p className="text-xs text-zinc-500 mt-1">
                  Customize how your website chat widget looks and preview changes live.
                </p>
              </header>
              <ChatEditorSettings
                project={project}
                onSave={save}
                saved={saved === 'chat-editor'}
                onPreviewChange={setPreview}
              />
            </div>
            <LivePreview widgetKey={project.widget_key} values={preview} />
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
}

const THEMES: { id: WidgetTheme; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'auto', label: 'Match visitor’s device' },
];

function LivePreview({ widgetKey, values }: { widgetKey: string; values: PreviewValues | null }) {
  const [src, setSrc] = useState('');
  const [hostTheme, setHostTheme] = useState<'dark' | 'light'>(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    const ob = new MutationObserver(() => {
      setHostTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
    });
    ob.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => ob.disconnect();
  }, []);

  useEffect(() => {
    // Reload shortly after typing stops, not on every keystroke.
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const params = new URLSearchParams({ key: widgetKey, embedded: 'true', host_theme: hostTheme });
      if (values?.title) params.set('title', values.title);
      if (values?.color) params.set('color', values.color);
      if (values?.greeting) params.set('greeting', values.greeting);
      if (values?.theme) params.set('theme', values.theme);
      if (values?.avatarUrl) params.set('avatar', values.avatarUrl);
      setSrc(`/widget/test?${params.toString()}`);
    }, 500);
    return () => clearTimeout(timer.current);
  }, [widgetKey, hostTheme, values?.title, values?.color, values?.greeting, values?.theme, values?.avatarUrl]);

  return (
    <aside className="hidden lg:block sticky top-4">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-white">Live preview</h2>
        <span className="text-[11px] text-zinc-500">Updates as you edit · try a question</span>
      </div>
      <div className="rounded-[22px] overflow-hidden bg-white/[0.04] border border-white/[0.03] h-[min(640px,calc(100dvh-6rem))]">
        {src && <iframe key={src} src={src} title="Chat widget live preview" className="w-full h-full border-0" />}
      </div>
    </aside>
  );
}

type IdentifyMode = 'anonymous' | 'form' | 'login';
type Stack = 'nextjs' | 'php' | 'python' | 'spa' | 'html';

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
#   data-user-hash="{{ user_hash }}" async></script>`;
    case 'spa':
      return `<!-- 1. In index.html, before </body>: -->
<script src="${origin}/widget.js" data-key="${key}" async></script>

// 2. After login (your API computes the hash on the server, never in the browser):
window.InstaFlowChat.identify({ name: user.name, email: user.email, hash: userHashFromYourApi });

// 3. After logout, so the next person on this browser starts a fresh chat:
window.InstaFlowChat.reset();`;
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
  `apple-press text-xs px-3.5 py-1.5 rounded-full border transition-colors ${
    active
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
    'Add the InstaFlow chat widget to this website.',
    '',
    '## 1. Settings go in environment variables, not in code',
    'The InstaFlow address and widget key differ between local development and production, so never hard-code them.',
    'Add these two public settings (they are not secret) using the convention this project already uses:',
    `- InstaFlow address: ${origin}`,
    `- Widget key: ${widgetKey}`,
    'Names to use:',
    '- Next.js: NEXT_PUBLIC_INSTAFLOW_URL and NEXT_PUBLIC_INSTAFLOW_WIDGET_KEY',
    '- Vite (React, Vue, Svelte): VITE_INSTAFLOW_URL and VITE_INSTAFLOW_WIDGET_KEY',
    '- Server-rendered sites (PHP, Laravel, Django, Flask, Rails, WordPress): INSTAFLOW_URL and INSTAFLOW_WIDGET_KEY',
    'Put the values above in the local env file (.env.local or .env), add the names with empty values to .env.example if it exists,',
    'and if this project already loads the widget from a hard-coded address, replace that with these variables.',
    'Tell me at the end that the same variables must be set in the production hosting settings, with the production InstaFlow address and key.',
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
      'When a user is logged in, the widget must receive their name, email and a signature, so InstaFlow shows their real name with a "Verified" badge.',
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
      '   - Add a server endpoint, e.g. GET /api/instaflow/identity, that returns { name, email, hash } for the logged-in user,',
      '     returns 401 when nobody is logged in, and sends Cache-Control: no-store.',
      '   - Add a small client component (or app start-up code) that calls this endpoint once the page loads and, if it succeeds, calls',
      '     window.InstaFlowChat.identify({ name, email, hash }). The widget script loads asynchronously, so wait until',
      '     window.InstaFlowChat exists (check every few hundred milliseconds, give up after about 10 seconds).',
      '     In Next.js, render this client component from the root layout; the layout itself stays static.',
      '   - Call window.InstaFlowChat.identify again after a successful login, and window.InstaFlowChat.reset() after logout.',
      '',
      '   Server-rendered templates (PHP, Laravel, Django, Flask, Rails, WordPress), where pages are built per request anyway:',
      '   - Add these attributes to the script tag when a user is logged in, and leave all three out when nobody is:',
      '     data-user-name="<user\'s name>" data-user-email="<user\'s email>" data-user-hash="<hash>"',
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
      '- Logged in: send a chat message, then check that the InstaFlow Inbox shows your real name with a "Verified" badge.',
      '- Logged out: the chat still works.',
      '- Next.js: public pages that were static before are still static in the build output.',
    );
  }
  lines.push(
    `- The chat only loads on websites allowed in InstaFlow. Currently allowed: ${sites}.`,
    `  If you test on an address that isn't listed (for example ${exampleDevSite}), tell me so I can add it in InstaFlow under Settings, Website Chat Widget, step 1.`,
    '',
    'When you are done, list the files you changed and the environment variables I need to set in production.',
  );
  return lines.join('\n');
}

/** Visual appearance settings for the website chat widget (Chat Editor page). */
function ChatEditorSettings({
  project,
  onSave,
  saved,
  onPreviewChange,
}: {
  project: ProjectDetail;
  onSave: (data: Record<string, unknown>, label: string) => Promise<void>;
  saved: boolean;
  onPreviewChange: (values: PreviewValues) => void;
}) {
  const [title, setTitle] = useState(project.widget_settings.title ?? '');
  const [color, setColor] = useState(project.widget_settings.color ?? '#111827');
  const [greeting, setGreeting] = useState(project.widget_settings.greeting ?? '');
  const [avatarUrl, setAvatarUrl] = useState(project.widget_settings.avatar_url ?? '');
  const [theme, setTheme] = useState<WidgetTheme>(project.widget_settings.theme ?? 'light');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    onPreviewChange({
      title: title.trim(),
      color,
      greeting: greeting.trim(),
      theme,
      avatarUrl: avatarUrl.trim(),
    });
  }, [title, color, greeting, theme, avatarUrl, onPreviewChange]);

  const uploadAvatar = async (file: File) => {
    setAvatarError(null);
    setUploadingAvatar(true);
    const form = new FormData();
    form.append('file', file);
    const res = await api('/api/media/upload', { method: 'POST', body: form });
    setUploadingAvatar(false);
    if (avatarInputRef.current) avatarInputRef.current.value = '';
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setAvatarError(typeof data?.detail === 'string' ? data.detail : 'Upload failed');
      return;
    }
    const data = await res.json();
    if (data?.url) {
      setAvatarUrl(data.url);
      await onSave(
        {
          widget_settings: {
            ...project.widget_settings,
            title: title.trim(),
            color,
            greeting: greeting.trim(),
            avatar_url: data.url,
            theme,
          },
        },
        'chat-editor',
      );
    }
  };

  const editorDirty =
    title !== (project.widget_settings.title ?? '') ||
    color !== (project.widget_settings.color ?? '#111827') ||
    greeting !== (project.widget_settings.greeting ?? '') ||
    avatarUrl !== (project.widget_settings.avatar_url ?? '') ||
    theme !== (project.widget_settings.theme ?? 'light');

  const saveAppearance = () =>
    onSave(
      {
        widget_settings: {
          ...project.widget_settings,
          title: title.trim(),
          color,
          greeting: greeting.trim(),
          avatar_url: avatarUrl.trim(),
          theme,
        },
      },
      'chat-editor',
    );

  return (
    <>
      <SectionTitle
        icon={<Palette className="w-4 h-4 text-sky-300" />}
        tint="bg-sky-500/15"
        title="How does it look?"
        info="Customize the widget title, colour, greeting, avatar, and theme"
      />
      <div className={card}>
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Chat title</label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={project.name} maxLength={60} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Colour</label>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Widget colour" className="h-[42px] w-16 bg-black/20 border border-white/[0.08] rounded-xl p-1 cursor-pointer" />
          </div>
        </div>
        <div>
          <label className="block text-xs text-zinc-400 mb-1">Greeting</label>
          <input value={greeting} onChange={(e) => setGreeting(e.target.value)} placeholder="Hi! How can we help you today?" maxLength={200} className={inputCls} />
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
                  void onSave(
                    {
                      widget_settings: {
                        ...project.widget_settings,
                        title: title.trim(),
                        color,
                        greeting: greeting.trim(),
                        avatar_url: '',
                        theme,
                      },
                    },
                    'chat-editor',
                  );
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
            <InfoTip text="Light or dark to match each visitor’s phone or computer. The preview follows your own device." />
          </label>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Chat theme">
            {THEMES.map((t) => (
              <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} onClick={() => setTheme(t.id)} className={chipBtn(theme === t.id)}>
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/[0.06]">
          <button disabled={!editorDirty} onClick={saveAppearance} className={primaryBtn}>
            Save
          </button>
          {saved && <span className="text-xs text-emerald-400">Saved</span>}
        </div>
      </div>
    </>
  );
}

/** Website chat domain allowlist, visitor identification, and install code (General page). */
function WebsiteChatSetup({
  project,
  onSave,
  onProjectUpdated,
  saved,
}: {
  project: ProjectDetail;
  onSave: (data: Record<string, unknown>, label: string) => Promise<void>;
  onProjectUpdated: (p: ProjectDetail) => void;
  saved: boolean;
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
  const [stack, setStack] = useState<Stack>('nextjs');
  const [installWith, setInstallWith] = useState<'ai' | 'manual'>('ai');
  const [showSecret, setShowSecret] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    setOrigins(project.widget_origins.join('\n'));
  }, [project.widget_origins]);

  const origin = window.location.origin;
  const code = installCode(mode === 'login' ? stack : 'html', origin, project.widget_key);
  const aiPrompt = buildAiPrompt({
    mode,
    askLoggedOut,
    origin,
    widgetKey: project.widget_key,
    allowedSites: origins.split('\n').map((x) => x.trim()).filter(Boolean),
  });

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      window.prompt('Copy this:', text);
    }
  };

  const newKey = async () => {
    if (!window.confirm('Create a new widget key? The chat stops working on websites until you replace the code there.')) return;
    const res = await api(`/api/projects/${project.id}/widget-key`, { method: 'POST' });
    if (res.ok) onProjectUpdated(await res.json());
  };

  const newSecret = async () => {
    if (!window.confirm('Create a new secret? Logged-in users show as unverified until you update the secret on your website.')) return;
    const res = await api(`/api/projects/${project.id}/widget-secret`, { method: 'POST' });
    if (res.ok) onProjectUpdated(await res.json());
  };

  const savedMode = initialMode(project);
  const setupDirty =
    origins !== project.widget_origins.join('\n') ||
    mode !== savedMode ||
    (mode === 'login' && askLoggedOut !== Boolean(project.widget_settings.ask_contact)) ||
    alwaysAskTicketContact !== Boolean(project.widget_settings.always_ask_ticket_contact);

  const saveSetup = () =>
    onSave(
      {
        widget_origins: origins.split('\n').map((s) => s.trim()).filter(Boolean),
        widget_settings: {
          ...project.widget_settings,
          identify_mode: mode,
          ask_contact: mode === 'form' || (mode === 'login' && askLoggedOut),
          always_ask_ticket_contact: alwaysAskTicketContact,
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
        title="Website chat"
        info="Set it up in three steps, then save"
      />
      <div className={`${card} !space-y-0`}>
        <Step n={1} title="Where can the chat appear?" info="One website per line. The chat won’t load anywhere else.">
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
                className={`flex gap-3 items-start rounded-xl border p-3 cursor-pointer transition-colors ${
                  mode === m.id ? 'border-white/[0.25] bg-white/[0.06]' : 'border-white/[0.07] hover:bg-white/[0.03]'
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
                <span>Also ask visitors who aren’t logged in for their name and email</span>
                <InfoTip text="Visitors who aren’t signed in on your site will fill a short name & email form before chatting." />
              </span>
              <Switch checked={askLoggedOut} onChange={setAskLoggedOut} label="Also ask logged-out visitors for their details" />
            </div>
          )}
          <div className="flex items-center justify-between gap-4 text-xs text-zinc-300 pt-1">
            <span className="flex items-center gap-1.5">
              <span>Always ask for email and phone before raising a ticket</span>
              <InfoTip text="When off, visitors aren’t asked again if their email or phone is already saved." />
            </span>
            <Switch
              checked={alwaysAskTicketContact}
              onChange={setAlwaysAskTicketContact}
              label="Always ask for email and phone before raising a ticket"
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
                  <div className="text-xs font-medium text-white mb-1">a) Put this line in your website’s .env file</div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 min-w-0 bg-black/20 border border-white/[0.06] rounded-xl px-3 py-2 text-[11px] text-zinc-300 break-all">
                      INSTAFLOW_WIDGET_SECRET={showSecret ? project.widget_secret : '•'.repeat(24)}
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
                    You paste this yourself. The prompt below doesn’t contain the secret, so it never ends up in an AI chat.
                  </p>
                </div>
              )}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="text-xs font-medium text-white">
                    {mode === 'login' ? 'b) ' : ''}Copy this prompt and paste it into your AI tool, inside your website’s project
                  </div>
                  <button onClick={() => copy(aiPrompt, 'prompt')} className="apple-press shrink-0 text-xs px-3.5 py-1.5 rounded-full bg-white text-[#0a0a0a] font-medium hover:bg-zinc-200">
                    {copied === 'prompt' ? 'Copied!' : 'Copy prompt'}
                  </button>
                </div>
                <pre className="bg-black/20 border border-white/[0.06] rounded-xl p-3 text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap break-words max-h-72 overflow-y-auto">
                  {aiPrompt}
                </pre>
              </div>
              <p className="text-[11px] text-zinc-400">
                {mode === 'login' ? 'c) ' : ''}When the AI is done, open your website and send a chat message. It appears in your
                Inbox{mode === 'login' ? ' with the person’s name and a Verified badge when they’re logged in' : ''}.
                The prompt follows your choices above, so set steps 1 to 3 first.
              </p>
            </div>
          ) : (
            <>
            {mode === 'login' ? (
              <>
                <ol className="text-xs text-zinc-300 space-y-1 list-decimal pl-4">
                  <li>
                    Copy this secret into your website’s server settings as{' '}
                    <code className="text-zinc-100">INSTAFLOW_WIDGET_SECRET</code>. Never put it in browser code.
                  </li>
                  <li>Pick your website type and paste the code, using your own “current user”.</li>
                </ol>
                <div className="flex items-center gap-2">
                  <code className="flex-1 min-w-0 bg-black/20 border border-white/[0.06] rounded-xl px-3 py-2 text-[11px] text-zinc-300 break-all">
                    {showSecret ? project.widget_secret : '•'.repeat(32)}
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
                {code}
              </pre>
              <button onClick={() => copy(code, 'code')} className="absolute top-2 right-2 text-[11px] font-medium px-2.5 py-1 rounded-full bg-white/[0.1] hover:bg-white/[0.16] text-zinc-100">
                {copied === 'code' ? 'Copied' : 'Copy'}
              </button>
            </div>
            </>
          )}
          <div className="flex flex-wrap gap-3 text-[11px]">
            <a href={`/widget/test?key=${encodeURIComponent(project.widget_key)}`} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline">
              Open preview in a new tab
            </a>
            <button onClick={newKey} className="text-zinc-400 hover:text-white">
              Create new widget key
            </button>
            {mode === 'login' && (
              <button onClick={newSecret} className="text-zinc-400 hover:text-white">
                Create new secret
              </button>
            )}
          </div>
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
