import { useEffect, useState } from 'react';
import { api, jsonBody, type ProjectDetail } from '../api';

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

      <WidgetSettings project={project} onSave={save} onProjectUpdated={setProject} saved={saved === 'widget'} />
    </div>
  );
}

function WidgetSettings({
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
  const [title, setTitle] = useState(project.widget_settings.title ?? '');
  const [color, setColor] = useState(project.widget_settings.color ?? '#111827');
  const [greeting, setGreeting] = useState(project.widget_settings.greeting ?? '');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setOrigins(project.widget_origins.join('\n'));
  }, [project.widget_origins]);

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
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() =>
              onSave(
                {
                  widget_origins: origins.split('\n').map((s) => s.trim()).filter(Boolean),
                  widget_settings: { title: title.trim(), color, greeting: greeting.trim() },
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
    </>
  );
}
