import { useCallback, useEffect, useRef, useState } from 'react';
import { useKeptState } from '../reloadMemory';
import { BoneRows } from './Skeleton';
import { ListBlocks } from './ListBlocks';
import { Check, ChevronDown, ClipboardPaste, Clock, FileText, Globe, LayoutTemplate, Loader2, Lock, MessageCircleQuestion, Pencil, Plus, RefreshCw, ThumbsDown, ThumbsUp, Trash2, Upload, Users, X } from 'lucide-react';
import { api, jsonBody, type ProjectDetail } from '../api';
import { parseQaBulk, type ParsedQA } from '../utils/parseQaBulk';
import { EmptyState } from './EmptyState';
import { KnowledgeTemplates } from './KnowledgeTemplates';
import { UnansweredQuestions } from './UnansweredQuestions';
import { BatchTestCard, BotRulesCard } from './BotGuidance';
import { FormattedText } from './FormattedText';
import { InfoTip } from './SettingsUi';
import { PageTour, TourButton, useTour, type TourStep } from './PageTour';
import { ConfirmDialog } from './ConfirmDialog';
import { Unfold } from './Unfold';
import OverlayScrollbar from './OverlayScrollbar';

interface QA {
  id: number;
  question: string;
  alt_questions: string[];
  answer: string;
  audience: Audience;
  indexed: boolean;
  uses?: number;
  solved?: number;
  not_solved?: number;
  last_used_at_ms?: number;
  stale?: number;
}

type Audience = 'everyone' | 'signed_in' | 'team';

const AUDIENCES: { value: Audience; label: string; hint: string }[] = [
  { value: 'everyone', label: 'Everyone', hint: 'The bot can tell anyone.' },
  { value: 'signed_in', label: 'Signed-in customers', hint: 'Only customers your website has signed in.' },
  { value: 'team', label: 'Team only', hint: 'Never sent to customers. Used in reply drafts for your team.' },
];

/** Rated often enough, and customers said "not solved" at least 3 times in 10. */
const isUnhelpful = (q: QA) => {
  const rated = (q.solved ?? 0) + (q.not_solved ?? 0);
  return rated >= 3 && (q.not_solved ?? 0) / rated >= 0.3;
};
const unhappyShare = (q: QA) => {
  const rated = (q.solved ?? 0) + (q.not_solved ?? 0);
  return rated ? (q.not_solved ?? 0) / rated : 0;
};

interface Doc {
  id: number;
  filename: string;
  source_url: string | null;
  status: 'processing' | 'ready' | 'failed';
  chunk_count: number;
  error: string | null;
  last_synced_at_ms: number | null;
  whole_site?: boolean;
  pages?: SitePage[];
  skipped_pages?: string[];
}

interface SitePage {
  id: number;
  title: string;
  url: string;
  status: 'processing' | 'ready' | 'failed';
  chunk_count: number;
  error: string | null;
}

/** A whole-site link is busy while it or any of its pages is still being read. */
const siteBusy = (d: Doc) => d.status === 'processing' || (d.pages ?? []).some((p) => p.status === 'processing');

interface TestResult {
  kind: string;
  source?: string;
  text: string;
  score: number;
  matches: { kind: string; question: string | null; text: string; score: number }[];
}

const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-5 space-y-4';
const input =
  'w-full min-h-[44px] md:min-h-0 bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2]';
const primaryBtn =
  'inline-flex items-center gap-2 min-h-[44px] md:min-h-0 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full disabled:opacity-50';
const iconBtn = 'p-2 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]';

