import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

/* Six boxes for a 6-digit code. Underneath is ONE real input, laid see-through over the boxes, so
   pasting, the phone's "code from Messages/Mail" suggestion, undo and screen readers all just work. */

const SIZE = 6;
const STEP_MS = 38; // pasted digits land one after another
const LAND_MS = 300;
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const digitsIn = (text: string) => text.normalize('NFKC').replace(/\D/g, '');

/** The 6-digit code in some pasted text: "482915", "482 915", "482-915", or a whole email. */
export function findCode(text: string): string | null {
  const plain = text.normalize('NFKC');
  const hit = /(?:^|\D)(\d{6})(?!\d)/.exec(plain) ?? /(?:^|\D)(\d(?:[ \u00a0-]?\d){5})(?![ \u00a0-]?\d)/.exec(plain);
  return hit ? digitsIn(hit[1]) : null;
}

/** Ten letters and digits, maybe with a dash: a backup code, not the 6 digits. */
const isBackupCode = (text: string) => {
  const plain = text.trim().replace(/[\s-]/g, '');
  return /^[a-z0-9]{10}$/i.test(plain) && /[a-z]/i.test(plain);
};

interface Props {
  value: string;
  onChange: (v: string) => void;
  label: string;
  autoFocus?: boolean;
  /** Something was wrong with the code: red boxes, and ready to type again. */
  bad?: boolean;
  busy?: boolean;
  /** Send the form by itself once the last digit is in. */
  autoSend?: boolean;
  /** A backup code was pasted here. */
  onBackupCode?: (code: string) => void;
  /** Where the cursor is, 0 to 6 (the login robot reads along). */
  onMove?: (at: number) => void;
  style?: CSSProperties;
}

