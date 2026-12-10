import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FileText, Link2 } from 'lucide-react';

// Light Markdown for bot and team messages: paragraphs, bullet and numbered lists, **bold**,
// *italic*, `code`, [links](https://...) and bare https:// URLs. Built from React elements
// (never raw HTML), so message text can't inject markup; links only allow http(s).

const INLINE =
  /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|\[\d{1,2}\](?!\()|https?:\/\/[^\s<>()]+|\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/g;

/** A help page the bot's answer came from; "[n]" in the text points at it. */
export interface CitedSource {
  n?: number;
  label?: string;
  url?: string;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return 'Help page';
  }
}

/** The small round "1" after a sentence: hover or click shows the page it came from. */
function CiteBadge({ n, source }: { n: number; source: CitedSource }) {
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pinned) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setPinned(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [pinned]);
  const open = hover || pinned;
  const url = source.url && /^https?:\/\//.test(source.url) ? source.url : '';
  const card = (
    <>
      <span className="flex items-center gap-1.5 text-[11.5px] text-zinc-400 min-w-0">
        {url ? <Link2 className="w-3.5 h-3.5 shrink-0" /> : <FileText className="w-3.5 h-3.5 shrink-0" />}
        <span className="truncate">{url ? hostOf(url) : 'Help document'}</span>
      </span>
      <span className="block text-[13px] font-semibold leading-snug text-white">
        {source.label || 'Source'}
      </span>
    </>
  );
  return (
    <span
      ref={ref}
      className="relative inline-block align-[1px] mx-0.5"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        type="button"
        onClick={() => setPinned((p) => !p)}
        aria-label={`Source ${n}: ${source.label || ''}`}
        className={`inline-flex items-center justify-center min-w-[17px] h-[17px] px-1 rounded-full text-[10.5px] font-semibold leading-none transition-colors ${
          open ? 'bg-white text-black' : 'bg-white/15 text-zinc-100 hover:bg-white hover:text-black'
        }`}
      >
        {n}
      </button>
      {open && (
        <span className="absolute z-30 bottom-full -right-2 pb-2 w-max max-w-[260px]">
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-col gap-1 min-w-[160px] px-3 py-2.5 rounded-xl bg-[#111113] border border-white/10 shadow-2xl hover:border-white/25 no-underline"
            >
              {card}
            </a>
          ) : (
            <span className="flex flex-col gap-1 min-w-[160px] px-3 py-2.5 rounded-xl bg-[#111113] border border-white/10 shadow-2xl">
              {card}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function renderInline(text: string, keyPrefix: string, sources?: Map<number, CitedSource>): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const start = match.index ?? 0;
    if (start > last) out.push(text.slice(last, start));
    const key = `${keyPrefix}-${i++}`;
    if (token.startsWith('**')) {
      out.push(<strong key={key} className="font-semibold text-white">{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      out.push(
        <code key={key} className="px-1 py-px rounded bg-black/30 font-mono text-[12px]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (/^\[\d{1,2}\]$/.test(token)) {
      const n = Number(token.slice(1, -1));
      const source = sources?.get(n);
      out.push(source ? <CiteBadge key={key} n={n} source={source} /> : token);
    } else if (token.startsWith('[')) {
      const label = token.slice(1, token.indexOf(']('));
      const href = token.slice(token.indexOf('](') + 2, -1);
      out.push(
        <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="underline text-sky-300 break-words">
          {label}
        </a>,
      );
    } else if (token.startsWith('http')) {
      const href = token.replace(/[.,!?;:]+$/, '');
      out.push(
        <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="underline text-sky-300 break-all">
          {href}
        </a>,
      );
      if (href.length < token.length) out.push(token.slice(href.length));
    } else {
      out.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    last = start + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function FormattedText({ text, sources }: { text: string; sources?: CitedSource[] }) {
  const cited = new Map<number, CitedSource>();
  for (const s of sources ?? []) if (s && typeof s.n === 'number') cited.set(s.n, s);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const k = `p${blocks.length}`;
    blocks.push(
      <p key={k} className="mb-1.5 last:mb-0">
        {paragraph.flatMap((line, i) => [
          ...(i ? [<br key={`${k}-br${i}`} />] : []),
          ...renderInline(line, `${k}-${i}`, cited),
        ])}
      </p>,
    );
    paragraph = [];
  };
  const flushList = () => {
    if (!list) return;
    const k = `l${blocks.length}`;
    const items = list.items.map((item, i) => (
      <li key={`${k}-${i}`} className="my-0.5">
        {renderInline(item, `${k}-${i}`, cited)}
      </li>
    ));
    blocks.push(
      list.ordered ? (
        <ol key={k} className="list-decimal pl-5 mb-1.5 last:mb-0">{items}</ol>
      ) : (
        <ul key={k} className="list-disc pl-5 mb-1.5 last:mb-0">{items}</ul>
      ),
    );
    list = null;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      const ordered = Boolean(numbered);
      if (list && list.ordered !== ordered) flushList();
      if (!list) list = { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]);
    } else if (!line.trim()) {
      flushParagraph();
      flushList();
    } else {
      flushList();
      paragraph.push(line.replace(/^#{1,6}\s+/, ''));
    }
  }
  flushParagraph();
  flushList();
  return <>{blocks}</>;
}

/** Plain one-line text for previews: drops Markdown symbols and joins lines. */
export function plainPreview(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/\s?\[\d{1,2}\](?!\()/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*(?:[-*•]|\d+[.)]|#{1,6})\s+/gm, '')
    .replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_]/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}
