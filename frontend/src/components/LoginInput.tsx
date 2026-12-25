import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/* A login text box whose letters are animated: each one pops in, deleted ones drop away, and the
   cursor glides. The real <input> stays on top with see-through text, so typing, selecting,
   pasting, password managers and screen readers all work as usual; the letters you see are a copy
   drawn behind it, in the same font at the same places. A hidden password is only ever copied as
   dots. */

const DOT = '•'; // what browsers draw in a password box, so both copies are equally wide

const CSS = `
  .hi-input { caret-color: transparent; -webkit-text-fill-color: transparent; font-kerning: none; font-variant-ligatures: none; }
  .hi-input::selection { background: rgba(69,163,255,.32); }
  .hi-copy { font-kerning: none; font-variant-ligatures: none; }
  /* A password manager's suggestion isn't given to the page until you click, so show the browser's own text. */
  .hi-input:-webkit-autofill { -webkit-text-fill-color: var(--ha-ink) !important; caret-color: var(--ha-ok); transition: background-color 99999s; }
  .hi-input:-webkit-autofill ~ .hi-copy { visibility: hidden; }

  /* Only opacity and transform change here, so the graphics card does the work and nothing is redrawn. */
  .hi-label { color: var(--ha-label); transform-origin: 0 50%; transition: transform .15s cubic-bezier(.2,.8,.2,1), color .15s; will-change: transform; }
  .hi-input:focus ~ .hi-label, .hi-input:not(:placeholder-shown) ~ .hi-label, .hi-input:-webkit-autofill ~ .hi-label { transform: translateY(-24px) scale(.78); }
  .hi-input:focus ~ .hi-label { color: var(--ha-ok); }
  /* Three outlines that fade into each other: a closed one, one with a gap for the name, and the same in blue. */
  .hi-edge { opacity: 0; transition: opacity .15s ease-out; will-change: opacity; border: 1px solid var(--ha-edge); border-radius: 12px; margin: 0; padding: 0 10px; min-width: 0; }
  .hi-edge legend { height: 1px; padding: 0 5px; font-size: 11.7px; line-height: 1px; visibility: hidden; white-space: nowrap; }
  .hi-edge.closed { opacity: 1; }
  .hi-edge.blue { border-color: color-mix(in srgb, var(--ha-ok) 80%, transparent); }
  .hi-input:focus ~ .closed, .hi-input:not(:placeholder-shown) ~ .closed, .hi-input:-webkit-autofill ~ .closed { opacity: 0; }
  .hi-input:not(:placeholder-shown) ~ .gap, .hi-input:-webkit-autofill ~ .gap, .hi-input:focus ~ .blue { opacity: 1; }
  .hi-input:focus ~ .gap { opacity: 0; }

  .hi-char { display: inline-block; white-space: pre; }
  @keyframes hi-letter {
    0% { opacity: 0; transform: translateY(13px) scale(.5) rotate(-8deg); color: var(--ha-ok); text-shadow: 0 0 14px #45a3ff; }
    55% { opacity: 1; transform: translateY(-3px) scale(1.14) rotate(2deg); color: var(--ha-ok-soft); text-shadow: 0 0 12px rgba(69,163,255,.9); }
    100% { transform: none; color: var(--ha-ink); text-shadow: 0 0 0 transparent; }
  }
  @keyframes hi-dot {
    0% { opacity: 0; transform: translateY(-14px) scale(2.4); color: var(--ha-ok); text-shadow: 0 0 14px #45a3ff; }
    50% { opacity: 1; transform: translateY(2px) scale(.8, .7); color: var(--ha-ok); }
    72% { transform: translateY(-3px) scale(1.25); color: var(--ha-ok-soft); }
    100% { transform: none; color: var(--ha-ink); text-shadow: 0 0 0 transparent; }
  }
  @keyframes hi-blink { 0%, 55% { opacity: 1; } 65%, 95% { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) {
    .hi-char, .hi-caret i { animation: none !important; }
    .hi-caret, .hi-label, .hi-edge { transition: none !important; }
  }
`;