export default function CodeBoxes(props: Props) {
  const { value, label, autoFocus, bad = false, style } = props;
  const now = useRef(props);
  now.current = props;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [marked, setMarked] = useState<{ from: number; to: number } | null>(null);
  const moveTo = useRef<number | null>(null);
  // As on the login page: new digits pop in one after another. Each keeps the wait it came with.
  const drawn = useRef({ value: '', waits: [] as number[] });
  if (drawn.current.value !== value) {
    const old = drawn.current;
    const isNew = (i: number) => value[i] !== old.value[i];
    const first = Array.from(value).findIndex((_, i) => isNew(i));
    drawn.current = { value, waits: Array.from(value, (_, i) => (isNew(i) ? (i - first) * STEP_MS : old.waits[i])) };
  }
  const filled = useRef(false);

  // The cursor is always on a box: on a digit that is there, typing replaces it.
  const settle = useCallback(() => {
    const box = inputRef.current;
    if (!box) return;
    if (document.activeElement !== box) return setMarked(null);
    const n = box.value.length;
    let from = box.selectionStart ?? n;
    let to = box.selectionEnd ?? n;
    if (from === to && n > 0) {
      if (from < n) to = from + 1;
      else if (n === SIZE) from = n - 1;
      if (from !== to) box.setSelectionRange(from, to);
    }
    setMarked((m) => (m?.from === from && m.to === to ? m : { from, to }));
    now.current.onMove?.(from);
  }, []);

  const goTo = (at: number) => {
    inputRef.current?.setSelectionRange(at, at);
    settle();
  };

  const send = () => {
    const box = inputRef.current;
    const form = box?.form;
    if (!form || now.current.busy) return;
    const missing = form.querySelector<HTMLInputElement>('input:invalid');
    if (missing) return missing.focus(); // the next code, or a password still to type
    if (now.current.autoSend === false) return;
    if (form.requestSubmit) form.requestSubmit();
    else form.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
  };

  const put = (next: string, at: number) => {
    if (now.current.busy) return;
    moveTo.current = at;
    if (next === now.current.value) {
      goTo(at);
      if (next.length === SIZE) send();
      return;
    }
    filled.current = next.length === SIZE;
    now.current.onChange(next);
  };

  const paste = (text: string) => {
    const code = findCode(text);
    if (code) return put(code, SIZE);
    if (now.current.onBackupCode && isBackupCode(text)) return now.current.onBackupCode(text.trim());
    const part = digitsIn(text);
    const box = inputRef.current;
    if (!box || !part || part.length > SIZE) return; // a phone number or so: not a code
    const from = box.selectionStart ?? value.length;
    const next = (value.slice(0, from) + part + value.slice(box.selectionEnd ?? from)).slice(0, SIZE);
    put(next, Math.min(from + part.length, SIZE));
  };
  const pasteRef = useRef(paste);
  pasteRef.current = paste;

  useLayoutEffect(() => {
    if (moveTo.current === null) return;
    const at = moveTo.current;
    moveTo.current = null;
    if (document.activeElement === inputRef.current) goTo(at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  });
  // Also when it opens, and when a wrong code was wiped: the first box lights up.
  useLayoutEffect(settle, [value, settle]);
  // Digits that go (deleted, replaced, or a wrong code wiped) tip over and fall out of their box.
  const before = useRef(value);
  useLayoutEffect(() => {
    const old = before.current;
    before.current = value;
    if (calm()) return;
    rowRef.current?.querySelectorAll('.code-box').forEach((box, i) => {
      if (!old[i] || old[i] === value[i]) return;
      const ghost = document.createElement('span');
      ghost.className = 'code-ghost';
      ghost.textContent = old[i];
      box.append(ghost);
      ghost.animate(
        [
          { opacity: 1, transform: 'none', color: 'var(--cb-ink)' },
          { opacity: 0, transform: `translateY(18px) rotate(${i % 2 ? 24 : -24}deg) scale(.6)`, color: 'var(--cb-bad)' },
        ],
        { duration: 260, delay: value ? 0 : i * 18, easing: 'ease-in', fill: 'both' },
      ).onfinish = () => ghost.remove();
    });
  }, [value]);
  useEffect(() => {
    if (!filled.current) return;
    filled.current = false;
    // Let the last digit land first.
    const t = window.setTimeout(send, calm() ? 0 : Math.max(...drawn.current.waits) + LAND_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  useEffect(() => {
    if (bad) inputRef.current?.focus();
  }, [bad]);

  // Ctrl+V works without clicking a box first.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const at = e.target instanceof HTMLElement ? e.target : null;
      if (e.defaultPrevented || at?.closest('input, textarea, [contenteditable="true"]')) return;
      const text = e.clipboardData?.getData('text') ?? '';
      if (now.current.value.length === SIZE || !(findCode(text) || (now.current.onBackupCode && isBackupCode(text)))) return;
      e.preventDefault();
      inputRef.current?.focus();
      pasteRef.current(text);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  return (
    <div ref={rowRef} className="code-boxes" data-bad={bad || undefined} style={style}>
      {Array.from({ length: SIZE }, (_, i) => {
        const here = marked !== null && (i === marked.from || (i > marked.from && i < marked.to));
        return (
          <span key={i} aria-hidden className="code-box" data-here={here || undefined}>
            {value[i] ? <span key={value[i]} className="code-digit" style={{ animationDelay: `${drawn.current.waits[i]}ms` }}>{value[i]}</span> : here && <span className="code-caret" />}
          </span>
        );
      })}
      <input
        ref={inputRef}
        value={value}
        aria-label={label}
        aria-invalid={bad || undefined}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        title="6 digits"
        required
        autoFocus={autoFocus}
        spellCheck={false}
        onBeforeInput={(e) => {
          const typed = (e as unknown as { data?: string }).data;
          if (typed && typed.length === 1 && !digitsIn(typed)) e.preventDefault(); // letters: nothing happens
        }}
        onChange={(e) => {
          // Phone keyboards put a copied or suggested code in as if it were typed.
          const typed = (e.nativeEvent as InputEvent).data;
          const whole = typed && typed.length > 1 ? findCode(typed) : findCode(e.target.value);
          if (whole) return put(whole, typed && typed.length > 1 ? SIZE : (e.target.selectionStart ?? SIZE));
          const before = digitsIn(e.target.value.slice(0, e.target.selectionStart ?? undefined)).length;
          put(digitsIn(e.target.value).slice(0, SIZE), Math.min(before, SIZE));
        }}
        onPaste={(e) => {
          e.preventDefault();
          paste(e.clipboardData.getData('text'));
        }}
        onKeyDown={(e) => {
          if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
          const from = e.currentTarget.selectionStart ?? 0;
          const to = e.currentTarget.selectionEnd ?? 0;
          const n = value.length;
          const goal = { ArrowLeft: Math.max(0, from - 1), ArrowRight: Math.min(n, from + 1), Home: 0, End: n }[e.key];
          if (goal !== undefined) {
            e.preventDefault();
            goTo(goal);
          } else if (e.key === 'Backspace' && to - from === 1 && to < n) {
            // In the middle: take this digit away and step back, as in any text.
            e.preventDefault();
            put(value.slice(0, from) + value.slice(to), Math.max(0, from - 1));
          }
        }}
        onClick={(e) => {
          if (e.detail > 1) return; // double click marks everything
          const boxes = rowRef.current?.querySelectorAll('.code-box') ?? [];
          const at = Array.from(boxes).findIndex((b) => e.clientX <= b.getBoundingClientRect().right + 4);
          goTo(Math.min(at < 0 ? SIZE : at, value.length));
        }}
        onDoubleClick={(e) => {
          e.currentTarget.select();
          settle();
        }}
        onSelect={settle}
        onFocus={settle}
        onBlur={() => setMarked(null)}
      />
    </div>
  );
}

/** Under the boxes of an emailed code: send it again (not more than twice a minute). */
export function ResendCode({ onResend, onRestart }: { onResend: () => Promise<boolean>; onRestart: () => void }) {
  const [wait, setWait] = useState(30);
  const [again, setAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (wait <= 0) return;
    const t = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(t);
  }, [wait]);
  const link = 'font-semibold text-zinc-200 hover:text-white';
  return (
    <div className="space-y-2 pt-0.5 text-center text-[13px] text-zinc-400">
      <p role="status">
        {again && wait > 0 ? 'New code sent. ' : 'Didn’t get a code? '}
        {wait > 0 ? (
          <span className="tabular-nums">Resend in {wait}s</span>
        ) : (
          <button
            type="button"
            disabled={busy}
            className={link}
            onClick={async (e) => {
              const boxes = e.currentTarget.form?.querySelector<HTMLInputElement>('.code-boxes input');
              setBusy(true);
              const ok = await onResend();
              setBusy(false);
              setAgain(ok);
              if (ok) setWait(30);
              boxes?.focus();
            }}
          >
            {busy ? 'Sending…' : 'Resend code'}
          </button>
        )}
      </p>
      <button type="button" onClick={onRestart} className="hover:text-white">Start again</button>
    </div>
  );
}
