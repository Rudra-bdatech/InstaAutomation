import { useMemo, useState } from 'react';
import { ArrowLeft, Download, Loader2, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { KNOWLEDGE_TEMPLATES, templateToText, type KnowledgeTemplate } from '../data/knowledgeTemplates';

const card = 'bg-[#1c1c1f] border border-[#262629] rounded-xl p-4 space-y-3';
const field =
  'w-full bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-600';

export function KnowledgeTemplates({
  projectName,
  existingQuestions,
  onClose,
  onAdded,
}: {
  projectName: string;
  existingQuestions: string[];
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const [template, setTemplate] = useState<KnowledgeTemplate | null>(null);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<number | null>(null);

  const existing = useMemo(
    () => new Set(existingQuestions.map((q) => q.trim().toLowerCase())),
    [existingQuestions],
  );
  const filled = template
    ? template.questions.filter((q, i) => answers[i]?.trim() && !existing.has(q.question.toLowerCase()))
    : [];

  const pick = (t: KnowledgeTemplate) => {
    setTemplate(t);
    setAnswers({});
    setError(null);
    setAdded(null);
  };

  const download = () => {
    if (!template) return;
    const blob = new Blob([templateToText(template, answers)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `knowledge-template-${template.id}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const addFilled = async () => {
    if (!template || !filled.length) return;
    setSaving(true);
    setError(null);
    const items = template.questions
      .map((q, i) => ({ q, answer: answers[i]?.trim() ?? '' }))
      .filter(({ q, answer }) => answer && !existing.has(q.question.toLowerCase()))
      .map(({ q, answer }) => ({ question: q.question, alt_questions: q.alts, answer }));
    const res = await api('/api/knowledge/qa/bulk', { method: 'POST', ...jsonBody({ items }) });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Could not add the Q&As');
      return;
    }
    setAdded(items.length);
    setAnswers({});
    await onAdded();
  };

  return (
    <section className={card} aria-label="Knowledge templates">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {template && (
              <button onClick={() => setTemplate(null)} aria-label="Back to templates" className="p-1 -ml-1 rounded-md text-zinc-400 hover:text-white hover:bg-[#262629]">
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="text-sm font-medium text-white">
              {template ? template.name : 'Start from a template'}
            </div>
          </div>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            {template
              ? 'Answer the questions that apply to you. Only answered ones are added; skip the rest.'
              : `Pick the closest kind of business. You get the questions customers usually ask, ready for ${projectName}’s answers.`}
          </p>
        </div>
        <button onClick={onClose} aria-label="Close templates" className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-[#262629] shrink-0">
          <X className="w-4 h-4" />
        </button>
      </div>

      {added !== null && (
        <div className="text-xs text-emerald-300 bg-emerald-950/40 border border-emerald-900/50 p-2.5 rounded-lg">
          Added {added} Q&amp;A{added === 1 ? '' : 's'}. Try them in “Test the bot”.
        </div>
      )}
      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg">{error}</div>
      )}

      {!template ? (
        <div className="grid sm:grid-cols-2 gap-2">
          {KNOWLEDGE_TEMPLATES.map((t) => (
            <button
              key={t.id}
              onClick={() => pick(t)}
              className="text-left rounded-lg border border-[#262629] hover:border-zinc-500 hover:bg-[#232327] p-3"
            >
              <div className="text-sm text-white font-medium">{t.name}</div>
              <div className="text-[11px] text-zinc-400 mt-0.5">{t.description}</div>
              <div className="text-[11px] text-zinc-500 mt-1">{t.questions.length} questions</div>
            </button>
          ))}
        </div>
      ) : (
        <>
          <ol className="space-y-3">
            {template.questions.map((q, i) => {
              const already = existing.has(q.question.toLowerCase());
              return (
                <li key={q.question} className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm text-white">
                      {i + 1}. {q.question}
                    </span>
                    {already && <span className="text-[10px] text-emerald-400 shrink-0">Already added</span>}
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate" title={q.alts.join(' · ')}>
                    Also understands: {q.alts.join(' · ')}
                  </div>
                  {!already && (
                    <textarea
                      rows={2}
                      value={answers[i] ?? ''}
                      onChange={(e) => setAnswers((prev) => ({ ...prev, [i]: e.target.value }))}
                      placeholder={`Your answer. Example: ${q.example}`}
                      maxLength={4000}
                      aria-label={`Answer for: ${q.question}`}
                      className={field}
                    />
                  )}
                </li>
              );
            })}
          </ol>
          <div className="flex flex-wrap items-center gap-2 pt-1 sticky bottom-0 bg-[#1c1c1f] py-2">
            <button
              onClick={addFilled}
              disabled={!filled.length || saving}
              className="inline-flex items-center gap-2 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold text-sm px-4 py-2 rounded-lg disabled:opacity-40"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              {filled.length ? `Add ${filled.length} Q&A${filled.length === 1 ? '' : 's'}` : 'Answer at least one question'}
            </button>
            <button
              onClick={download}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700"
              title="Fill it in later or send it to a teammate, then paste it back with Bulk paste"
            >
              <Download className="w-3.5 h-3.5" /> Download as file
            </button>
            <span className="text-[11px] text-zinc-500">
              Fill offline or share with a teammate, then bring it back with Bulk paste.
            </span>
          </div>
        </>
      )}
    </section>
  );
}