interface Props extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'placeholder'> {
  label: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

export default function LoginInput({ label, value, onChange, type = 'text', className = '', style, ...rest }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const [caret, setCaret] = useState<{ x: number; key: number } | null>(null);
  const hidden = type === 'password';

  // Every letter keeps its own id while others come and go, so only new letters animate.
  const nextId = useRef(0);
  const letters = useRef<{ value: string; ids: number[]; fresh: number }>({ value: '', ids: [], fresh: 0 });
  if (letters.current.value !== value) {
    const old = letters.current;
    const { start, end } = changed(old.value, value);
    const added = value.length - start - end;
    letters.current = {
      value,
      ids: [
        ...old.ids.slice(0, start),
        ...Array.from({ length: added }, () => nextId.current++),
        ...old.ids.slice(old.ids.length - end),
      ],
      fresh: start,
    };
  }
  const { ids, fresh } = letters.current;

  // The drawn cursor follows the real one, and the copy scrolls with a long text.
  const follow = useCallback(() => {
    const box = inputRef.current;
    const text = textRef.current;
    if (!box || !text) return;
    // Empty: nothing to measure (asking would make the browser lay the page out twice).
    text.parentElement!.style.transform = box.value ? `translateX(${-box.scrollLeft}px)` : '';
    if (document.activeElement !== box || box.selectionStart !== box.selectionEnd) {
      setCaret(null);
      return;
    }
    const at = box.selectionStart ?? box.value.length;
    const before = text.children[at - 1] as HTMLElement | undefined;
    const x = before ? before.offsetLeft + before.offsetWidth : 0;
    setCaret((c) => (c?.x === x ? c : { x, key: (c?.key ?? 0) + 1 }));
  }, []);
  useLayoutEffect(follow, [follow, value, type]);
  useEffect(() => {
    document.addEventListener('selectionchange', follow);
    return () => document.removeEventListener('selectionchange', follow);
  }, [follow]);

  // Deleted letters: a copy of each falls and fades where it stood.
  const dropDeleted = (next: string) => {
    const text = textRef.current;
    const layer = ghostRef.current;
    if (!text || !layer || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const { start, end } = changed(value, next);
    [...text.children].slice(start, value.length - end).forEach((el, i) => {
      const ghost = el.cloneNode(true) as HTMLElement;
      ghost.style.cssText = `position:absolute;top:0;left:${(el as HTMLElement).offsetLeft}px;animation:none`;
      layer.append(ghost);
      const turn = i % 2 ? 24 : -24;
      ghost.animate(
        [
          { opacity: 1, transform: 'none', color: 'var(--ha-ink)' },
          { opacity: 0, transform: `translateY(16px) rotate(${turn}deg) scale(.6)`, color: 'var(--ha-bad)' },
        ],
        { duration: 240, easing: 'ease-in', fill: 'forwards' },
      ).onfinish = () => ghost.remove();
    });
  };

  return (
    <div className="relative isolate">
      <style>{CSS}</style>
      <input
        {...rest}
        ref={inputRef}
        type={type}
        value={value}
        placeholder=" "
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        aria-label={label}
        onChange={(e) => {
          dropDeleted(e.target.value);
          onChange(e);
        }}
        onScroll={follow}
        onFocus={(e) => {
          rest.onFocus?.(e);
          follow();
        }}
        onBlur={(e) => {
          rest.onBlur?.(e);
          setCaret(null);
        }}
        className={`hi-input relative z-[1] ${className}`}
        style={style}
      />
      <div
        aria-hidden
        className={`hi-copy absolute inset-0 overflow-hidden pointer-events-none ${className}`}
        style={{ border: '1px solid transparent', color: 'var(--ha-ink)' }}
      >
        {/* Only this part is cut off when the text is longer than the box. */}
        <div className="h-full overflow-hidden -my-3 py-3" style={{ height: 'calc(100% + 24px)' }}>
          <div className="relative h-full">
            <div ref={textRef} className="relative whitespace-pre">
              {value.split('').map((_, i) => (
                  <span
                    // Showing or hiding the password plays every letter in again, one after another.
                    key={`${ids[i]}${hidden ? 'h' : 's'}`}
                    className="hi-char"
                    style={{
                      animation: `${hidden ? 'hi-dot .34s' : 'hi-letter .3s'} cubic-bezier(.3,.7,.3,1) ${Math.min(Math.max(0, i - fresh), 14) * 22}ms backwards`,
                    }}
                  >
                    {hidden ? DOT : whole(value, i)}
                  </span>
                ))}
            </div>
            <div ref={ghostRef} className="absolute inset-x-0 top-0" />
            {caret && (
              <span
                className="hi-caret absolute left-0 top-[2px]"
                style={{ transform: `translateX(${caret.x}px)`, transition: 'transform .11s cubic-bezier(.2,.8,.2,1)' }}
              >
                <i
                  key={caret.key}
                  className="block h-[19px] w-[2px] rounded-full"
                  style={{ background: 'var(--ha-ok)', boxShadow: '0 0 8px #45a3ff', animation: 'hi-blink 1.1s linear .3s infinite' }}
                />
              </span>
            )}
          </div>
        </div>
      </div>
      <span
        aria-hidden
        className="hi-label absolute left-4 top-0 flex h-full items-center text-[15px] pointer-events-none z-[2]"
      >
        {label}
      </span>
      <div aria-hidden className="hi-edge closed absolute inset-0 pointer-events-none z-[2]" />
      {['gap', 'blue'].map((kind) => (
        <fieldset key={kind} aria-hidden className={`hi-edge ${kind} absolute inset-0 pointer-events-none z-[2]`}>
          <legend>{label}</legend>
        </fieldset>
      ))}
    </div>
  );
}

/** The letter at `i`. An emoji takes two places: the first draws it, the second stays empty. */
function whole(text: string, i: number): string {
  const code = text.charCodeAt(i);
  if (code >= 0xdc00 && code <= 0xdfff) return '';
  return code >= 0xd800 && code <= 0xdbff ? text.slice(i, i + 2) : text[i];
}

/** How many letters at the start and at the end two texts share. */
function changed(from: string, to: string): { start: number; end: number } {
  const most = Math.min(from.length, to.length);
  let start = 0;
  while (start < most && from[start] === to[start]) start++;
  let end = 0;
  while (end < most - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
  return { start, end };
}
