import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Edge, Node } from '@xyflow/react';
import { AlertTriangle, Check, ChevronDown, Clock, FastForward, Globe, Mail, MessageSquare, Pause, RotateCcw, Send, X } from 'lucide-react';
import { api } from '../api';
import { InstagramGlyph, TelegramGlyph, WhatsAppGlyph } from './brandIcons';
import { DarkSelect } from './DarkSelect';
import { CHAT_TRIGGERS, STEPS, stepName, type StepType } from './FlowSteps';
import OverlayScrollbar from './OverlayScrollbar';

/* The editor's side panels: "Test" (a pretend chat; nothing real happens) and "History". */

const CHANNEL_LABELS: Record<string, string> = {
  web: 'Website', whatsapp: 'WhatsApp', email: 'Email', instagram: 'Instagram', telegram: 'Telegram',
};
const CHANNEL_ICONS: Record<string, ReactNode> = {
  web: <Globe className="w-3.5 h-3.5" />,
  whatsapp: <WhatsAppGlyph className="w-3.5 h-3.5" />,
  telegram: <TelegramGlyph className="w-3.5 h-3.5" />,
  email: <Mail className="w-3.5 h-3.5" />,
  instagram: <InstagramGlyph className="w-3.5 h-3.5" />,
};

const PANEL =
  'fixed inset-x-1.5 bottom-1.5 z-40 h-[75dvh] rounded-xl border shadow-2xl apple-sheet-up flow-panel md:static md:inset-auto md:z-auto md:h-auto md:shadow-none md:w-96 shrink-0 bg-[#141416] border-[#262629] flex flex-col min-h-0';
const roundBtn =
  'w-8 h-8 shrink-0 inline-flex items-center justify-center rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.08]';

