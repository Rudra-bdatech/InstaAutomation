import { useCallback, useEffect, useState } from 'react';
import { BookOpen, EyeOff, Loader2, Pencil, Sparkles, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { InfoTip } from './SettingsUi';

interface MissGroup {
  key: string;
  question: string;
  phrasings: string[];
  count: number;
  channels: string[];
  last_at_ms: number;
}

interface Draft {
  key: string;
  question: string;
  alts: string;
  answer: string;
  status: 'loading' | 'ready' | 'not_found' | 'no_ai' | 'error' | 'manual';
}

const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-4 sm:p-5 space-y-4';
const field =
  'w-full bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-white/[0.2]';
const smallBtn =
  'inline-flex items-center gap-1 text-xs px-2.5 py-1.5 apple-press rounded-full bg-white/[0.06] hover:bg-white/[0.11] text-zinc-100';
const iconBtn = 'p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]';

const NOTES: Partial<Record<Draft['status'], string>> = {
  not_found: 'Your knowledge doesn’t cover this yet. Write the answer below and the bot will know it next time.',
  no_ai: 'Suggestions need a Gemini API key on the server. You can still write the answer below.',
  error: 'Couldn’t draft an answer right now (the AI may be busy). Try again, or write it below.',
};

/** The suggested answer (plain text, maybe with **bold** and "- " lists) as article HTML. */
function answerToHtml(text: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const inline = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  return text
    .trim()
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length && lines.every((l) => /^[-•*]\s+/.test(l))) {
        return `<ul>${lines.map((l) => `<li><p>${inline(l.replace(/^[-•*]\s+/, ''))}</p></li>`).join('')}</ul>`;
      }
      return `<p>${lines.map(inline).join('<br>')}</p>`;
    })
    .join('');
}

