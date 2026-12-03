import { useCallback, useEffect, useRef, useState } from 'react';
import { ClipboardPaste, FileText, Globe, LayoutTemplate, Loader2, Pencil, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { api, jsonBody, type ProjectDetail } from '../api';
import { parseQaBulk, type ParsedQA } from '../utils/parseQaBulk';
import { KnowledgeTemplates } from './KnowledgeTemplates';

interface QA {
  id: number;
  question: string;
  alt_questions: string[];
  answer: string;
  indexed: boolean;
}

interface Doc {
  id: number;
  filename: string;
  source_url: string | null;
  status: 'processing' | 'ready' | 'failed';
  chunk_count: number;
  error: string | null;
  last_synced_at_ms: number | null;
}

interface Miss {
  id: number;
  question: string;
  best_score: number;
  channel: string;
  created_at_ms: number;
}

interface TestResult {
  kind: string;
  source?: string;
  text: string;
  score: number;
  matches: { kind: string; question: string | null; text: string; score: number }[];
}

const card = 'bg-[#1c1c1f] border border-[#262629] rounded-xl p-4 space-y-3';
const input =
  'w-full min-h-[44px] md:min-h-0 bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500';
const primaryBtn =
  'inline-flex items-center gap-2 min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg disabled:opacity-50';
const iconBtn = 'p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-[#262629]';

const SOURCE_LABEL: Record<string, string> = {
  qa: 'Answered from a saved Q&A',
  ai: 'Written by Gemini from your knowledge',
  greeting: 'Greeting',
  handoff: 'Handed to your team',
  none: 'Bot would stay silent',
};

async function errorText(res: Response): Promise<string> {
  const data = await res.json().catch(() => null);
  return typeof data?.detail === 'string' ? data.detail : 'Something went wrong';
}

export function KnowledgePage({ projectId }: { projectId: number }) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [qas, setQas] = useState<QA[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [misses, setMisses] = useState<Miss[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<number | 'new' | null>(null);
  const [question, setQuestion] = useState('');
  const [alts, setAlts] = useState('');
  const [answer, setAnswer] = useState('');

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkItems, setBulkItems] = useState<ParsedQA[]>([]);
  const [bulkSaving, setBulkSaving] = useState(false);

  const [testQuestion, setTestQuestion] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  const [uploading, setUploading] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [addingUrl, setAddingUrl] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const [p, q, d, m] = await Promise.all([
      api(`/api/projects/${projectId}`).then((r) => r.json()),
      api('/api/knowledge/qa').then((r) => r.json()),
      api('/api/knowledge/docs').then((r) => r.json()),
      api('/api/knowledge/misses').then((r) => r.json()),
    ]);
    setProject(p);
    setQas(q);
    setDocs(d);
    setMisses(m);
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while documents are being processed or Q&As are being indexed.
  const busy = docs.some((d) => d.status === 'processing') || qas.some((q) => !q.indexed);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [busy, load]);

  const openEditor = (qa: QA | null, prefillQuestion = '') => {
    setBulkOpen(false);
    setEditingId(qa ? qa.id : 'new');
    setQuestion(qa?.question ?? prefillQuestion);
    setAlts(qa?.alt_questions.join('\n') ?? '');
    setAnswer(qa?.answer ?? '');
  };

  const openBulk = (initialText = '') => {
    setEditingId(null);
    setBulkOpen(true);
    setBulkText(initialText);
    setBulkItems(initialText ? parseQaBulk(initialText) : []);
  };

  const handleBulkTextChange = (text: string) => {
    setBulkText(text);
    setBulkItems(parseQaBulk(text));
  };

  const handleQuestionPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    if (editingId !== 'new') return;
    const pasted = e.clipboardData.getData('text');
    if (!pasted.includes('\n')) return;
    const parsed = parseQaBulk(pasted);
    if (
      parsed.length >= 2 ||
      (parsed.length === 1 && /^\s*(?:topics\s*:|-\s+(?:id|topic)|(?:Q|Question)\s*:|\[|\{)/im.test(pasted))
    ) {
      e.preventDefault();
      openBulk(pasted);
    }
  };

  const saveBulk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (bulkItems.length === 0) return;
    setError(null);
    setBulkSaving(true);
    for (let i = 0; i < bulkItems.length; i += 200) {
      const batch = bulkItems.slice(i, i + 200);
      const res = await api('/api/knowledge/qa/bulk', {
        method: 'POST',
        ...jsonBody({ items: batch }),
      });
      if (!res.ok) {
        setBulkSaving(false);
        setError(await errorText(res));
        return;
      }
    }
    setBulkSaving(false);
    setBulkOpen(false);
    setBulkText('');
    setBulkItems([]);
    await load();
  };

  const saveQa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const body = jsonBody({
      question,
      alt_questions: alts.split('\n').map((s) => s.trim()).filter(Boolean),
      answer,
    });
    const res =
      editingId === 'new'
        ? await api('/api/knowledge/qa', { method: 'POST', ...body })
        : await api(`/api/knowledge/qa/${editingId}`, { method: 'PATCH', ...body });
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    setEditingId(null);
    await load();
  };

  const deleteQa = async (qa: QA) => {
    if (!window.confirm(`Delete the Q&A "${qa.question}"?`)) return;
    await api(`/api/knowledge/qa/${qa.id}`, { method: 'DELETE' });
    await load();
  };

  const upload = async (file: File) => {
    setError(null);
    setUploading(true);
    const form = new FormData();
    form.append('file', file);
    const res = await api('/api/knowledge/docs', { method: 'POST', body: form });
    setUploading(false);
    if (fileRef.current) fileRef.current.value = '';
    if (!res.ok) setError(await errorText(res));
    await load();
  };

  const deleteDoc = async (doc: Doc) => {
    if (!window.confirm(`Remove "${doc.filename}" from the bot's knowledge?`)) return;
    await api(`/api/knowledge/docs/${doc.id}`, { method: 'DELETE' });
    await load();
  };

  const addUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setError(null);
    setAddingUrl(true);
    const res = await api('/api/knowledge/urls', {
      method: 'POST',
      ...jsonBody({ url: urlInput.trim() }),
    });
    setAddingUrl(false);
    if (!res.ok) {
      setError(await errorText(res));
      return;
    }
    setUrlInput('');
    await load();
  };

  const syncDocNow = async (doc: Doc) => {
    setError(null);
    const res = await api(`/api/knowledge/docs/${doc.id}/sync`, { method: 'POST' });
    if (!res.ok) setError(await errorText(res));
    await load();
  };

  const replaceDoc = async (doc: Doc, file: File) => {
    setError(null);
    const form = new FormData();
    form.append('file', file);
    const res = await api(`/api/knowledge/docs/${doc.id}/replace`, { method: 'POST', body: form });
    if (!res.ok) setError(await errorText(res));
    await load();
  };

  const dismissMiss = async (miss: Miss) => {
    await api(`/api/knowledge/misses/${miss.id}`, { method: 'DELETE' });
    setMisses((prev) => prev.filter((m) => m.id !== miss.id));
  };

  const runTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testQuestion.trim()) return;
    setTesting(true);
    setTestResult(null);
    setError(null);
    const res = await api('/api/knowledge/test', { method: 'POST', ...jsonBody({ question: testQuestion }) });
    setTesting(false);
    if (res.ok) setTestResult(await res.json());
    else setError(await errorText(res));
  };

  const testCard = (
    <form onSubmit={runTest} className={card}>
      <div className="text-sm font-medium text-white">Test the bot</div>
      <div className="flex gap-2">
        <input
          value={testQuestion}
          onChange={(e) => setTestQuestion(e.target.value)}
          placeholder="Ask something a customer might ask…"
          maxLength={1000}
          className={input}
        />
        <button disabled={testing} className={`${primaryBtn} shrink-0`}>
          {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Ask'}
        </button>
      </div>
      {testResult && (
        <div className="space-y-2">
          <div className="bg-[#141416] border border-[#262629] rounded-lg p-3 text-sm text-white whitespace-pre-wrap">
            {testResult.text || <span className="text-zinc-500">(no reply)</span>}
          </div>
          <div className="text-[11px] text-zinc-400">
            {SOURCE_LABEL[testResult.source ?? testResult.kind] ?? testResult.kind}
            {testResult.matches.length > 0 && ` · best match ${testResult.matches[0].score.toFixed(2)}`}
          </div>
          {testResult.matches.length > 0 && (
            <details className="text-[11px] text-zinc-500">
              <summary className="cursor-pointer select-none">What it looked at</summary>
              <ul className="mt-1 space-y-1">
                {testResult.matches.map((m, i) => (
                  <li key={i}>
                    <span className="font-mono">{m.score.toFixed(2)}</span>{' '}
                    {m.kind === 'qa' ? `Q&A: ${m.question}` : `Document: ${m.text.slice(0, 120)}…`}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </form>
  );

  return (
    <div className="max-w-7xl space-y-4">
      <div>
        <h2 className="text-lg md:text-xl font-bold text-white">
          Knowledge <span className="text-zinc-500 font-normal">· {project?.name}</span>
        </h2>
        <p className="text-xs text-zinc-400 mt-1">
          What the chatbot knows. It answers from these on Instagram and your website, and hands
          anything else to your team.
        </p>
      </div>

      {project && !project.ai_enabled && (
        <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-900/50 p-2.5 rounded-lg">
          The bot is off for this project. Turn on “Enable AI Setter” in Settings to let it reply.
        </div>
      )}
      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg flex justify-between gap-3">
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        <div className="space-y-4">
      {templatesOpen && (
        <KnowledgeTemplates
          projectName={project?.name ?? 'your project'}
          existingQuestions={qas.map((q) => q.question)}
          onClose={() => setTemplatesOpen(false)}
          onAdded={load}
          onOpenBulkPaste={() => {
            setTemplatesOpen(false);
            openBulk();
          }}
        />
      )}
      <section className={card}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="text-sm font-medium text-white">Questions &amp; answers ({qas.length})</div>
          {editingId === null && !bulkOpen && (
            <div className="flex items-center gap-2">
              <button onClick={() => setTemplatesOpen(true)} className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700">
                <LayoutTemplate className="w-3.5 h-3.5" /> Templates
              </button>
              <button onClick={() => openBulk()} className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700">
                <ClipboardPaste className="w-3.5 h-3.5" /> Bulk paste
              </button>
              <button onClick={() => openEditor(null)} className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700">
                <Plus className="w-3.5 h-3.5" /> Add Q&amp;A
              </button>
            </div>
          )}
        </div>

        {bulkOpen && (
          <form onSubmit={saveBulk} className="space-y-3 border border-[#262629] rounded-lg p-3">
            <div className="text-xs text-zinc-400">
              Paste multiple Q&amp;As at once—supports <span className="text-zinc-200">Q: / Also: / A:</span> blocks,
              YAML <span className="text-zinc-200">topics:</span> files, or JSON.
            </div>
            <textarea
              value={bulkText}
              onChange={(e) => handleBulkTextChange(e.target.value)}
              rows={7}
              placeholder={'Q: What is a Locked PDF?\nAlso: locked pdf kya hai, how does a locked pdf work\nA: A Locked PDF lets you share a PDF that people unlock with their email.\n\nQ: What are your opening hours?\nA: Mon–Sat, 9 AM to 7 PM.'}
              className={`${input} font-mono text-xs`}
            />
            {bulkText.trim() && (
              <div className="space-y-1.5">
                <div className="text-xs text-zinc-300 font-medium">
                  {bulkItems.length > 0
                    ? `Ready to import ${bulkItems.length} Q&A${bulkItems.length === 1 ? '' : 's'}`
                    : 'No Q&As detected yet—check the format above.'}
                </div>
                {bulkItems.length > 0 && (
                  <div className="max-h-56 overflow-y-auto divide-y divide-[#262629] border border-[#262629] rounded-lg bg-[#141416]">
                    {bulkItems.map((item, idx) => (
                      <div key={idx} className="p-2.5 flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-white truncate">{item.question}</div>
                          {item.alt_questions.length > 0 && (
                            <div className="text-[11px] text-zinc-500 truncate">
                              +{item.alt_questions.length} variant{item.alt_questions.length === 1 ? '' : 's'}: {item.alt_questions.join(' · ')}
                            </div>
                          )}
                          <div className="text-[11px] text-zinc-400 mt-0.5 line-clamp-2">{item.answer}</div>
                        </div>
                        <button
                          type="button"
                          aria-label="Remove item"
                          onClick={() => setBulkItems((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 rounded text-zinc-500 hover:text-rose-400 shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="flex gap-2">
              <button disabled={bulkSaving || bulkItems.length === 0} className={primaryBtn}>
                {bulkSaving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Importing…
                  </>
                ) : (
                  `Import ${bulkItems.length} Q&A${bulkItems.length === 1 ? '' : 's'}`
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setBulkOpen(false);
                  setBulkText('');
                  setBulkItems([]);
                }}
                className="text-xs px-3 py-2 rounded-lg text-zinc-300 hover:bg-[#262629]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {editingId !== null && (
          <form onSubmit={saveQa} className="space-y-2 border border-[#262629] rounded-lg p-3">
            <input value={question} onChange={(e) => setQuestion(e.target.value)} onPaste={handleQuestionPaste} placeholder="Question, e.g. What are your opening hours? (or paste multiple Q&As)" maxLength={500} required className={input} />
            <textarea value={alts} onChange={(e) => setAlts(e.target.value)} rows={3} placeholder={'Other ways people ask it (one per line), e.g.\nwhen are you open\naap kab khulte ho'} className={input} />
            <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} placeholder="Answer" maxLength={4000} required className={input} />
            <div className="flex gap-2">
              <button className={primaryBtn}>Save</button>
              <button type="button" onClick={() => setEditingId(null)} className="text-xs px-3 py-2 rounded-lg text-zinc-300 hover:bg-[#262629]">
                Cancel
              </button>
            </div>
          </form>
        )}

        <div className="divide-y divide-[#262629]">
          {qas.map((qa) => (
            <div key={qa.id} className="py-2.5 flex gap-3 justify-between">
              <div className="min-w-0">
                <div className="text-sm text-white">{qa.question}</div>
                {qa.alt_questions.length > 0 && (
                  <div className="text-[11px] text-zinc-500 truncate">also: {qa.alt_questions.join(' · ')}</div>
                )}
                <div className="text-xs text-zinc-300 mt-1 whitespace-pre-wrap">{qa.answer}</div>
                {!qa.indexed && <div className="text-[11px] text-amber-400 mt-1">Indexing…</div>}
              </div>
              <div className="flex shrink-0 items-start">
                <button aria-label="Edit" title="Edit" onClick={() => openEditor(qa)} className={iconBtn}>
                  <Pencil className="w-4 h-4" />
                </button>
                <button aria-label="Delete" title="Delete" onClick={() => deleteQa(qa)} className={`${iconBtn} hover:text-rose-400`}>
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
          {qas.length === 0 && editingId === null && !templatesOpen && (
            <div className="py-4 text-xs text-zinc-500">
              No Q&amp;As yet.{' '}
              <button onClick={() => setTemplatesOpen(true)} className="text-sky-400 hover:underline">
                Start from a template
              </button>{' '}
              with the questions customers usually ask, or add your own.
            </div>
          )}
        </div>
      </section>

      <section className={card}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-white">Documents &amp; URLs ({docs.length})</div>
            <div className="text-[11px] text-zinc-500">
              Upload PDF, Word (.docx), .txt/.md (up to 10 MB), or add a public URL. Use Update file or Sync now whenever you edit them.
            </div>
          </div>
          <label className={`inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700 cursor-pointer shrink-0 ${uploading ? 'opacity-50 pointer-events-none' : ''}`}>
            {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />} Upload
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,.docx,.txt,.md"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void upload(f);
              }}
            />
          </label>
        </div>
        <form onSubmit={addUrl} className="space-y-1.5">
          <div className="flex gap-2">
            <input
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://yoursite.com/help-knowledge-base.txt or webpage URL"
              maxLength={1024}
              className={input}
            />
            <button disabled={addingUrl || !urlInput.trim()} className={`${primaryBtn} shrink-0`}>
              {addingUrl ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Add URL'}
            </button>
          </div>
          <p className="text-[11px] text-zinc-500">
            Works on public HTML pages or <code className="text-zinc-300">.txt/.md</code> files. Pages behind a login or 100% client-side JS can’t be read—upload a file or paste Q&amp;As for those.
          </p>
        </form>
        <div className="divide-y divide-[#262629]">
          {docs.map((d) => (
            <div key={d.id} className="py-2.5 flex items-center gap-3 justify-between">
              <div className="flex items-center gap-2.5 min-w-0">
                {d.source_url ? (
                  <Globe className="w-4 h-4 text-sky-400 shrink-0" />
                ) : (
                  <FileText className="w-4 h-4 text-zinc-500 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="text-sm text-white truncate">{d.filename}</div>
                  {d.source_url && (
                    <div className="text-[11px] text-zinc-500 truncate">{d.source_url}</div>
                  )}
                  <div className="text-[11px]">
                    {d.status === 'processing' && <span className="text-amber-400">Syncing…</span>}
                    {d.status === 'ready' && (
                      <span className="text-emerald-400">
                        Ready · {d.chunk_count} {d.chunk_count === 1 ? 'section' : 'sections'}
                        {d.last_synced_at_ms ? ` · synced ${new Date(d.last_synced_at_ms).toLocaleDateString()}` : ''}
                      </span>
                    )}
                    {d.status === 'failed' && <span className="text-rose-400">Failed: {d.error}</span>}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {d.source_url ? (
                  <button
                    type="button"
                    aria-label={`Sync ${d.filename}`}
                    title="Sync latest changes from URL"
                    disabled={d.status === 'processing'}
                    onClick={() => void syncDocNow(d)}
                    className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-zinc-200 border border-zinc-700 disabled:opacity-40"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${d.status === 'processing' ? 'animate-spin' : ''}`} />
                    Sync now
                  </button>
                ) : (
                  <label
                    title="Upload a newer version of this file"
                    className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-zinc-200 border border-zinc-700 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Update file
                    <input
                      type="file"
                      accept=".pdf,.docx,.txt,.md"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (f) void replaceDoc(d, f);
                      }}
                    />
                  </label>
                )}
                <button aria-label={`Remove ${d.filename}`} title="Remove" onClick={() => deleteDoc(d)} className={`${iconBtn} hover:text-rose-400`}>
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
        </div>

        <div className="space-y-4">
          {testCard}
      <section className={card}>
        <div>
          <div className="text-sm font-medium text-white">Unanswered questions ({misses.length})</div>
          <div className="text-[11px] text-zinc-500">Questions the bot handed to your team. Turn the common ones into Q&amp;As.</div>
        </div>
        <div className="divide-y divide-[#262629]">
          {misses.map((m) => (
            <div key={m.id} className="py-2.5 flex items-center gap-3 justify-between">
              <div className="min-w-0">
                <div className="text-sm text-white break-words">{m.question}</div>
                <div className="text-[11px] text-zinc-500">
                  {m.channel === 'web' ? 'Website' : 'Instagram'} · {new Date(m.created_at_ms).toLocaleString()}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button onClick={() => openEditor(null, m.question)} className="text-xs px-2.5 py-1.5 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700">
                  Add as Q&amp;A
                </button>
                <button aria-label="Dismiss" title="Dismiss" onClick={() => dismissMiss(m)} className={iconBtn}>
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
          {misses.length === 0 && <div className="py-4 text-xs text-zinc-500">Nothing yet.</div>}
        </div>
      </section>
        </div>
      </div>
    </div>
  );
}
