import type { ReactNode } from 'react';

// Light Markdown for bot and team messages: paragraphs, bullet and numbered lists, **bold**,
// *italic*, `code`, [links](https://...) and bare https:// URLs. Built from React elements
// (never raw HTML), so message text can't inject markup; links only allow http(s).

const INLINE =
  /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+|\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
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

export function FormattedText({ text }: { text: string }) {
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
          ...renderInline(line, `${k}-${i}`),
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
        {renderInline(item, `${k}-${i}`)}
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
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*(?:[-*•]|\d+[.)]|#{1,6})\s+/gm, '')
    .replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_]/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}