function PanelHead({ title, hint, onClose, children }: { title: string; hint: string; onClose: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-start gap-1 px-4 pt-3.5 pb-3 border-b border-white/[0.06] shrink-0">
      <div className="flex-1 min-w-0">
        <h3 className="text-sm font-semibold text-white">{title}</h3>
        <p className="text-[11px] text-zinc-500 mt-0.5">{hint}</p>
      </div>
      {children}
      <button type="button" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`} className={roundBtn}>
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

// --- Test ---------------------------------------------------------------------------------------

interface TestEvent {
  who: 'them' | 'bot' | 'step' | 'info' | 'problem';
  text: string;
  node_id: string;
  media?: string;
  links?: string[];
}
interface TestResult {
  events: TestEvent[];
  waiting: { kind: 'start' | 'ask' | 'choice' | 'suggest' | 'delay' | 'end'; options?: { id: string; title: string }[] };
  known: Record<string, unknown>;
}
type TestInput = { kind: 'text' | 'skip'; text: string };

/** Sends the dot from a card (null: a fresh run) through these cards. */
type PlayTrail = (from: string | null, stops: string[], onReach?: (index: number) => void) => Promise<boolean>;

const START_HINT: Record<string, string> = {
  comment: 'Write a comment…',
  ticket_raised: 'What is the ticket about?',
};

export function FlowTestPanel({
  nodes, edges, triggerType, keyword, onPlay, onHurry, onStop, onClose,
}: {
  nodes: Node[];
  edges: Edge[];
  triggerType: string;
  keyword: string;
  onPlay: PlayTrail;
  /** Don't wait for the dot: show the rest now. */
  onHurry: () => void;
  /** Clears the cards and lines lit up so far. */
  onStop: () => void;
  onClose: () => void;
}) {
  const trigger = nodes.find((n) => n.type === 'trigger');
  const picked = (trigger?.data.channels as string[]) || [];
  const channels = !CHAT_TRIGGERS.includes(triggerType) ? ['instagram'] : picked.length > 0 ? picked : ['web'];
  const [channel, setChannel] = useState(channels[0]);
  const [inputs, setInputs] = useState<TestInput[]>([]);
  const [result, setResult] = useState<TestResult | null>(null);
  const [seen, setSeen] = useState(0); // how much of the result the dot has got to
  const [pending, setPending] = useState(''); // what they just wrote, before the answer is here
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const seed = useRef(Date.now() % 1_000_000);
  const turn = useRef(0); // a restart ignores answers still on their way
  const logRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLInputElement | null>(null);

  const restart = useCallback(() => {
    turn.current += 1;
    seed.current = Date.now() % 1_000_000;
    setInputs([]);
    setResult(null);
    setSeen(0);
    setPending('');
    setText('');
    setError('');
    setBusy(false);
    onStop();
    boxRef.current?.focus();
  }, [onStop]);

  useEffect(() => onStop, [onStop]);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' });
  }, [seen, pending, busy, error]);

  /** The dot goes through the new steps, and each line of the chat shows as it gets there. */
  const follow = async (events: TestEvent[], before: TestEvent[]) => {
    const mine = turn.current;
    const from = before.filter((e) => e.node_id).at(-1)?.node_id ?? null;
    const stops: { node: string; upTo: number }[] = [];
    let start = before.length; // what comes before the first step, like their own message
    for (let i = before.length; i < events.length; i += 1) {
      const id = events[i].node_id;
      if (id && id !== stops.at(-1)?.node) stops.push({ node: id, upTo: i + 1 });
      else if (stops.length > 0) stops[stops.length - 1].upTo = i + 1;
      else start = i + 1;
    }
    setSeen(start);
    if (stops.length === 0) return;
    const arrived = await onPlay(from, stops.map((s) => s.node), (i) => {
      if (mine === turn.current) setSeen(stops[i].upTo);
    });
    if (arrived && mine === turn.current) setSeen(events.length);
  };

  const play = async (next: TestInput) => {
    if (busy) return;
    const all = [...inputs, next];
    const mine = turn.current;
    setBusy(true);
    setError('');
    setText('');
    setPending(next.kind === 'text' ? next.text : '');
    onHurry();
    try {
      const res = await api('/api/flows/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          graph: {
            nodes: nodes.map((n) => ({ id: n.id, type: n.type, data: n.data })),
            edges: edges.map((e) => ({ source: e.source, sourceHandle: e.sourceHandle ?? null, target: e.target })),
          },
          trigger_type: triggerType,
          keyword,
          channel: channels.includes(channel) ? channel : channels[0],
          seed: seed.current,
          inputs: all,
          known: result?.known ?? {},
        }),
      });
      const data = await res.json().catch(() => null);
      if (mine !== turn.current) return;
      if (!res.ok) {
        setError(typeof data?.detail === 'string' ? data.detail : "The test couldn't run. Try again.");
        setText(next.text);
        return;
      }
      setInputs(all);
      setResult(data as TestResult);
      setPending('');
      void follow((data as TestResult).events, result?.events ?? []);
    } catch {
      if (mine === turn.current) {
        setError('No connection. Try again.');
        setText(next.text);
      }
    } finally {
      if (mine === turn.current) {
        setBusy(false);
        setPending('');
        window.setTimeout(() => boxRef.current?.focus(), 0);
      }
    }
  };

  const moving = Boolean(result && seen < result.events.length);
  const waiting = result?.waiting.kind ?? 'start';
  const firstWord = keyword.split(',')[0]?.trim();
  const sample = waiting === 'start' && firstWord && firstWord !== '*' ? firstWord : '';
  const chip =
    'apple-press px-3 py-1.5 rounded-full text-xs font-medium border border-white/[0.12] text-zinc-200 hover:bg-white/[0.06] inline-flex items-center gap-1.5 disabled:opacity-50';

  return (
    <div className={PANEL} data-flow-panel role="region" aria-label="Test" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <PanelHead title="Test" hint="A pretend chat. Nothing is sent or saved." onClose={onClose}>
        <button type="button" onClick={restart} aria-label="Start the test again" title="Start again" className={roundBtn}>
          <RotateCcw className="w-4 h-4" />
        </button>
      </PanelHead>

      <div ref={logRef} onClick={onHurry} className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 py-3 space-y-2">
        <OverlayScrollbar />
        {!result && !busy && !pending && (
          <div className="py-6 text-center">
            <MessageSquare className="w-6 h-6 text-zinc-600 mx-auto" />
            <p className="text-sm text-zinc-200 mt-2">Write as if you were a customer</p>
            <p className="text-xs text-zinc-500 mt-1">You see each step it takes. It uses the cards as they are now, saved or not.</p>
          </div>
        )}
        {result?.events.slice(0, seen).map((e, i) => {
          if (e.who === 'them')
            return (
              <div key={i} className="ml-10 flex justify-end">
                <span className="send-blue rounded-2xl rounded-br-md px-3 py-2 text-sm whitespace-pre-wrap break-words min-w-0">{e.text}</span>
              </div>
            );
          if (e.who === 'bot')
            return (
              <div key={i} className="flow-say mr-10">
                <div className="inline-block max-w-full bg-white/[0.08] text-zinc-100 rounded-2xl rounded-bl-md px-3 py-2 text-sm whitespace-pre-wrap break-words">
                  {e.text}
                  {e.media && <span className="block text-xs text-zinc-400">📎 Picture or file</span>}
                  {(e.links ?? []).map((l, n) => (
                    <span key={n} className="block mt-1 text-xs font-medium text-sky-300">↗ {l}</span>
                  ))}
                </div>
              </div>
            );
          const problem = e.who === 'problem';
          const node = nodes.find((n) => n.id === e.node_id);
          return (
            <div key={i} className={`flow-say flex items-start gap-2 text-xs ${problem ? 'text-amber-400' : 'text-zinc-400'}`}>
              {problem ? <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" /> : <span className="w-1.5 h-1.5 mt-[5px] mx-1 rounded-full bg-zinc-500 shrink-0" />}
              <span className="min-w-0 break-words">
                {node && e.who !== 'info' && <span className="font-medium text-zinc-300">{stepName(node.type, node.data)}: </span>}
                {e.text}
              </span>
            </div>
          );
        })}
        {pending && (
          <div className="flow-say ml-10 flex justify-end">
            <span className="send-blue rounded-2xl rounded-br-md px-3 py-2 text-sm whitespace-pre-wrap break-words min-w-0">{pending}</span>
          </div>
        )}
        {busy && <p className="text-xs text-zinc-500" role="status">Working it out…</p>}
        {error && <p className="text-xs text-rose-400" role="alert">{error}</p>}
      </div>

      <div className="shrink-0 border-t border-white/[0.06] p-3 space-y-2">
        {/* While the dot is on its way these wait for it; typing or a click on the chat does not. */}
        <div className={`flex flex-wrap items-center gap-1.5 empty:hidden ${moving ? 'invisible' : result ? 'flow-say' : ''}`}>
          {(result?.waiting.options ?? []).map((o) => (
            <button key={o.id} type="button" disabled={busy} onClick={() => void play({ kind: 'text', text: o.title })} className={chip}>
              {o.title}
            </button>
          ))}
          {waiting === 'delay' && (
            <button type="button" disabled={busy} onClick={() => void play({ kind: 'skip', text: '' })} className={chip}>
              <FastForward className="w-3.5 h-3.5" /> Skip the wait
            </button>
          )}
          {waiting === 'ask' && (
            <button type="button" disabled={busy} onClick={() => void play({ kind: 'skip', text: '' })} className={chip}>
              <FastForward className="w-3.5 h-3.5" /> They don't answer
            </button>
          )}
          {sample && (
            <button type="button" disabled={busy} onClick={() => void play({ kind: 'text', text: sample })} className={chip}>
              Try “{sample}”
            </button>
          )}
          {waiting === 'end' && (
            <button type="button" onClick={restart} className={chip}>
              <RotateCcw className="w-3.5 h-3.5" /> Test again
            </button>
          )}
        </div>
        {waiting !== 'end' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) void play({ kind: 'text', text: text.trim() });
            }}
            className="flex items-center gap-2"
          >
            <input
              ref={boxRef}
              value={text}
              maxLength={2000}
              onChange={(e) => setText(e.target.value)}
              placeholder={(waiting === 'start' && START_HINT[triggerType]) || 'Write a message…'}
              aria-label="Message as the customer"
              className="flex-1 min-w-0 bg-[#1c1c1f] border border-[#262629] rounded-full px-3.5 py-2 text-base md:text-sm text-white"
            />
            <button type="submit" disabled={busy || !text.trim()} aria-label="Send in the test" className="send-blue w-9 h-9 shrink-0 rounded-full inline-flex items-center justify-center disabled:opacity-40">
              <Send className="w-4 h-4" />
            </button>
          </form>
        )}
        {channels.length > 1 && inputs.length === 0 && (
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            As if on
            <DarkSelect
              ariaLabel="Test channel"
              value={channels.includes(channel) ? channel : channels[0]}
              onChange={setChannel}
              options={channels.map((c) => ({ value: c, label: CHANNEL_LABELS[c] ?? c, icon: CHANNEL_ICONS[c] }))}
            />
          </div>
        )}
      </div>
    </div>
  );
}

// --- History ------------------------------------------------------------------------------------

interface RunStep {
  id: number;
  node_id: string;
  kind: string;
  status: 'ok' | 'wait' | 'stop' | 'error';
  text: string;
  at_ms: number;
}
interface Run {
  subscriber_id: string;
  name: string;
  channel: string;
  started_at_ms: number;
  state: 'finished' | 'waiting' | 'no_reply' | 'stopped' | 'failed';
  steps: RunStep[];
}

const STATES: Record<Run['state'], { label: string; pill: string }> = {
  finished: { label: 'Finished', pill: 'bg-emerald-500/15 text-emerald-300' },
  waiting: { label: 'Waiting', pill: 'bg-sky-500/15 text-sky-300' },
  no_reply: { label: 'No reply', pill: 'bg-white/[0.06] text-zinc-300' },
  stopped: { label: 'Stopped', pill: 'bg-amber-500/15 text-amber-300' },
  failed: { label: 'Problem', pill: 'bg-rose-500/15 text-rose-300' },
};
const STEP_MARK: Record<RunStep['status'], ReactNode> = {
  ok: <Check className="w-3.5 h-3.5 text-emerald-400" />,
  wait: <Clock className="w-3.5 h-3.5 text-sky-400" />,
  stop: <Pause className="w-3.5 h-3.5 text-amber-400" />,
  error: <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />,
};
const when = (ms: number) =>
  new Date(ms).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const keyOf = (r: Run) => `${r.subscriber_id}|${r.started_at_ms}`;

export function FlowHistoryPanel({
  flowId, nodes, onPlay, onStop, onOpenChat, unsaved, onClose,
}: {
  flowId: number;
  nodes: Node[];
  onPlay: PlayTrail;
  onStop: () => void;
  onOpenChat: (subscriberId: string) => void;
  /** The cards have changes that leaving the editor would lose. */
  unsaved: boolean;
  onClose: () => void;
}) {
  const [problems, setProblems] = useState(false);
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => onStop, [onStop]);

  const load = useCallback(
    async (before: number | null) => {
      const q = new URLSearchParams();
      if (before) q.set('before', String(before));
      if (problems) q.set('problems', 'true');
      const res = await api(`/api/flows/${flowId}/history?${q}`);
      if (!res.ok) throw new Error('history');
      return (await res.json()) as { runs: Run[]; next: number | null };
    },
    [flowId, problems],
  );

  useEffect(() => {
    let cancelled = false;
    setRuns(null);
    setFailed(false);
    setOpen(null);
    onStop();
    load(null)
      .then((d) => {
        if (cancelled) return;
        setRuns(d.runs);
        setNext(d.next);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [load, onStop, round]);

  const more = () =>
    load(next)
      .then((d) => {
        setRuns((old) => {
          const have = new Set((old ?? []).map(keyOf));
          return [...(old ?? []), ...d.runs.filter((r) => !have.has(keyOf(r)))];
        });
        setNext(d.next);
      })
      .catch(() => setFailed(true));

  return (
    <div className={PANEL} data-flow-panel role="region" aria-label="History" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <PanelHead title="History" hint="Who it ran for, over the last 30 days." onClose={onClose}>
        <button type="button" onClick={() => setRound((n) => n + 1)} aria-label="Refresh history" title="Refresh" className={roundBtn}>
          <RotateCcw className="w-4 h-4" />
        </button>
      </PanelHead>
      <div role="group" aria-label="Show" className="flex gap-1.5 px-4 pt-3 shrink-0">
        {([[false, 'All'], [true, 'Stopped or problem']] as const).map(([value, label]) => (
          <button
            key={label}
            type="button"
            aria-pressed={problems === value}
            onClick={() => setProblems(value)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium border ${
              problems === value ? 'bg-white/[0.12] border-white/[0.12] text-white' : 'border-white/[0.08] text-zinc-400 hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-2 py-2">
        <OverlayScrollbar />
        {failed && <p className="px-2 py-4 text-xs text-rose-400" role="alert">Couldn't load the history. Try Refresh.</p>}
        {!failed && runs === null && <p className="px-2 py-4 text-xs text-zinc-500" role="status">Loading…</p>}
        {!failed && runs?.length === 0 && (
          <div className="py-10 text-center px-4">
            <Clock className="w-6 h-6 text-zinc-600 mx-auto" />
            <p className="text-sm text-zinc-200 mt-2">{problems ? 'Nothing went wrong' : 'No runs yet'}</p>
            {!problems && <p className="text-xs text-zinc-500 mt-1">Each person it runs for shows here, once it is published.</p>}
          </div>
        )}
        {runs?.map((r) => {
          const isOpen = open === keyOf(r);
          const state = STATES[r.state];
          return (
            <div key={keyOf(r)} className={`rounded-xl ${isOpen ? 'bg-white/[0.04]' : ''}`}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => {
                  setOpen(isOpen ? null : keyOf(r));
                  if (isOpen) onStop();
                  // Play the run back, from the card it started with. Cards deleted since are left out.
                  else void onPlay(null, r.steps.map((s) => s.node_id).filter((id, i, all) => id !== all[i - 1] && nodes.some((n) => n.id === id)));
                }}
                className="w-full flex items-center gap-2.5 px-2 py-2 rounded-xl text-left hover:bg-white/[0.06]"
              >
                <span className="w-7 h-7 shrink-0 rounded-full bg-white/[0.06] text-zinc-300 inline-flex items-center justify-center" title={CHANNEL_LABELS[r.channel]}>
                  {CHANNEL_ICONS[r.channel] ?? <MessageSquare className="w-3.5 h-3.5" />}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-white truncate">{r.name}</span>
                  <span className="block text-[11px] text-zinc-500">{when(r.started_at_ms)}</span>
                </span>
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0 ${state.pill}`}>{state.label}</span>
                <ChevronDown className={`w-3.5 h-3.5 text-zinc-500 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
              </button>
              {isOpen && (
                <div className="pl-4 pr-3 pb-3 pt-1 space-y-2">
                  {r.steps.map((s) => {
                    const node = nodes.find((n) => n.id === s.node_id);
                    const name = node ? stepName(node.type, node.data) : s.kind === 'end' ? '' : (STEPS[s.kind as StepType]?.name ?? 'Trigger');
                    return (
                      <div key={s.id} className="flex items-start gap-2 text-xs">
                        <span className="mt-px shrink-0">{STEP_MARK[s.status]}</span>
                        <span className="flex-1 min-w-0 break-words text-zinc-400">
                          {name && <span className="font-medium text-zinc-200">{name}: </span>}
                          {s.text}
                        </span>
                        <span className="text-[10px] text-zinc-500 shrink-0 tabular-nums">
                          {new Date(s.at_ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                        </span>
                      </div>
                    );
                  })}
                  {unsaved ? (
                    <p className="text-xs text-zinc-500">Save your draft to open this chat from here.</p>
                  ) : (
                    <button type="button" onClick={() => onOpenChat(r.subscriber_id)} className="text-xs font-medium text-sky-300 hover:underline">
                      Open chat
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {!failed && next !== null && (
          <button type="button" onClick={() => void more()} className="w-full mt-1 py-2 rounded-xl text-xs text-zinc-300 hover:bg-white/[0.06]">
            Show more
          </button>
        )}
      </div>
    </div>
  );
}
