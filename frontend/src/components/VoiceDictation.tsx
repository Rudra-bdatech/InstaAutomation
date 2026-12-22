import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Sparkles, Square } from 'lucide-react';

import { api } from '../api';

/*
 * Talk instead of typing in the inbox reply box.
 * 1. While you talk, the browser's own speech-to-text (Chrome, Edge, Safari) types the words.
 * 2. On Done, only those words (never the recording) go to the server, where Gemini adds
 *    punctuation and capitals and drops "umm"/"uh". Strict: the server, and again this file,
 *    check that every other word is exactly what was heard; if not, the words stay as heard.
 * Nothing is ever sent by itself: the words land in the reply box to check and edit first.
 */

type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

function speechCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const FILLERS = new Set('um umm ummm uh uhh uhhh uhm er erm err hmm hmmm hm mm mmm ah ahh'.split(' '));

/** The real words, ignoring case, punctuation, apostrophes and filler sounds. */
function realWords(text: string): string {
  return (text.toLowerCase().replace(/['\u2019]/g, '').match(/[\p{L}\p{N}_]+/gu) ?? [])
    .filter((w) => !FILLERS.has(w))
    .join(' ');
}

/** True when the clean-up kept every real word exactly, in order (the server checks this too). */
export function sameWords(heard: string, cleaned: string): boolean {
  return realWords(heard) === realWords(cleaned);
}

const SILENCE_STOP_MS = 6000;
const BARS = 28;
const UNDO_MS = 30000;

/** Join spoken words onto what is already typed: a space between, a capital after a sentence. */
export function appendSpoken(current: string, spoken: string): string {
  const words = spoken.trim();
  if (!words) return current;
  const before = current.replace(/\s+$/, '');
  const newSentence = before === '' || /[.!?]$/.test(before);
  const text = newSentence ? words.charAt(0).toUpperCase() + words.slice(1) : words;
  return before === '' ? text : `${before} ${text}`;
}

const FALLBACK_NOTICE: Record<string, string> = {
  daily_limit: "AI clean-up has reached today's free limit, so your words were kept as heard.",
  busy: 'AI clean-up is busy right now, so your words were kept as heard.',
  rejected: 'AI clean-up wanted to change a word, so your words were kept exactly as heard.',
  too_fast: 'Too many voice notes in a minute, so your words were kept as heard.',
  failed: "Couldn't reach AI clean-up, so your words were kept as heard.",
};

type Session = {
  base: string; // the reply box before talking
  raw: string; // words the browser heard
  applied: string; // the reply box after the browser's words went in
};

type Meter = { ctx: AudioContext; stream: MediaStream; raf: number };

export function useDictation(text: string, setText: (t: string) => void) {
  const [supported] = useState(() => typeof window !== 'undefined' && speechCtor() !== null);
  const [listening, setListening] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [undoText, setUndoText] = useState<{ cleaned: string; raw: string } | null>(null);
  const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(0));
  const [seconds, setSeconds] = useState(0);
  const [metered, setMetered] = useState(false);

  const textRef = useRef(text);
  textRef.current = text;
  const setTextRef = useRef(setText);
  setTextRef.current = setText;

  const activeRef = useRef(false);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const cancelledRef = useRef(false);
  const finishingRef = useRef(false);
  const silenceRef = useRef<number | undefined>(undefined);
  const audioRef = useRef<Meter | null>(null);
  const tickRef = useRef<number | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);

  const releaseAudio = () => {
    const a = audioRef.current;
    audioRef.current = null;
    if (!a) return;
    cancelAnimationFrame(a.raf);
    a.stream.getTracks().forEach((t) => t.stop());
    void a.ctx.close().catch(() => undefined);
    setMetered(false);
  };

  const armSilence = () => {
    window.clearTimeout(silenceRef.current);
    if (!recRef.current) return;
    silenceRef.current = window.setTimeout(() => recRef.current?.stop(), SILENCE_STOP_MS);
  };

  const polish = async (session: Session) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setPolishing(true);
    let reason = 'failed';
    let cleaned: string | null = null;
    try {
      const res = await api('/api/inbox/voice/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: session.raw }),
        signal: controller.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as { text: string | null; reason: string };
        cleaned = data.text;
        reason = data.reason;
      }
    } catch {
      /* network trouble: keep the heard words */
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (!controller.signal.aborted) setPolishing(false);
    }
    if (controller.signal.aborted) return;

    if (cleaned && !sameWords(session.raw, cleaned)) {
      cleaned = null;
      reason = 'rejected';
    }
    if (cleaned) {
      // Only replace when the box still holds exactly what the mic put there (no edits since).
      if (textRef.current !== session.applied) return;
      const next = appendSpoken(session.base, cleaned);
      if (next === session.applied) return;
      setTextRef.current(next);
      setUndoText({ cleaned: next, raw: session.applied });
      return;
    }
    if (FALLBACK_NOTICE[reason]) setNotice(FALLBACK_NOTICE[reason]);
  };

  /** Listening is over: keep the words, then let Gemini clean them up. */
  const finish = async () => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    activeRef.current = false;
    window.clearTimeout(silenceRef.current);
    window.clearInterval(tickRef.current);
    recRef.current = null;
    setListening(false);
    setInterim('');
    setLevels(Array(BARS).fill(0));
    const session = sessionRef.current;
    sessionRef.current = null;
    releaseAudio();
    finishingRef.current = false;
    if (cancelledRef.current || !session || !session.raw) return;
    await polish(session);
  };

  // A live sound wave from the microphone's loudness. Optional: if it fails, the bars idle-animate.
  const startAudio = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!activeRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.7;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      let last = 0;
      const loop = (t: number) => {
        if (!audioRef.current) return;
        audioRef.current.raf = requestAnimationFrame(loop);
        if (t - last < 60) return;
        last = t;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const level = Math.min(1, Math.sqrt(sum / data.length) * 4.5);
        setLevels((prev) => [...prev.slice(1), level]);
      };
      audioRef.current = { ctx, stream, raf: requestAnimationFrame(loop) };
      setMetered(true);
    } catch {
      /* no meter: the bars fall back to a gentle idle wave */
    }
  };

  const start = useCallback(() => {
    const Ctor = speechCtor();
    if (activeRef.current || finishingRef.current || !Ctor) return;
    abortRef.current?.abort();
    abortRef.current = null;
    setPolishing(false);
    setError('');
    setNotice('');
    setUndoText(null);
    cancelledRef.current = false;
    activeRef.current = true;
    sessionRef.current = { base: textRef.current, raw: '', applied: textRef.current };

    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      armSilence();
      if (cancelledRef.current) return;
      let pending = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const said = (r[0]?.transcript ?? '').trim();
        if (r.isFinal) {
          const session = sessionRef.current;
          if (said && session) {
            session.raw = session.raw ? `${session.raw} ${said}` : said;
            const next = appendSpoken(textRef.current, said);
            session.applied = next;
            textRef.current = next;
            setTextRef.current(next);
          }
        } else {
          pending += `${said} `;
        }
      }
      setInterim(pending.trim());
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        setError('Allow the microphone for this site to talk instead of typing.');
      } else if (e.error === 'no-speech') {
        setError("Didn't hear anything. Click the mic and try again.");
      } else if (e.error === 'audio-capture') {
        setError('No microphone found.');
      }
      // 'network': the recording can still be cleaned up by Gemini, so no message.
    };
    rec.onend = () => void finish();
    recRef.current = rec;
    try {
      rec.start();
    } catch {
      recRef.current = null;
      activeRef.current = false;
      sessionRef.current = null;
      return;
    }
    armSilence();
    setListening(true);
    setSeconds(0);
    tickRef.current = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    void startAudio();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Stop and keep what was said (then the punctuation clean-up runs). */
  const stop = useCallback(() => {
    recRef.current?.stop();
  }, []);

  /** Stop and drop the words still being heard; also stops a clean-up in progress. */
  const cancel = useCallback(() => {
    cancelledRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    setPolishing(false);
    setUndoText(null);
    recRef.current?.abort();
  }, []);

  /** Put back the words exactly as the browser heard them. */
  const undo = useCallback(() => {
    setUndoText((u) => {
      if (u && textRef.current === u.cleaned) setTextRef.current(u.raw);
      return null;
    });
  }, []);

  useEffect(
    () => () => {
      cancelledRef.current = true;
      abortRef.current?.abort();
      recRef.current?.abort();
      window.clearTimeout(silenceRef.current);
      window.clearInterval(tickRef.current);
      releaseAudio();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(''), 5000);
    return () => window.clearTimeout(t);
  }, [error]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(''), 6000);
    return () => window.clearTimeout(t);
  }, [notice]);

  // The Undo offer goes away after a while, or as soon as the text is edited.
  useEffect(() => {
    if (!undoText) return;
    const t = window.setTimeout(() => setUndoText(null), UNDO_MS);
    return () => window.clearTimeout(t);
  }, [undoText]);
  useEffect(() => {
    if (undoText && text !== undoText.cleaned) setUndoText(null);
  }, [text, undoText]);

  return {
    supported,
    listening,
    polishing,
    interim,
    error,
    notice,
    canUndo: undoText !== null,
    levels,
    seconds,
    metered,
    start,
    stop,
    cancel,
    undo,
  };
}

