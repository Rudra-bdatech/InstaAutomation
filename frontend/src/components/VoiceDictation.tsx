import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Mic, Sparkles, X } from 'lucide-react';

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
  onaudiostart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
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

const SILENCE_STOP_MS = 12000; // the same as in the visitors' chat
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

type Meter = { ctx: AudioContext; stream: MediaStream };

/** What the sound wave draws from. A ref, so the page isn't redrawn with every bar. */
type Sound = {
  analyser: AnalyserNode | null;
  began: number; // 0 until the microphone is allowed
  talking: boolean;
  heardUntil: number;
};
const SILENT: Sound = { analyser: null, began: 0, talking: false, heardUntil: 0 };

/** Phones lend the microphone to one listener only, so there the wave follows the words instead. */
const touchOnly = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches;

export function useDictation(text: string, setText: (t: string) => void) {
  const [supported] = useState(() => typeof window !== 'undefined' && speechCtor() !== null);
  const [listening, setListening] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [undoText, setUndoText] = useState<{ cleaned: string; raw: string } | null>(null);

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
  const soundRef = useRef<Sound>({ ...SILENT });
  const abortRef = useRef<AbortController | null>(null);

  const releaseAudio = () => {
    const a = audioRef.current;
    audioRef.current = null;
    if (!a) return;
    a.stream.getTracks().forEach((t) => t.stop());
    void a.ctx.close().catch(() => undefined);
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
    soundRef.current = { ...SILENT };
    recRef.current = null;
    setListening(false);
    setInterim('');
    const session = sessionRef.current;
    sessionRef.current = null;
    releaseAudio();
    finishingRef.current = false;
    if (cancelledRef.current || !session || !session.raw) return;
    await polish(session);
  };

  // The microphone's loudness, for the wave. Optional: without it the wave moves with the words.
  const startAudio = async () => {
    if (touchOnly() || audioRef.current) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!activeRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      audioRef.current = { ctx, stream };
      soundRef.current.analyser = analyser;
    } catch {
      /* no meter: the wave moves with the words */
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
      soundRef.current.heardUntil = performance.now() + 500;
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
    rec.onaudiostart = () => {
      // The microphone is allowed: the time starts now.
      if (recRef.current !== rec || soundRef.current.began) return;
      soundRef.current.began = Date.now();
      armSilence();
      void startAudio();
    };
    rec.onspeechstart = () => {
      soundRef.current.talking = true;
    };
    rec.onspeechend = () => {
      soundRef.current.talking = false;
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
    setListening(true);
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

  /** The cross: stop, and put the reply box back as it was before talking. */
  const discard = useCallback(() => {
    const session = sessionRef.current;
    if (session && textRef.current === session.applied && session.applied !== session.base) {
      setTextRef.current(session.base);
    }
    cancel();
  }, [cancel]);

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
    sound: soundRef,
    start,
    stop,
    cancel,
    discard,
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
@keyframes ha-mic-bar-in { from { opacity: 0; transform: translateY(6px) scale(.98) } to { opacity: 1; transform: none } }
@keyframes ha-mic-open { from { opacity: 0; clip-path: inset(0 100% 0 0) } to { opacity: 1; clip-path: inset(0) } }
@keyframes ha-mic-pop { from { opacity: 0; transform: scale(.6) } }
.ha-mic-bar-in { animation: ha-mic-bar-in .28s cubic-bezier(.2,.8,.2,1) both }
.ha-mic-open { animation: ha-mic-open .32s cubic-bezier(.22,1,.36,1) }
.ha-mic-pop { animation: ha-mic-pop .24s cubic-bezier(.34,1.4,.64,1) }
@keyframes ha-mic-shimmer { from { background-position: 200% 0 } to { background-position: -200% 0 } }
@keyframes ha-mic-spark { 0%,100% { transform: scale(1) rotate(0); opacity: .8 } 50% { transform: scale(1.18) rotate(12deg); opacity: 1 } }
.ha-mic-shimmer { background: linear-gradient(90deg, #a1a1aa 0%, #a1a1aa 35%, #f5f3ff 50%, #a1a1aa 65%, #a1a1aa 100%); background-size: 200% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: ha-mic-shimmer 1.6s linear infinite }
.ha-mic-spark { animation: ha-mic-spark 1.2s ease-in-out infinite }
@media (prefers-reduced-motion: reduce) {
  .ha-mic-open, .ha-mic-pop, .ha-mic-bar-in, .ha-mic-shimmer, .ha-mic-spark { animation: none }
  .ha-mic-shimmer { color: #d4d4d8 }
}
`;

/** The mic button for the reply toolbar. While it listens, VoiceBar takes the toolbar's place. */
export function MicButton({ onStart }: { onStart: () => void }) {
  return (
    <button
      type="button"
      aria-label="Voice typing: talk and it becomes text"
      onClick={onStart}
      className="group relative apple-press h-8 w-8 rounded-full inline-flex items-center justify-center shrink-0 text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors"
    >
      <Mic className="w-4 h-4" />
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full mb-2 right-0 whitespace-nowrap rounded-lg bg-zinc-800 px-2 py-1 text-[11px] text-zinc-100 opacity-0 group-hover:opacity-100 transition-opacity z-50"
      >
        Voice typing
      </span>
    </button>
  );
}

const STEP = 5; // px from bar to bar
const EVERY = 70; // ms per bar

/** One bar every 70 ms, new ones on the right, gliding left. Quiet moments are dots.
 *  The visitors' chat draws the same wave (drawWave in widget.js). */
function SoundWave({ sound }: { sound: React.MutableRefObject<Sound> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const data = new Uint8Array(512);
    const bars: number[] = [];
    let level = 0;
    let last = 0;
    let raf = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w) return;
      if (!last || now - last > 1000) last = now;
      while (now - last >= EVERY) {
        last += EVERY;
        const { analyser, talking, heardUntil } = sound.current;
        let loud = 0;
        if (analyser && analyser.context.state === 'running') {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (const d of data) sum += ((d - 128) / 128) ** 2;
          loud = Math.min(1, Math.max(0, Math.sqrt(sum / data.length) - 0.008) * 6);
        } else if (talking || now < heardUntil) {
          loud = 0.25 + Math.random() * 0.5;
        }
        level += (loud - level) * (loud > level ? 0.7 : 0.4);
        bars.push(level);
        if (bars.length > 400) bars.shift();
      }
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.strokeStyle = getComputedStyle(canvas).color;
      g.lineWidth = 2.5;
      g.lineCap = 'round';
      const slide = still ? 0 : ((now - last) / EVERY) * STEP;
      for (let k = 0; k * STEP < w + STEP; k++) {
        const x = w - 2 - k * STEP - slide + STEP;
        if (x > w - 1.5 || x < 1.5) continue;
        const l = bars[bars.length - 1 - k] ?? 0;
        const half = Math.max(0.01, l * (h / 2 - 2));
        g.globalAlpha = (0.35 + Math.min(0.65, l * 1.6)) * Math.min(1, x / 28); // fades out at the left
        g.beginPath();
        g.moveTo(x, h / 2 - half);
        g.lineTo(x, h / 2 + half);
        g.stroke();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [sound]);
  return <canvas ref={canvasRef} aria-hidden className="ha-mic-open flex-1 min-w-0 w-0 h-8 text-zinc-200" />;
}

/** Takes the toolbar's place while listening: cancel, the sound wave, the time, done. */
export function VoiceBar({
  sound,
  doneClass,
  onStop,
  onCancel,
}: {
  sound: React.MutableRefObject<Sound>;
  doneClass: string;
  onStop: () => void;
  onCancel: () => void;
}) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => {
      const { began } = sound.current;
      setSeconds(began ? Math.floor((Date.now() - began) / 1000) : 0);
    }, 250);
    return () => window.clearInterval(t);
  }, [sound]);
  return (
    <div role="group" aria-label="Listening" className="flex items-center gap-2 pt-2">
      <style>{STYLE}</style>
      <button
        type="button"
        onClick={onCancel}
        aria-label="Cancel voice typing"
        title="Cancel (Esc)"
        className="ha-mic-pop w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors"
      >
        <X className="w-[18px] h-[18px]" />
      </button>
      <SoundWave sound={sound} />
      <span className="text-xs tabular-nums text-zinc-400 shrink-0">
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
      </span>
      <button
        type="button"
        onClick={onStop}
        aria-label="Done, keep the words"
        title="Done (Enter)"
        className={`ha-mic-pop w-[30px] h-[30px] rounded-full flex items-center justify-center shrink-0 shadow-sm active:scale-95 ${doneClass}`}
      >
        <Check className="w-4 h-4 stroke-[2.5]" />
      </button>
    </div>
  );
}