const KNOWLEDGE_TOUR: TourStep[] = [
  {
    title: 'This is what your bot knows',
    body: 'Your chatbot answers customers only from what you add on this page (plus your published Help Center articles). If it can\'t find an answer, it hands the chat to your team instead of guessing. Here is a 1-minute tour.',
  },
  {
    target: 'qa',
    title: 'Questions & answers',
    body: 'The quickest way to teach the bot. Add a question and the exact answer you want. When a customer asks something similar, the bot replies with your answer. Templates gives you common questions to fill in, and Bulk paste adds many at once.',
  },
  {
    target: 'docs',
    title: 'Documents & URLs',
    body: 'Upload a PDF or Word file, or add a link to your website or docs. The bot reads them and answers in its own words. When you change the page or file, click Sync now or Update file.',
  },
  {
    target: 'unanswered',
    title: 'Unanswered questions',
    body: 'Questions the bot couldn\'t answer and passed to your team, most-asked first. Answer one once and the bot knows it next time. Checking this every few days is the best way to make the bot smarter.',
  },
  {
    target: 'rules',
    title: 'Bot rules',
    body: 'Tell the bot how to behave, like briefing a new teammate: its tone, topics to avoid, when to hand over to a person. Prices and other facts still come only from your knowledge.',
  },
  {
    target: 'test',
    title: 'Test the bot',
    body: 'Ask a question the way a customer would. You see the reply and where it came from. Nothing is sent to anyone, so test as much as you like.',
  },
  {
    target: 'batch',
    title: 'Test many questions',
    body: 'Paste a list of real customer questions, one per line, to check all the answers at once.',
  },
  {
    target: 'tour-button',
    title: 'Need this again?',
    body: 'Click "Take a tour" any time to replay this guide.',
  },
];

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

const qaId = (qa: { id: number }) => qa.id;

