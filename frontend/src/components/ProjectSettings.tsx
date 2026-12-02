import { useEffect, useRef, useState } from 'react';
import { api, jsonBody, type ProjectDetail, type WidgetTheme } from '../api';

const inputCls =
  'w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500';
const primaryBtn =
  'w-full sm:w-auto min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg disabled:opacity-50';
const card = 'bg-[#1c1c1f] border border-[#262629] rounded-xl p-4 space-y-3';

function readNotice(): { kind: 'ok' | 'error'; text: string } | null {
  const params = new URLSearchParams(window.location.search);
  if (params.get('connected')) return { kind: 'ok', text: 'Instagram connected.' };
  const err = params.get('meta_error');
  return err ? { kind: 'error', text: err } : null;
}

export function ProjectSettings({
  projectId,
  onProjectChanged,
}: {
  projectId: number;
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

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,32rem)_minmax(0,1fr)] lg:gap-6 lg:items-start">
    <div className="max-w-lg space-y-4">
      {notice && (
        <div
          className={`text-xs p-2.5 rounded-lg border flex justify-between gap-3 ${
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
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg">
          {error}
        </div>
      )}

      <h2 className="text-lg md:text-xl font-bold text-white">
        Instagram Connection <span className="text-zinc-500 font-normal">· {project.name}</span>
      </h2>
      <div className={card}>
        <div className="flex flex-wrap justify-between items-center gap-2">
          <span className="text-xs text-zinc-400">
            Status:{' '}
            <span className={project.ig_connected ? 'text-emerald-400' : 'text-amber-400'}>
              {project.ig_connected
                ? `Connected${project.ig_handle ? ` (@${project.ig_handle})` : ''}`
                : 'Not Connected'}
            </span>
          </span>
          <div className="flex gap-2">
            {project.ig_connected && (
              <button
                onClick={disconnect}
                className="inline-flex items-center min-h-[36px] text-xs px-3 py-1.5 rounded-lg text-rose-300 hover:bg-rose-950/40 border border-rose-900/50"
              >
                Disconnect
              </button>
            )}
            <a
              href={`/auth/meta/start?project_id=${projectId}`}
              className="inline-flex items-center min-h-[36px] text-xs px-3 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white font-medium border border-zinc-700"
            >
              {project.ig_connected ? 'Reconnect with Meta' : 'Log in with Meta'}
            </a>
          </div>
        </div>
        <details className="text-xs text-zinc-400">
          <summary className="cursor-pointer select-none">Enter credentials manually</summary>
          <div className="space-y-3 pt-3">
            <input value={igHandle} onChange={(e) => setIgHandle(e.target.value)} placeholder="Instagram @username" className={inputCls} />
            <input value={igUserId} onChange={(e) => setIgUserId(e.target.value)} placeholder="Instagram Business Account ID" className={inputCls} />
            <input type="password" value={igToken} onChange={(e) => setIgToken(e.target.value)} placeholder="Long-Lived Access Token" className={inputCls} />
            <button
              onClick={() =>
                save(
                  { ig_handle: igHandle, ig_user_id: igUserId, ...(igToken ? { ig_token: igToken } : {}) },
                  'credentials',
                )
              }
              className={primaryBtn}
            >
              Save Credentials
            </button>
            {saved === 'credentials' && <span className="ml-3 text-emerald-400">Saved!</span>}
          </div>
        </details>
      </div>

      <h2 className="text-lg md:text-xl font-bold text-white pt-4">AI Replies (Gemini Free Tier)</h2>
      <div className={card}>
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
          <label className="block text-xs text-zinc-400 mb-1">Instructions / System Prompt</label>
          <textarea
            rows={4}
            value={aiSystemPrompt}
            onChange={(e) => setAiSystemPrompt(e.target.value)}
            placeholder="You answer questions about our brand. Be warm, helpful, and brief."
            className={inputCls}
          />
        </div>
        <div>
          <label className="block text-xs text-zinc-400 mb-1">Hand-off message</label>
          <textarea
            rows={2}
            value={handoffMessage}
            onChange={(e) => setHandoffMessage(e.target.value)}
            className={inputCls}
          />
          <p className="text-[11px] text-zinc-500 mt-1">
            Sent when the bot can't answer and passes the chat to your team.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() =>
              save(
                { ai_enabled: aiEnabled, ai_system_prompt: aiSystemPrompt, handoff_message: handoffMessage },
                'ai',
              )
            }
            className={primaryBtn}
          >
            Save AI Settings
          </button>
          {saved === 'ai' && <span className="text-xs text-emerald-400">Saved!</span>}
        </div>
      </div>

      <WidgetSettings
        project={project}
        onSave={save}
        onProjectUpdated={setProject}
        saved={saved === 'widget'}
        onPreviewChange={setPreview}
      />
    </div>
    <LivePreview widgetKey={project.widget_key} values={preview} />
    </div>
  );
}

interface PreviewValues {
  title: string;
  color: string;
  greeting: string;
  theme: WidgetTheme;
}

const THEMES: { id: WidgetTheme; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'auto', label: 'Match visitor’s device' },
];

function LivePreview({ widgetKey, values }: { widgetKey: string; values: PreviewValues | null }) {
  const [src, setSrc] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    // Reload shortly after typing stops, not on every keystroke.
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const params = new URLSearchParams({ key: widgetKey, embedded: 'true' });
      if (values?.title) params.set('title', values.title);
      if (values?.color) params.set('color', values.color);
      if (values?.greeting) params.set('greeting', values.greeting);
      if (values?.theme) params.set('theme', values.theme);
      setSrc(`/widget/test?${params.toString()}`);
    }, 500);
    return () => clearTimeout(timer.current);
  }, [widgetKey, values?.title, values?.color, values?.greeting, values?.theme]);

  return (
    <aside className="hidden lg:block sticky top-0">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-sm font-semibold text-white">Live preview</h2>
        <span className="text-[11px] text-zinc-500">Updates as you edit · try a question</span>
      </div>
      <div
        className={`rounded-xl overflow-hidden border border-[#262629] h-[min(640px,calc(100dvh-6rem))] ${
          values?.theme === 'light' ? 'bg-[#f4f4f5]' : 'bg-[#0a0a0a]'
        }`}
      >
        {src && <iframe key={src} src={src} title="Chat widget live preview" className="w-full h-full border-0" />}
      </div>
    </aside>
  );
}

function WidgetSettings({
  project,
  onSave,
  onProjectUpdated,
  saved,
  onPreviewChange,
}: {
  project: ProjectDetail;
  onSave: (data: Record<string, unknown>, label: string) => Promise<void>;
  onProjectUpdated: (p: ProjectDetail) => void;
  saved: boolean;
  onPreviewChange: (values: PreviewValues) => void;
}) {
  const [origins, setOrigins] = useState(project.widget_origins.join('\n'));
  const [title, setTitle] = useState(project.widget_settings.title ?? '');
  const [color, setColor] = useState(project.widget_settings.color ?? '#111827');
  const [greeting, setGreeting] = useState(project.widget_settings.greeting ?? '');
  const [askContact, setAskContact] = useState(Boolean(project.widget_settings.ask_contact));
  const [theme, setTheme] = useState<WidgetTheme>(project.widget_settings.theme ?? 'light');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setOrigins(project.widget_origins.join('\n'));
  }, [project.widget_origins]);

  useEffect(() => {
    onPreviewChange({ title: title.trim(), color, greeting: greeting.trim(), theme });
  }, [title, color, greeting, theme, onPreviewChange]);

  const snippet = `<script src="${window.location.origin}/widget.js" data-key="${project.widget_key}" async></script>`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this code:', snippet);
    }
  };

  const regenerate = async () => {
    if (!window.confirm('Create a new widget key? The chat stops working on websites until you replace the code there.')) return;
    const res = await api(`/api/projects/${project.id}/widget-key`, { method: 'POST' });
    if (res.ok) onProjectUpdated(await res.json());
  };

  return (
    <>
      <h2 className="text-lg md:text-xl font-bold text-white pt-4">Website Chat Widget</h2>
      <div className={card}>
        <div>
          <label className="block text-xs text-zinc-400 mb-1">Paste this code before &lt;/body&gt; on your website</label>
          <div className="flex gap-2">
            <code className="flex-1 min-w-0 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-[11px] text-zinc-300 break-all">
              {snippet}
            </code>
            <button onClick={copy} className="shrink-0 text-xs px-3 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700">
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div className="flex flex-wrap gap-3 mt-2 text-[11px]">
            <a href={`/widget/test?key=${encodeURIComponent(project.widget_key)}`} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline">
              Preview the widget
            </a>
            <button onClick={regenerate} className="text-zinc-400 hover:text-white">
              Create new key
            </button>
          </div>
        </div>
        <div>
          <label className="block text-xs text-zinc-400 mb-1">Websites allowed to show the chat (one per line)</label>
          <textarea
            rows={3}
            value={origins}
            onChange={(e) => setOrigins(e.target.value)}
            placeholder={'example.com\nshop.example.com'}
            className={inputCls}
          />
          <p className="text-[11px] text-zinc-500 mt-1">The chat won’t load on any other website.</p>
        </div>
        <div className="grid sm:grid-cols-[1fr_auto] gap-3">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Chat title</label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={project.name} maxLength={60} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Colour</label>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Widget colour" className="h-[42px] w-16 bg-[#141416] border border-[#262629] rounded-lg p-1" />
          </div>
        </div>
        <div>
          <label className="block text-xs text-zinc-400 mb-1">Greeting</label>
          <input value={greeting} onChange={(e) => setGreeting(e.target.value)} placeholder="Hi! How can we help you today?" maxLength={200} className={inputCls} />
        </div>
        <div>
          <label className="block text-xs text-zinc-400 mb-1">Theme</label>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Chat theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={theme === t.id}
                onClick={() => setTheme(t.id)}
                className={`text-xs px-3 py-1.5 rounded-lg border ${
                  theme === t.id
                    ? 'bg-white text-[#0a0a0a] border-white font-medium'
                    : 'text-zinc-300 border-[#262629] hover:bg-[#262629]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {theme === 'auto' && (
            <p className="text-[11px] text-zinc-500 mt-1">
              Light or dark to match each visitor’s phone or computer. The preview follows your own device.
            </p>
          )}
        </div>
        <label className="flex items-center justify-between gap-3 cursor-pointer">
          <div className="min-w-0">
            <div className="text-sm font-medium text-white">Ask for name and email before chatting</div>
            <div className="text-xs text-zinc-400">
              Visitors fill a short form first, so every chat has a name and email. Logged-in
              users your website identifies (below) skip it.
            </div>
          </div>
          <input
            type="checkbox"
            checked={askContact}
            onChange={(e) => setAskContact(e.target.checked)}
            className="w-5 h-5 md:w-4 md:h-4 shrink-0 accent-white"
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() =>
              onSave(
                {
                  widget_origins: origins.split('\n').map((s) => s.trim()).filter(Boolean),
                  widget_settings: {
                    title: title.trim(),
                    color,
                    greeting: greeting.trim(),
                    ask_contact: askContact,
                    theme,
                  },
                },
                'widget',
              )
            }
            className={primaryBtn}
          >
            Save Widget Settings
          </button>
          {saved && <span className="text-xs text-emerald-400">Saved!</span>}
        </div>
      </div>

      <IdentitySetup project={project} onProjectUpdated={onProjectUpdated} />
    </>
  );
}