/** Under the reply box after talking: "Cleaning up…" shimmer, then "Cleaned up by AI · Undo". */
export function DictationStatus({
  polishing,
  canUndo,
  notice,
  error,
  onUndo,
}: {
  polishing: boolean;
  canUndo: boolean;
  notice: string;
  error: string;
  onUndo: () => void;
}) {
  if (polishing) {
    return (
      <div role="status" aria-live="polite" className="ha-mic-bar-in mt-1.5 flex items-center gap-2 text-[12px]">
        <style>{STYLE}</style>
        <Sparkles className="w-3.5 h-3.5 text-violet-300 ha-mic-spark" aria-hidden />
        <span className="ha-mic-shimmer font-medium">Adding punctuation…</span>
      </div>
    );
  }
  if (canUndo) {
    return (
      <div role="status" aria-live="polite" className="ha-mic-bar-in mt-1.5 flex items-center gap-2 text-[12px] text-zinc-400">
        <style>{STYLE}</style>
        <Sparkles className="w-3.5 h-3.5 text-violet-300" aria-hidden />
        <span>Punctuated by AI</span>
        <span aria-hidden className="text-zinc-600">·</span>
        <button type="button" onClick={onUndo} className="text-zinc-300 underline underline-offset-2 hover:text-white">
          Undo
        </button>
      </div>
    );
  }
  if (error) return <p className="ha-mic-bar-in mt-1.5 text-[12px] text-rose-300">{error}</p>;
  if (notice) return <p className="ha-mic-bar-in mt-1.5 text-[12px] text-amber-200/80">{notice}</p>;
  return null;
}