/** A tidy article title from how a customer typed the question. */
function titleFrom(question: string): string {
  const t = question.trim().replace(/\s+/g, ' ').slice(0, 200);
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function uniqueAlts(question: string, candidates: string[]): string[] {
  const seen = new Set([question.trim().toLowerCase()]);
  const out: string[] = [];
  for (const c of candidates) {
    const t = c.trim();
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out;
}

export function UnansweredQuestions({
  onAdded,
  onOpenHelpArticle,
}: {
  onAdded: () => Promise<void>;
  /** Admins only: set when the Help Center is available, to start an article from a question. */
  onOpenHelpArticle?: (articleId: number) => void;
}) {
  const [groups, setGroups] = useState<MissGroup[]>([]);
  const [articleKey, setArticleKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api('/api/knowledge/misses/groups');
    if (res.ok) setGroups(await res.json());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groupAction = async (g: MissGroup, action: 'dismiss' | 'ignore') => {
    await api(`/api/knowledge/misses/groups/${action}`, { method: 'POST', ...jsonBody({ key: g.key }) });
    if (draft?.key === g.key) setDraft(null);
    setGroups((prev) => prev.filter((x) => x.key !== g.key));
  };

  const startDraft = async (g: MissGroup, suggest: boolean) => {
    setError(null);
    const base: Draft = {
      key: g.key,
      question: g.question,
      alts: uniqueAlts(g.question, g.phrasings).join('\n'),
      answer: '',
      status: suggest ? 'loading' : 'manual',
    };
    setDraft(base);
    if (!suggest) return;
    const res = await api('/api/knowledge/suggest', { method: 'POST', ...jsonBody({ question: g.question }) });
    const data = res.ok ? await res.json() : { status: 'error' };
    setDraft((current) => {
      if (!current || current.key !== g.key) return current;
      if (data.status !== 'ok') return { ...current, status: data.status in NOTES ? data.status : 'error' };
      return {
        ...current,
        answer: data.answer,
        alts: uniqueAlts(current.question, [...current.alts.split('\n'), ...(data.alternates ?? [])]).join('\n'),
        status: 'ready',
      };
    });
  };

  // A draft help article for the question. If the knowledge now covers it, the AI's answer
  // (from that knowledge only) fills it in; otherwise it starts empty for the team to write.
  const startArticle = async (g: MissGroup) => {
    if (!onOpenHelpArticle) return;
    setError(null);
    setArticleKey(g.key);
    try {
      const sug = await api('/api/knowledge/suggest', { method: 'POST', ...jsonBody({ question: g.question }) });
      const data = sug.ok ? await sug.json().catch(() => null) : null;
      if (data?.status === 'ok' && data.answer) {
        // Turn the one-customer answer into a general article (no amounts or details from this customer).
        const general = await api('/api/help/articles/from-answer', {
          method: 'POST',
          ...jsonBody({ question: g.question, answer: String(data.answer) }),
        });
        if (general.ok) {
          const article: { id: number } = await general.json();
          await groupAction(g, 'dismiss');
          onOpenHelpArticle(article.id);
          return;
        }
      }
      // Not covered by the knowledge (or the AI is busy): start it for the team to write.
      const created = await api('/api/help/articles', { method: 'POST', ...jsonBody({ title: titleFrom(g.question) }) });
      if (!created.ok) {
        const d = await created.json().catch(() => null);
        setError(typeof d?.detail === 'string' ? d.detail : 'Could not create the article.');
        return;
      }
      const article: { id: number } = await created.json();
      if (data?.status === 'ok' && data.answer) {
        await api(`/api/help/articles/${article.id}`, {
          method: 'PATCH',
          ...jsonBody({ body_html: answerToHtml(String(data.answer)) }),
        });
      }
      await groupAction(g, 'dismiss');
      onOpenHelpArticle(article.id);
    } finally {
      setArticleKey(null);
    }
  };

  const saveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    setError(null);
    const res = await api('/api/knowledge/qa', {
      method: 'POST',
      ...jsonBody({
        question: draft.question.trim(),
        alt_questions: draft.alts.split('\n').map((s) => s.trim()).filter(Boolean),
        answer: draft.answer.trim(),
      }),
    });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Could not add the Q&A');
      return;
    }
    const group = groups.find((g) => g.key === draft.key);
    setDraft(null);
    if (group) await groupAction(group, 'dismiss');
    await onAdded();
  };

  return (
    <section className={card}>
      <div className="flex items-center gap-1.5">
        <div className="text-[15px] font-semibold tracking-[-0.015em] text-white">Unanswered questions ({groups.length})</div>
        <InfoTip text="Questions the bot handed to your team, most-asked first. Answer them once and the bot knows them next time." />
      </div>
      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg">{error}</div>
      )}
      <div className="divide-y divide-[#262629]">
        {groups.map((g) => (
          <div key={g.key} className="py-2.5 space-y-2">
            <div className="flex flex-col 2xl:flex-row 2xl:items-start gap-2.5 2xl:gap-3 2xl:justify-between">
              <div className="min-w-0">
                <div className="text-sm text-white break-words">
                  {g.question}
                  {g.count > 1 && (
                    <span className="ml-2 align-middle text-[10px] font-medium px-1.5 py-px rounded bg-amber-950 border border-amber-900 text-amber-300">
                      asked {g.count}×
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-zinc-500">
                  {g.channels.map((c) => (c === 'web' ? 'Website' : 'Instagram')).join(' · ')} · last{' '}
                  {new Date(g.last_at_ms).toLocaleString()}
                </div>
                {g.phrasings.length > 1 && (
                  <div className="text-[11px] text-zinc-500 truncate" title={g.phrasings.join(' · ')}>
                    Also asked as: {g.phrasings.slice(1).join(' · ')}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5 w-full 2xl:w-auto shrink-0 2xl:justify-end">
                <button onClick={() => startDraft(g, true)} title="Suggest answer" className={`${smallBtn} flex-1 sm:flex-initial justify-center`}>
                  <Sparkles className="w-3.5 h-3.5 text-violet-300" />
                  <span className="sm:hidden">Suggest</span>
                  <span className="hidden sm:inline">Suggest answer</span>
                </button>
                <button onClick={() => startDraft(g, false)} title="Write answer" className={`${smallBtn} flex-1 sm:flex-initial justify-center`}>
                  <Pencil className="w-3.5 h-3.5" />
                  <span className="sm:hidden">Write</span>
                  <span className="hidden sm:inline">Write answer</span>
                </button>
                {onOpenHelpArticle && (
                  <button
                    onClick={() => void startArticle(g)}
                    disabled={articleKey !== null}
                    title="Start a help article for this question (opens it as a draft in the Help Center)"
                    className={`${smallBtn} flex-1 sm:flex-initial justify-center disabled:opacity-50`}
                  >
                    {articleKey === g.key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BookOpen className="w-3.5 h-3.5 text-sky-300" />}
                    <span className="sm:hidden">Article</span>
                    <span className="hidden sm:inline">{articleKey === g.key ? 'Starting…' : 'Help article'}</span>
                  </button>
                )}
                <button
                  onClick={() => groupAction(g, 'ignore')}
                  title="Not relevant: hide this question now and if it’s asked again"
                  aria-label="Mark as not relevant"
                  className={iconBtn}
                >
                  <EyeOff className="w-4 h-4" />
                </button>
                <button
                  onClick={() => groupAction(g, 'dismiss')}
                  title="Clear: remove from the list (it comes back if asked again)"
                  aria-label="Clear"
                  className={iconBtn}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {draft?.key === g.key && (
              <form onSubmit={saveDraft} className="space-y-2 border border-white/[0.06] rounded-xl p-3 bg-[#18181b]">
                {draft.status === 'loading' ? (
                  <div className="flex items-center gap-2 text-xs text-zinc-400 py-2">
                    <Loader2 className="w-4 h-4 animate-spin" /> Drafting an answer from your knowledge…
                  </div>
                ) : (
                  <>
                    {NOTES[draft.status] && <p className="text-[11px] text-amber-300">{NOTES[draft.status]}</p>}
                    {draft.status === 'ready' && (
                      <p className="text-[11px] text-violet-300">Drafted from your knowledge. Check it before adding.</p>
                    )}
                    <input
                      value={draft.question}
                      onChange={(e) => setDraft({ ...draft, question: e.target.value })}
                      maxLength={500}
                      required
                      aria-label="Question"
                      className={field}
                    />
                    <textarea
                      value={draft.alts}
                      onChange={(e) => setDraft({ ...draft, alts: e.target.value })}
                      rows={3}
                      placeholder="Other ways people ask it (one per line)"
                      aria-label="Other ways people ask it"
                      className={field}
                    />
                    <textarea
                      value={draft.answer}
                      onChange={(e) => setDraft({ ...draft, answer: e.target.value })}
                      rows={3}
                      maxLength={4000}
                      required
                      placeholder="Answer"
                      aria-label="Answer"
                      className={field}
                    />
                    <div className="flex gap-2">
                      <button
                        disabled={saving || !draft.answer.trim()}
                        className="inline-flex items-center gap-2 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm px-5 py-2 rounded-full disabled:opacity-40"
                      >
                        {saving && <Loader2 className="w-4 h-4 animate-spin" />} Add as Q&amp;A
                      </button>
                      <button type="button" onClick={() => setDraft(null)} className="text-xs px-3 py-2 rounded-full text-zinc-300 hover:bg-white/[0.07]">
                        Cancel
                      </button>
                    </div>
                  </>
                )}
              </form>
            )}
          </div>
        ))}
        {groups.length === 0 && <div className="py-4 text-xs text-zinc-500">Nothing to answer. Nice!</div>}
      </div>
    </section>
  );
}