type Stack = 'nextjs' | 'php' | 'python' | 'spa';

function identityExample(stack: Stack, origin: string, key: string): string {
  switch (stack) {
    case 'nextjs':
      return `// app/layout.tsx (a Server Component). Put the secret in .env as INSTAFLOW_WIDGET_SECRET
import Script from "next/script";
import crypto from "crypto";

const user = await getCurrentUser(); // your own function; null when logged out
const hash = user
  ? crypto.createHmac("sha256", process.env.INSTAFLOW_WIDGET_SECRET!)
      .update(user.email.toLowerCase()).digest("hex")
  : undefined;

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

# In the template:
# <script src="${origin}/widget.js" data-key="${key}"
#   data-user-name="{{ user.name }}" data-user-email="{{ user.email }}"
#   data-user-hash="{{ user_hash }}" async></script>`;
    case 'spa':
      return `// React / Vue apps where login happens without a page reload.
// Your API returns the hash (computed on the server, never in the browser).

// After login:
window.InstaFlowChat.identify({ name: user.name, email: user.email, hash: userHashFromYourApi });

// After logout (so the next person on this browser starts a fresh chat):
window.InstaFlowChat.reset();`;
  }
}

function IdentitySetup({
  project,
  onProjectUpdated,
}: {
  project: ProjectDetail;
  onProjectUpdated: (p: ProjectDetail) => void;
}) {
  const [showSecret, setShowSecret] = useState(false);
  const [stack, setStack] = useState<Stack>('nextjs');
  const [copied, setCopied] = useState<string | null>(null);
  const example = identityExample(stack, window.location.origin, project.widget_key);

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      window.prompt('Copy this:', text);
    }
  };

  const rotate = async () => {
    if (!window.confirm('Create a new secret? Logged-in users show as unverified until you update the secret on your website.')) return;
    const res = await api(`/api/projects/${project.id}/widget-secret`, { method: 'POST' });
    if (res.ok) onProjectUpdated(await res.json());
  };

  const tabs: { id: Stack; label: string }[] = [
    { id: 'nextjs', label: 'Next.js' },
    { id: 'php', label: 'PHP / WordPress' },
    { id: 'python', label: 'Python' },
    { id: 'spa', label: 'React / Vue app' },
  ];

  return (
    <details className={`${card} group`}>
      <summary className="cursor-pointer select-none list-none">
        <div className="text-sm font-medium text-white">Show logged-in users’ names (optional)</div>
        <div className="text-xs text-zinc-400 mt-0.5">
          If your website has logins, it can tell the chat who is chatting. Their real name and
          email then appear in the Inbox with a <span className="text-emerald-400">Verified</span> badge.
        </div>
      </summary>

      <div className="space-y-3 pt-3">
        <ol className="text-xs text-zinc-300 space-y-1 list-decimal pl-4">
          <li>Copy the secret below into your website’s server settings as <code className="text-zinc-100">INSTAFLOW_WIDGET_SECRET</code>.</li>
          <li>Add the user’s name, email and hash to the widget code, as in the example for your website.</li>
          <li>Never put the secret in browser code. It proves to InstaFlow that the name really comes from your website.</li>
        </ol>

        <div>
          <label className="block text-xs text-zinc-400 mb-1">Widget secret for {project.name}</label>
          <div className="flex gap-2">
            <code className="flex-1 min-w-0 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-[11px] text-zinc-300 break-all">
              {showSecret ? project.widget_secret : '•'.repeat(32)}
            </code>
            <button onClick={() => setShowSecret((v) => !v)} className="shrink-0 text-xs px-3 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700">
              {showSecret ? 'Hide' : 'Show'}
            </button>
            <button onClick={() => copy(project.widget_secret, 'secret')} className="shrink-0 text-xs px-3 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700">
              {copied === 'secret' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <button onClick={rotate} className="mt-1.5 text-[11px] text-zinc-400 hover:text-white">
            Create new secret
          </button>
        </div>

        <div>
          <div className="flex flex-wrap gap-1.5 mb-2" role="tablist" aria-label="Website type">
            {tabs.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={stack === t.id}
                onClick={() => setStack(t.id)}
                className={`text-xs px-2.5 py-1 rounded-lg border ${
                  stack === t.id ? 'bg-white text-[#0a0a0a] border-white' : 'text-zinc-300 border-[#262629] hover:bg-[#262629]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="relative">
            <pre className="bg-[#141416] border border-[#262629] rounded-lg p-3 text-[11px] leading-relaxed text-zinc-300 overflow-x-auto whitespace-pre">
              {example}
            </pre>
            <button onClick={() => copy(example, 'example')} className="absolute top-2 right-2 text-[11px] px-2 py-1 rounded-md bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700">
              {copied === 'example' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      </div>
    </details>
  );
}