const STYLE = `
@keyframes ha-mic-ring { 0% { transform: scale(1); opacity: .55 } 100% { transform: scale(2.1); opacity: 0 } }
@keyframes ha-mic-idle { 0%,100% { transform: scaleY(.25) } 50% { transform: scaleY(.9) } }
@keyframes ha-mic-bar-in { from { opacity: 0; transform: translateY(6px) scale(.98) } to { opacity: 1; transform: none } }
@keyframes ha-mic-dot { 0%,100% { opacity: 1 } 50% { opacity: .35 } }
.ha-mic-ring { animation: ha-mic-ring 1.6s cubic-bezier(.2,.6,.3,1) infinite }
.ha-mic-ring-2 { animation-delay: .8s }
.ha-mic-bar-in { animation: ha-mic-bar-in .28s cubic-bezier(.2,.8,.2,1) both }
.ha-mic-dot { animation: ha-mic-dot 1.2s ease-in-out infinite }
.ha-mic-idle { animation: ha-mic-idle 1.1s ease-in-out infinite }
@keyframes ha-mic-shimmer { from { background-position: 200% 0 } to { background-position: -200% 0 } }
@keyframes ha-mic-spark { 0%,100% { transform: scale(1) rotate(0); opacity: .8 } 50% { transform: scale(1.18) rotate(12deg); opacity: 1 } }
.ha-mic-shimmer { background: linear-gradient(90deg, #a1a1aa 0%, #a1a1aa 35%, #f5f3ff 50%, #a1a1aa 65%, #a1a1aa 100%); background-size: 200% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: ha-mic-shimmer 1.6s linear infinite }
.ha-mic-spark { animation: ha-mic-spark 1.2s ease-in-out infinite }
@media (prefers-reduced-motion: reduce) {
  .ha-mic-ring, .ha-mic-idle, .ha-mic-bar-in, .ha-mic-dot, .ha-mic-shimmer, .ha-mic-spark { animation: none }
  .ha-mic-shimmer { color: #d4d4d8 }
}
`;