export function KnowledgePage({
  projectId,
  onOpenHelpArticle,
}: {
  projectId: number;
  /** Admins only: opens a help article (e.g. one started from an unanswered question). */
  onOpenHelpArticle?: (articleId: number) => void;
}) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [qasExpanded, setQasExpanded] = useKeptState('knowledge.open', false);
  const [qas, setQas] = useState<QA[]>([]);
  const tour = useTour('knowledge', project != null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<number | 'new' | null>(null);
  const [question, setQuestion] = useState('');
  const [alts, setAlts] = useState('');
  const [answer, setAnswer] = useState('');
  const [audience, setAudience] = useState<Audience>('everyone');
  const [qaFilter, setQaFilter] = useKeptState<'all' | 'unhelpful' | 'stale'>('knowledge.filter', 'all');
  const [confirmDel, setConfirmDel] = useState<{ kind: 'qa'; qa: QA } | { kind: 'doc'; doc: Doc } | null>(null);
  const [pageBusy, setPageBusy] = useState<string | null>(null);

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkItems, setBulkItems] = useState<ParsedQA[]>([]);
  const [bulkSaving, setBulkSaving] = useState(false);

  const [testQuestion, setTestQuestion] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  const [uploading, setUploading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [addingUrl, setAddingUrl] = useState(false);
  const [wholeSite, setWholeSite] = useState(true);
  const [openSites, setOpenSites] = useState<Set<number>>(new Set());
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await Promise.all([
        api(`/api/projects/${projectId}`),
        api('/api/knowledge/qa'),
        api('/api/knowledge/docs'),
      ]);
      if (res.some((r) => !r.ok)) throw new Error('load');
      const [p, q, d] = await Promise.all(res.map((r) => r.json()));
      setProject(p);
      // Keep what's on screen if the server sent something unexpected.
      if (Array.isArray(q)) setQas(q);
      if (Array.isArray(d)) setDocs(d);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while documents are being processed or Q&As are being indexed: every 3s at first,
  // every 15s after 2 minutes, and not after 35 (the server gives up on a job by then).
  const busy = docs.some(siteBusy) || qas.some((q) => !q.indexed);
  useEffect(() => {
    if (!busy) return;
    const since = Date.now();
    let tick = 0;
    const t = setInterval(() => {
      const age = Date.now() - since;
      tick += 1;
      if (age > 35 * 60_000) return clearInterval(t);
      if (age > 2 * 60_000 && tick % 5 !== 0) return;
      void load();
    }, 3000);
    return () => clearInterval(t);
  }, [busy, load]);

  const openEditor = (qa: QA | null, prefillQuestion = '') => {
    setBulkOpen(false);
    setEditingId(qa ? qa.id : 'new');
    setQuestion(qa?.question ?? prefillQuestion);
    setAlts(qa?.alt_questions.join('\n') ?? '');
    setAnswer(qa?.answer ?? '');
    setAudience(qa?.audience ?? 'everyone');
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
      audience,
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

  const deleteQa = (qa: QA) => setConfirmDel({ kind: 'qa', qa });

  const doDeleteQa = async (qa: QA) => {
    setError(null);
    try {
      const res = await api(`/api/knowledge/qa/${qa.id}`, { method: 'DELETE' });
      if (!res.ok) setError(await errorText(res));
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    }
    await load();
  };

  const upload = async (file: File) => {
    setError(null);
    setUploading(true);
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await api('/api/knowledge/docs', { method: 'POST', body: form });
      if (!res.ok) setError(await errorText(res));
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
    await load();
  };

  const toggleSite = (id: number) =>
    setOpenSites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const deleteDoc = (doc: Doc) => setConfirmDel({ kind: 'doc', doc });

  const docName = (doc: Doc) =>
    doc.whole_site && doc.source_url ? doc.source_url.replace(/^https?:\/\//, '') : doc.filename;

  /** Untick a page of a whole-site link (the bot forgets it, re-syncs skip it), or tick it back. */
  const setPage = async (doc: Doc, url: string, include: boolean) => {
    setError(null);
    setPageBusy(url);
    try {
      const res = await api(`/api/knowledge/docs/${doc.id}/pages`, {
        method: 'POST',
        ...jsonBody({ url, include }),
      });
      if (!res.ok) setError(await errorText(res));
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setPageBusy(null);
    }
    await load();
  };

  const doDeleteDoc = async (doc: Doc) => {
    setError(null);
    try {
      const res = await api(`/api/knowledge/docs/${doc.id}`, { method: 'DELETE' });
      if (!res.ok) setError(await errorText(res));
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    }
    await load();
  };

  const addUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setError(null);
    setAddingUrl(true);
    let res: Response;
    try {
      res = await api('/api/knowledge/urls', {
        method: 'POST',
        ...jsonBody({ url: urlInput.trim(), whole_site: wholeSite }),
      });
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
      return;
    } finally {
      setAddingUrl(false);
    }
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

  const runTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testQuestion.trim()) return;
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const res = await api('/api/knowledge/test', { method: 'POST', ...jsonBody({ question: testQuestion }) });
      if (res.ok) setTestResult(await res.json());
      else setError(await errorText(res));
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setTesting(false);
    }
  };

  const testCard = (
    <form onSubmit={runTest} className={card} data-tour="test">
      <div className="text-[15px] font-semibold tracking-[-0.015em] text-white">Test the bot</div>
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
          <div className="bg-[#141416] border border-white/[0.06] rounded-xl p-3 text-sm text-white">
            {testResult.text ? <FormattedText text={testResult.text} /> : <span className="text-zinc-500">(no reply)</span>}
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
    <div className="space-y-4">
      <PageTour steps={KNOWLEDGE_TOUR} open={tour.open} onClose={tour.close} />
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="page-title text-white">
          Knowledge <span className="text-zinc-500 font-normal">· {project?.name}</span>
        </h2>
        <TourButton onClick={tour.start} />
      </div>

      {project && !project.ai_enabled && (
        <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-900/50 p-2.5 rounded-lg">
          The bot is off for this project. Turn on “Enable AI Setter” in Settings to let it reply.
        </div>
      )}
      {loadFailed && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg flex justify-between gap-3">
          <span>Couldn't load your knowledge. What you see may be out of date.</span>
          <button onClick={() => void load()} className="font-medium underline underline-offset-2">
            Try again
          </button>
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
      <section className={card} data-tour="qa">
        <div className="flex items-center justify-between gap-2">
          {qas.length > 0 ? (
            <button
              type="button"
              onClick={() => setQasExpanded((v) => !v)}
              aria-expanded={qasExpanded}
              className="flex items-center gap-1.5 text-[15px] font-semibold tracking-[-0.015em] text-white min-w-0 text-left group"
            >
              <span className="truncate"><span className="sm:hidden">Q&amp;A</span><span className="hidden sm:inline">Questions &amp; answers</span> ({qas.length})</span>
              <span className="w-6 h-6 rounded-full bg-white/[0.06] group-hover:bg-white/[0.12] flex items-center justify-center shrink-0 transition-colors">
                <ChevronDown
                  className={`w-3.5 h-3.5 text-zinc-300 transition-transform duration-200 ${qasExpanded ? 'rotate-180' : ''}`}
                />
              </span>
            </button>
          ) : (
            <div className="text-[15px] font-semibold tracking-[-0.015em] text-white min-w-0 truncate"><span className="sm:hidden">Q&amp;A</span><span className="hidden sm:inline">Questions &amp; answers</span> ({qas.length})</div>
          )}
          {editingId === null && !bulkOpen && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                aria-label="Templates"
                title="Templates"
                onClick={() => setTemplatesOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 text-xs min-w-[36px] min-h-[36px] px-2.5 sm:px-3 py-1.5 apple-press rounded-full bg-white/[0.06] hover:bg-white/[0.11] text-zinc-100"
              >
                <LayoutTemplate className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Templates</span>
              </button>
              <button
                type="button"
                aria-label="Bulk paste"
                title="Bulk paste"
                onClick={() => openBulk()}
                className="inline-flex items-center justify-center gap-1.5 text-xs min-w-[36px] min-h-[36px] px-2.5 sm:px-3 py-1.5 apple-press rounded-full bg-white/[0.06] hover:bg-white/[0.11] text-zinc-100"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Bulk paste</span>
              </button>
              <button
                type="button"
                aria-label="Add Q&A"
                title="Add Q&A"
                onClick={() => openEditor(null)}
                className="inline-flex items-center justify-center gap-1.5 text-xs min-w-[36px] min-h-[36px] px-2.5 sm:px-3 py-1.5 apple-press rounded-full bg-white/[0.06] hover:bg-white/[0.11] text-zinc-100"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Add Q&amp;A</span>
              </button>
            </div>
          )}
        </div>

        <Unfold open={bulkOpen}>
          <form onSubmit={saveBulk} className="space-y-3 border border-white/[0.06] rounded-xl p-3">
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
                  <div className="max-h-56 overflow-y-auto no-scrollbar relative divide-y divide-[#262629] border border-[#262629] rounded-lg bg-[#141416]">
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
                  <OverlayScrollbar />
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
                className="text-xs px-3 py-2 rounded-full text-zinc-300 hover:bg-white/[0.07]"
              >
                Cancel
              </button>
            </div>
          </form>
        </Unfold>

        <Unfold open={editingId !== null}>
          <form onSubmit={saveQa} className="space-y-2 border border-white/[0.06] rounded-xl p-3">
            <input value={question} onChange={(e) => setQuestion(e.target.value)} onPaste={handleQuestionPaste} placeholder="Question, e.g. What are your opening hours? (or paste multiple Q&As)" maxLength={500} required className={input} />
            <textarea value={alts} onChange={(e) => setAlts(e.target.value)} rows={3} placeholder={'Other ways people ask it (one per line), e.g.\nwhen are you open\naap kab khulte ho'} className={input} />
            <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} placeholder="Answer" maxLength={4000} required className={input} />
            <div className="space-y-1.5">
              <div className="text-[11px] text-zinc-400">Who can get this answer</div>
              <div role="radiogroup" aria-label="Who can get this answer" className="flex flex-wrap gap-1.5">
                {AUDIENCES.map((a) => (
                  <button
                    key={a.value}
                    type="button"
                    role="radio"
                    aria-checked={audience === a.value}
                    title={a.hint}
                    onClick={() => setAudience(a.value)}
                    className={`inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border transition-colors ${
                      audience === a.value
                        ? 'bg-white text-black border-white'
                        : 'bg-white/[0.04] text-zinc-300 border-white/[0.08] hover:bg-white/[0.09]'
                    }`}
                  >
                    {a.value === 'signed_in' && <Lock className="w-3 h-3" />}
                    {a.value === 'team' && <Users className="w-3 h-3" />}
                    {a.label}
                  </button>
                ))}
              </div>
              <div className="text-[11px] text-zinc-500">{AUDIENCES.find((a) => a.value === audience)?.hint}</div>
            </div>
            <div className="flex gap-2">
              <button className={primaryBtn}>Save</button>
              <button type="button" onClick={() => setEditingId(null)} className="text-xs px-3 py-2 rounded-full text-zinc-300 hover:bg-white/[0.07]">
                Cancel
              </button>
            </div>
          </form>
        </Unfold>

        {qas.length > 0 && (() => {
          const isOpen = qasExpanded || typeof editingId === 'number';
          const unhelpfulCount = qas.filter(isUnhelpful).length;
          const staleCount = qas.filter((q) => q.stale).length;
          const filter = (qaFilter === 'unhelpful' && unhelpfulCount === 0) || (qaFilter === 'stale' && staleCount === 0) ? 'all' : qaFilter;
          const shownQas =
            filter === 'unhelpful'
              ? qas.filter(isUnhelpful).sort((a, b) => unhappyShare(b) - unhappyShare(a))
              : filter === 'stale'
                ? qas.filter((q) => q.stale)
                : qas;
          return (
            <div
              aria-hidden={!isOpen}
              style={{ transitionTimingFunction: 'var(--fold)' }}
              className={`!mt-0 grid transition-[grid-template-rows,opacity,padding-top] duration-300 motion-reduce:transition-none ${
                isOpen ? 'grid-rows-[1fr] opacity-100 pt-3' : 'grid-rows-[0fr] opacity-0 pt-0 pointer-events-none'
              }`}
            >
              <div className="overflow-hidden min-h-0">
                {(unhelpfulCount > 0 || staleCount > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 pb-2">
                    {(
                      [
                        ['all', `All ${qas.length}`],
                        ['unhelpful', `Often unhelpful ${unhelpfulCount}`],
                        ['stale', `Not used lately ${staleCount}`],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={qaFilter === key}
                        onClick={() => setQaFilter(key)}
                        className={`text-[11px] px-2.5 py-1 rounded-full border transition-colors ${
                          qaFilter === key
                            ? 'bg-white text-black border-white'
                            : 'bg-white/[0.04] text-zinc-300 border-white/[0.08] hover:bg-white/[0.09]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                <div data-zoom-scroll className="qa-list lined max-h-[420px] overflow-y-auto no-scrollbar relative pr-1">
                  {shownQas.length === 0 && (
                    <div className="py-4 text-xs text-zinc-500">Nothing here right now.</div>
                  )}
                  <ListBlocks name="questions" items={shownQas} idOf={qaId} list={filter} row={(qa) => (
                    <div key={qa.id} className="py-2.5 flex gap-3 justify-between border-t border-[#262629]">
                      <div className="min-w-0">
                        <div className="text-sm text-white">{qa.question}</div>
                        {qa.alt_questions.length > 0 && (
                          <div className="text-[11px] text-zinc-500 truncate">also: {qa.alt_questions.join(' · ')}</div>
                        )}
                        <div className="text-xs text-zinc-300 mt-1 whitespace-pre-wrap">{qa.answer}</div>
                        {!qa.indexed && <div className="text-[11px] text-amber-400 mt-1">Indexing…</div>}
                        <QaStats qa={qa} />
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
                  )} />
                <OverlayScrollbar keep="knowledge.qa" />
                </div>
              </div>
            </div>
          );
        })()}
        {project === null && !loadFailed && <BoneRows count={3} lead="none" boxed={false} label="Loading knowledge" />}
        {(project !== null || loadFailed) && qas.length === 0 && editingId === null && !templatesOpen && (
          <EmptyState
            small
            icon={MessageCircleQuestion}
            title="No Q&As yet"
            text="Add the questions customers usually ask, and the chatbot answers them for you."
            action={{ label: 'Start from a template', onClick: () => setTemplatesOpen(true) }}
          />
        )}
      </section>

      <section className={card} data-tour="docs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <div className="text-[15px] font-semibold tracking-[-0.015em] text-white min-w-0 truncate">Documents &amp; URLs ({docs.length})</div>
            <InfoTip text="Upload PDF, Word (.docx), .txt/.md (up to 10 MB), or add a public URL. Use Update file or Sync now whenever you edit them." />
          </div>
          <label
            title="Upload file"
            aria-label="Upload file"
            className={`inline-flex items-center justify-center gap-1.5 text-xs min-w-[36px] min-h-[36px] px-2.5 sm:px-3 py-1.5 apple-press rounded-full bg-white/[0.06] hover:bg-white/[0.11] text-zinc-100 cursor-pointer shrink-0 ${uploading ? 'opacity-50 pointer-events-none' : ''}`}
          >
            {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">Upload</span>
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
          <div className="flex items-center gap-2">
            <input
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://yoursite.com/help"
              maxLength={1024}
              className={`${input} min-w-0 flex-1`}
            />
            <button
              disabled={addingUrl || !urlInput.trim()}
              aria-label="Add URL"
              title="Add URL"
              className={`${primaryBtn} shrink-0 inline-flex items-center justify-center min-w-[40px] px-3 sm:px-5`}
            >
              {addingUrl ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <Plus className="w-4 h-4 sm:hidden" />
                  <span className="hidden sm:inline">Add URL</span>
                </>
              )}
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <label className="flex items-center gap-2 text-[12px] text-zinc-300 cursor-pointer select-none w-fit">
              <input
                type="checkbox"
                checked={wholeSite}
                onChange={(e) => setWholeSite(e.target.checked)}
                className="accent-sky-500 w-3.5 h-3.5 shrink-0"
              />
              Include every page under this link (for help sites and docs)
            </label>
            <InfoTip text="Works on public HTML pages or .txt/.md files. Pages behind a login or 100% client-side JS can’t be read—upload a file or paste Q&As for those." />
          </div>
        </form>
        <div className="divide-y divide-[#262629]">
          {docs.map((d) => (
            <div key={d.id} className="py-2.5">
            <div className="flex items-center gap-3 justify-between">
              <div className="flex items-center gap-2.5 min-w-0">
                {d.source_url ? (
                  <Globe className="w-4 h-4 text-sky-400 shrink-0" />
                ) : (
                  <FileText className="w-4 h-4 text-zinc-500 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="text-sm text-white truncate">
                    {d.whole_site && d.source_url ? d.source_url.replace(/^https?:\/\//, '') : d.filename}
                  </div>
                  {d.source_url && !d.whole_site && (
                    <div className="text-[11px] text-zinc-500 truncate">{d.source_url}</div>
                  )}
                  {d.whole_site ? (
                    <SiteStatus doc={d} open={openSites.has(d.id)} onToggle={() => toggleSite(d.id)} />
                  ) : (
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
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {d.source_url ? (
                  <button
                    type="button"
                    aria-label={`Sync ${d.filename}`}
                    title="Sync latest changes from URL"
                    disabled={siteBusy(d)}
                    onClick={() => void syncDocNow(d)}
                    className="inline-flex items-center justify-center gap-1.5 text-xs min-w-[34px] min-h-[34px] px-2 sm:px-2.5 py-1.5 apple-press rounded-full bg-white/[0.06] hover:bg-white/[0.11] text-zinc-100 disabled:opacity-40"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${siteBusy(d) ? 'animate-spin' : ''}`} />
                    <span className="hidden sm:inline">Sync now</span>
                  </button>
                ) : (
                  <label
                    aria-label={`Update ${d.filename}`}
                    title="Upload a newer version of this file"
                    className="inline-flex items-center justify-center gap-1.5 text-xs min-w-[34px] min-h-[34px] px-2 sm:px-2.5 py-1.5 apple-press rounded-full bg-white/[0.06] hover:bg-white/[0.11] text-zinc-100 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Update file</span>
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
            {d.whole_site && openSites.has(d.id) && (
              <SitePages
                pages={d.pages ?? []}
                skipped={d.skipped_pages ?? []}
                ownUrl={d.source_url}
                busyUrl={pageBusy}
                onSet={(url, include) => void setPage(d, url, include)}
              />
            )}
            </div>
          ))}
        </div>
      </section>
          <div data-tour="unanswered">
            <UnansweredQuestions onAdded={load} onOpenHelpArticle={onOpenHelpArticle} />
          </div>
        </div>

        <div className="space-y-4">
          <div data-tour="rules">
            <BotRulesCard key={`rules-${projectId}`} />
          </div>
          {testCard}
          <div data-tour="batch">
            <BatchTestCard key={`batch-${projectId}`} />
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirmDel !== null}
        title={confirmDel?.kind === 'qa' ? 'Delete this Q&A?' : 'Remove this source?'}
        message={
          confirmDel?.kind === 'qa'
            ? `“${confirmDel.qa.question}” will be deleted. The bot stops using it right away.`
            : confirmDel?.kind === 'doc'
              ? `“${docName(confirmDel.doc)}”${
                  confirmDel.doc.whole_site && confirmDel.doc.pages?.length ? ` (all ${confirmDel.doc.pages.length + 1} pages)` : ''
                } will be removed from the bot’s knowledge.`
              : undefined
        }
        confirmLabel={confirmDel?.kind === 'qa' ? 'Delete' : 'Remove'}
        onCancel={() => setConfirmDel(null)}
        onConfirm={() => {
          const target = confirmDel;
          setConfirmDel(null);
          if (target?.kind === 'qa') void doDeleteQa(target.qa);
          else if (target?.kind === 'doc') void doDeleteDoc(target.doc);
        }}
      />
    </div>
  );
}

/** "Whole site · 27 pages · 92 sections · synced 14/12" with a Show pages toggle. */
function SiteStatus({ doc, open, onToggle }: { doc: Doc; open: boolean; onToggle: () => void }) {
  const pages = doc.pages ?? [];
  const total = pages.length + 1; // the link's own page too
  const reading = (doc.status === 'processing' ? 1 : 0) + pages.filter((p) => p.status === 'processing').length;
  const failed = (doc.status === 'failed' ? 1 : 0) + pages.filter((p) => p.status === 'failed').length;
  return (
    <div className="text-[11px] flex flex-wrap items-center gap-x-1.5">
      {reading > 0 ? (
        <span className="text-amber-400">
          {pages.length === 0 && doc.status === 'processing' ? 'Finding pages…' : `Reading pages… ${total - reading} of ${total}`}
        </span>
      ) : (
        <span className="text-emerald-400">
          Whole site · {total} {total === 1 ? 'page' : 'pages'} · {doc.chunk_count} sections
          {doc.last_synced_at_ms ? ` · synced ${new Date(doc.last_synced_at_ms).toLocaleDateString()}` : ''}
        </span>
      )}
      {failed > 0 && <span className="text-rose-400">· {failed} couldn’t be read</span>}
      {(doc.skipped_pages?.length ?? 0) > 0 && <span className="text-zinc-500">· {doc.skipped_pages?.length} left out</span>}
      {(pages.length > 0 || (doc.skipped_pages?.length ?? 0) > 0) && (
        <button type="button" onClick={onToggle} className="inline-flex items-center gap-0.5 text-sky-400 hover:text-sky-300">
          {open ? 'Hide pages' : 'Show pages'}
          <ChevronDown className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      )}
    </div>
  );
}

/** One Q&A's use and ratings over the last 90 days, plus who can get it. */
function QaStats({ qa }: { qa: QA }) {
  const uses = qa.uses ?? 0;
  const badges = [];
  if (qa.audience === 'signed_in')
    badges.push(
      <span key="a" className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-sky-950 border border-sky-900 text-sky-300">
        <Lock className="w-2.5 h-2.5" /> Signed-in customers
      </span>,
    );
  if (qa.audience === 'team')
    badges.push(
      <span key="a" className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-violet-950 border border-violet-900 text-violet-300">
        <Users className="w-2.5 h-2.5" /> Team only
      </span>,
    );
  if (isUnhelpful(qa))
    badges.push(
      <span key="u" className="px-1.5 py-px rounded bg-rose-950 border border-rose-900 text-rose-300">
        Often unhelpful · {Math.round(unhappyShare(qa) * 100)}% said not solved
      </span>,
    );
  if (qa.stale)
    badges.push(
      <span key="s" className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-white/[0.05] border border-white/[0.08] text-zinc-400">
        <Clock className="w-2.5 h-2.5" /> Not used in 90 days
      </span>,
    );
  return (
    <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[10.5px]">
      {badges}
      {uses > 0 ? (
        <span className="inline-flex items-center gap-2 text-zinc-500" title="Last 90 days">
          <span>
            Used {uses}× · last {new Date(qa.last_used_at_ms ?? 0).toLocaleDateString()}
          </span>
          {(qa.solved ?? 0) + (qa.not_solved ?? 0) > 0 && (
            <>
              <span className="inline-flex items-center gap-0.5 text-emerald-400/90" aria-label={`${qa.solved} said solved`}>
                <ThumbsUp className="w-3 h-3" /> {qa.solved}
              </span>
              <span className="inline-flex items-center gap-0.5 text-rose-400/90" aria-label={`${qa.not_solved} said not solved`}>
                <ThumbsDown className="w-3 h-3" /> {qa.not_solved}
              </span>
            </>
          )}
        </span>
      ) : (
        !qa.stale && <span className="text-zinc-600">Not used yet</span>
      )}
    </div>
  );
}

/** A whole site's pages. Untick one to leave it out (the bot forgets it, re-syncs skip it). */
function SitePages({
  pages,
  skipped,
  ownUrl,
  busyUrl,
  onSet,
}: {
  pages: SitePage[];
  skipped: string[];
  ownUrl: string | null;
  busyUrl: string | null;
  onSet: (url: string, include: boolean) => void;
}) {
  const box = (checked: boolean, url: string, label: string) => (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      title={checked ? 'Leave this page out' : 'Read this page again'}
      disabled={busyUrl !== null}
      onClick={() => onSet(url, !checked)}
      className={`w-4 h-4 shrink-0 rounded-[5px] border flex items-center justify-center disabled:opacity-50 ${
        checked ? 'bg-sky-500 border-sky-500 text-white' : 'border-zinc-600 hover:border-zinc-400'
      }`}
    >
      {busyUrl === url ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : checked && <Check className="w-3 h-3" strokeWidth={3} />}
    </button>
  );
  return (
    <div className="mt-2 ml-6 rounded-xl bg-white/[0.03] border border-white/[0.05]">
      <div className="px-3 pt-2 pb-1 text-[10.5px] text-zinc-500">
        Untick a page to leave it out. The bot forgets it, and syncing won’t add it back.
      </div>
      <div className="max-h-72 overflow-y-auto no-scrollbar relative divide-y divide-white/[0.04]">
        {pages.map((p) => (
          <div key={p.id} className="flex items-center gap-2.5 px-3 py-2 hover:bg-white/[0.04]">
            {p.url !== ownUrl && box(true, p.url, `Include ${p.title}`)}
            <a href={p.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1">
              <span className="block text-[12.5px] text-zinc-100 truncate">{p.title}</span>
              <span className="block text-[10.5px] text-zinc-500 truncate">{p.url.replace(/^https?:\/\//, '')}</span>
            </a>
            <span className="text-[10.5px] shrink-0">
              {p.status === 'processing' && <span className="text-amber-400">Reading…</span>}
              {p.status === 'ready' && <span className="text-zinc-400">{p.chunk_count} sections</span>}
              {p.status === 'failed' && (
                <span className="text-rose-400" title={p.error ?? ''}>
                  Couldn’t read
                </span>
              )}
            </span>
          </div>
        ))}
        {skipped.map((url) => (
          <div key={url} className="flex items-center gap-2.5 px-3 py-2 hover:bg-white/[0.04]">
            {box(false, url, `Include ${url}`)}
            <a href={url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1">
              <span className="block text-[12.5px] text-zinc-500 truncate line-through decoration-zinc-600">
                {url.replace(/^https?:\/\//, '')}
              </span>
            </a>
            <span className="text-[10.5px] text-zinc-500 shrink-0">Left out</span>
          </div>
        ))}
      <OverlayScrollbar />
      </div>
    </div>
  );
}
