import { useMemo, useState } from 'react';
import { ArrowLeft, Download, Loader2, Sparkles, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import {
  KNOWLEDGE_TEMPLATES,
  buildKnowledgePrompt,
  templateToText,
  type KnowledgeTemplate,
} from '../data/knowledgeTemplates';
import OverlayScrollbar from './OverlayScrollbar';

const card = 'bg-[#1c1c1f] border border-[#262629] rounded-xl p-4 space-y-3';
const field =
  'w-full bg-[#141416] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder-zinc-600';

export function KnowledgeTemplates({
  projectName,
  existingQuestions,
  onClose,
  onAdded,
  onOpenBulkPaste,
}: {
  projectName: string;
  existingQuestions: string[];
  onClose: () => void;
  onAdded: () => Promise<void>;
  onOpenBulkPaste: () => void;
}) {
  const [template, setTemplate] = useState<KnowledgeTemplate | null>(null);
  const [aiMode, setAiMode] = useState(false);
  const [aiChecklist, setAiChecklist] = useState<KnowledgeTemplate | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  const aiPrompt = buildKnowledgePrompt(projectName, aiChecklist);

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(aiPrompt);
      setPromptCopied(true);
      setTimeout(() => setPromptCopied(false), 2000);
    } catch {
      window.prompt('Copy this prompt:', aiPrompt);
    }
  };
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
            {(template || aiMode) && (
              <button
                onClick={() => {
                  setTemplate(null);
                  setAiMode(false);
                }}
                aria-label="Back to templates"
                className="p-1 -ml-1 rounded-md text-zinc-400 hover:text-white hover:bg-[#262629]"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="text-sm font-medium text-white">
              {aiMode ? 'Generate with your AI' : template ? template.name : 'Start from a template'}
            </div>
          </div>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            {aiMode
              ? 'Your AI coding tool reads your website’s project and writes the whole knowledge file for you.'
              : template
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

      {aiMode ? (
        <div className="space-y-3">
          <ol className="text-xs text-zinc-300 space-y-1 list-decimal pl-4">
            <li>Open your website’s project in your editor with its AI agent (Claude Code, Cursor, Copilot, Antigravity…).</li>
            <li>Copy the prompt below and paste it to the AI. It reads your project and creates <code className="text-zinc-100">helpassist-knowledge.md</code>.</li>
            <li>Check the file, copy everything in it, then paste it here with Bulk paste.</li>
          </ol>
          <div>
            <div className="text-[11px] text-zinc-400 mb-1.5">Optional: a checklist of common questions for your kind of business</div>
            <div className="flex flex-wrap gap-1.5">
              {[null, ...KNOWLEDGE_TEMPLATES].map((t) => (
                <button
                  key={t?.id ?? 'none'}
                  onClick={() => setAiChecklist(t)}
                  className={`text-xs px-2.5 py-1 rounded-lg border ${
                    aiChecklist?.id === t?.id
                      ? 'bg-white text-[#0a0a0a] border-white font-medium'
                      : 'text-zinc-300 border-[#262629] hover:bg-[#262629]'
                  }`}
                >
                  {t ? t.name : 'None'}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-xs font-medium text-white">Prompt for your AI</span>
              <button onClick={copyPrompt} className="text-xs px-3 py-1.5 rounded-lg bg-white text-[#0a0a0a] font-semibold hover:bg-zinc-200">
                {promptCopied ? 'Copied!' : 'Copy prompt'}
              </button>
            </div>
            <pre className="bg-[#141416] border border-[#262629] rounded-lg p-3 text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap break-words max-h-72 overflow-y-auto no-scrollbar relative">
              {aiPrompt}
            <OverlayScrollbar as="span" />
            </pre>
          </div>
          <button
            onClick={onOpenBulkPaste}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg bg-[#262629] hover:bg-zinc-700 text-white border border-zinc-700"
          >
            I have the file: open Bulk paste
          </button>
        </div>
      ) : !template ? (
        <>
        <button
          onClick={() => setAiMode(true)}
          className="w-full text-left rounded-lg border border-violet-800/60 bg-violet-950/30 hover:bg-violet-950/50 p-3"
        >
          <div className="flex items-center gap-1.5 text-sm text-white font-medium">
            <Sparkles className="w-4 h-4 text-violet-300" /> Generate with your AI
            <span className="text-[10px] font-medium text-violet-300">Easiest</span>
          </div>
          <div className="text-[11px] text-zinc-400 mt-0.5">
            Have your website’s code or content? Your AI coding tool writes the whole knowledge file from it in a few minutes.
          </div>
        </button>
        <div className="text-[11px] text-zinc-500 pt-1">Or fill in a template yourself:</div>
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
        </>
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