/** The mic button for the reply toolbar: grey when idle, red with pulsing rings while listening. */
export function MicButton({
  listening,
  onToggle,
  disabled = false,
}: {
  listening: boolean;
  onToggle: () => void;
  disabled?: boolean;
}) {
  const label = listening ? 'Stop voice typing' : 'Voice typing: talk and it becomes text';
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={listening || undefined}
      disabled={disabled}
      onClick={onToggle}
      className={`group relative apple-press h-8 w-8 rounded-full inline-flex items-center justify-center shrink-0 transition-colors duration-200 disabled:opacity-40 disabled:cursor-not-allowed ${
        listening ? 'bg-rose-500 text-white shadow-[0_0_18px_rgba(244,63,94,0.45)]' : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
      }`}
    >
      <style>{STYLE}</style>
      {listening && (
        <>
          <span aria-hidden className="ha-mic-ring absolute inset-0 rounded-full bg-rose-500/60" />
          <span aria-hidden className="ha-mic-ring ha-mic-ring-2 absolute inset-0 rounded-full bg-rose-500/60" />
        </>
      )}
      <span className="relative">{listening ? <Square className="w-3 h-3 fill-current" /> : <Mic className="w-4 h-4" />}</span>
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full mb-2 right-0 whitespace-nowrap rounded-lg bg-zinc-800 px-2 py-1 text-[11px] text-zinc-100 opacity-0 group-hover:opacity-100 transition-opacity z-50"
      >
        {listening ? 'Stop' : 'Voice typing'}
      </span>
    </button>
  );
}

/** Shown above the toolbar while listening: live sound wave, the words being heard, time. */
export function ListeningBar({
  interim,
  levels,
  seconds,
  live,
  placeholder = 'Listening… start talking',
  onStop,
  onCancel,
}: {
  interim: string;
  levels: number[];
  seconds: number;
  /** True when the wave follows the real microphone; false shows a gentle idle wave. */
  live: boolean;
  placeholder?: string;
  onStop: () => void;
  onCancel: () => void;
}) {
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <div
      role="status"
      aria-live="polite"
      className="ha-mic-bar-in mt-1.5 mb-1 flex items-center gap-3 rounded-2xl border border-rose-500/25 bg-rose-500/[0.07] px-3 py-2"
    >
      <style>{STYLE}</style>
      <span className="ha-mic-dot w-2 h-2 rounded-full bg-rose-500 shrink-0" />
      <div className="flex items-center gap-[2px] h-6 shrink-0" aria-hidden>
        {levels.map((l, i) => (
          <span
            key={i}
            className={`w-[3px] h-6 rounded-full bg-rose-400 origin-center transition-transform duration-100 ${live ? '' : 'ha-mic-idle'}`}
            style={
              live
                ? { transform: `scaleY(${Math.max(0.12, l)})`, opacity: 0.45 + l * 0.55 }
                : { animationDelay: `${(i % 7) * 0.12}s`, opacity: 0.6 }
            }
          />
        ))}
      </div>
      <p className="flex-1 min-w-0 truncate text-[13px] italic text-zinc-400">
        {interim || placeholder}
      </p>
      <span className="text-[11px] tabular-nums text-rose-300/80 shrink-0">{time}</span>
      <button
        type="button"
        onClick={onCancel}
        className="hidden sm:inline text-[11px] text-zinc-500 hover:text-zinc-200 shrink-0"
        title="Esc"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={onStop}
        className="apple-press text-[12px] font-medium px-2.5 py-1 rounded-full bg-rose-500 text-white hover:bg-rose-400 shrink-0"
      >
        Done
      </button>
    </div>
  );
}
