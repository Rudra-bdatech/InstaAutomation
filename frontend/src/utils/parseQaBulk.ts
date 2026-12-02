export interface ParsedQA {
  question: string;
  alt_questions: string[];
  answer: string;
}

const MAX_QUESTION = 500;
const MAX_ALTS = 20;
const MAX_ANSWER = 4000;

function unquote(value: string): string {
  const s = value.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, '\n').trim();
  }
  return s;
}

function finalize(question: string, alts: string[], answer: string): ParsedQA | null {
  const q = question.trim().slice(0, MAX_QUESTION);
  const a = answer.trim().slice(0, MAX_ANSWER);
  if (!q || !a) return null;
  const seen = new Set([q.toLowerCase()]);
  const cleanAlts: string[] = [];
  for (const raw of alts) {
    const alt = raw.trim().slice(0, MAX_QUESTION);
    if (alt && !seen.has(alt.toLowerCase())) {
      seen.add(alt.toLowerCase());
      cleanAlts.push(alt);
      if (cleanAlts.length >= MAX_ALTS) break;
    }
  }
  return { question: q, alt_questions: cleanAlts, answer: a };
}

function parseJsonBulk(raw: string): ParsedQA[] {
  try {
    const data = JSON.parse(raw);
    const list = Array.isArray(data) ? data : Array.isArray(data?.topics) ? data.topics : null;
    if (!list) return [];
    const out: ParsedQA[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const qs = Array.isArray(obj.questions)
        ? obj.questions.map((x) => String(x ?? '').trim()).filter(Boolean)
        : [];
      const primary =
        (typeof obj.question === 'string' && obj.question) ||
        (typeof obj.q === 'string' && obj.q) ||
        (typeof obj.topic === 'string' && obj.topic) ||
        qs[0] ||
        '';
      const alts = Array.isArray(obj.alt_questions)
        ? obj.alt_questions.map((x) => String(x ?? '').trim())
        : qs;
      const answer =
        (typeof obj.answer === 'string' && obj.answer) ||
        (typeof obj.a === 'string' && obj.a) ||
        '';
      const parsed = finalize(primary, alts, answer);
      if (parsed) out.push(parsed);
    }
    return out;
  } catch {
    return [];
  }
}

function parseYamlTopics(raw: string): ParsedQA[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: string[][] = [];
  let current: string[] | null = null;
  let itemIndent = -1;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      if (current) current.push(line);
      continue;
    }
    const match = line.match(/^(\s*)-\s+(id|topic|question|questions|answer)\s*:/);
    if (match) {
      const indent = match[1].length;
      if (itemIndent === -1 || indent <= itemIndent) {
        itemIndent = indent;
        if (current) blocks.push(current);
        current = [line];
        continue;
      }
    }
    if (current) current.push(line);
  }
  if (current) blocks.push(current);

  const out: ParsedQA[] = [];
  for (const block of blocks) {
    let topic = '';
    const questions: string[] = [];
    let answer = '';
    const details: string[] = [];
    const steps: string[] = [];

    let section: 'none' | 'questions' | 'answer' | 'details' | 'steps' = 'none';
    let answerBlockStyle: '>' | '|' | null = null;
    const answerLines: string[] = [];
    let stepTitle = '';
    let stepNum = '';

    const flushStep = () => {
      if (stepTitle) {
        steps.push(stepNum ? `${stepNum}. ${stepTitle}` : stepTitle);
        stepTitle = '';
        stepNum = '';
      }
    };

    for (const rawLine of block) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      // Top-level field inside a topic block (e.g. "    questions:", "  - id:")
      const keyMatch = rawLine.match(/^\s*(?:-\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/);
      const isListItem = /^\s*-\s+/.test(rawLine) && !/^\s*-\s+(id|topic|step)\s*:/.test(rawLine);

      if (keyMatch && !isListItem) {
        const key = keyMatch[1].toLowerCase();
        const val = keyMatch[2].trim();
        if (section === 'steps' && (key === 'step' || key === 'title' || key === 'description')) {
          if (key === 'step') {
            flushStep();
            stepNum = unquote(val);
          } else if (key === 'title') {
            stepTitle = unquote(val);
          } else if (key === 'description') {
            const desc = unquote(val);
            if (stepTitle) {
              stepTitle = `${stepTitle}: ${desc}`;
            } else {
              stepTitle = desc;
            }
          }
          continue;
        }

        flushStep();
        section = 'none';
        answerBlockStyle = null;

        if (key === 'topic' || key === 'question') {
          topic = unquote(val);
        } else if (key === 'questions' || key === 'alt_questions') {
          section = 'questions';
        } else if (key === 'answer') {
          section = 'answer';
          if (val === '>' || val === '>-' || val === '|' || val === '|-') {
            answerBlockStyle = val[0] as '>' | '|';
          } else if (val) {
            answer = unquote(val);
            section = 'none';
          }
        } else if (key === 'details') {
          section = 'details';
        } else if (key === 'steps') {
          section = 'steps';
        }
        continue;
      }

      if (section === 'questions') {
        const item = trimmed.replace(/^-\s+/, '');
        const clean = unquote(item);
        if (clean) questions.push(clean);
      } else if (section === 'answer') {
        if (answerBlockStyle === '|' || answerBlockStyle === '>') {
          answerLines.push(trimmed);
        } else {
          answerLines.push(unquote(trimmed));
        }
      } else if (section === 'details') {
        const item = trimmed.replace(/^-\s+/, '');
        const clean = unquote(item);
        if (clean) details.push(clean);
      } else if (section === 'steps') {
        const stepMatch = trimmed.match(/^-\s*step\s*:\s*(.+)$/i);
        if (stepMatch) {
          flushStep();
          stepNum = unquote(stepMatch[1]);
        } else {
          const item = unquote(trimmed.replace(/^-\s+/, ''));
          if (item) steps.push(item);
        }
      }
    }
    flushStep();

    if (answerLines.length > 0 && !answer) {
      answer =
        answerBlockStyle === '|'
          ? answerLines.join('\n')
          : answerLines.join(' ');
    }

    const extraParts: string[] = [];
    if (details.length > 0) {
      extraParts.push(details.map((d) => `- ${d}`).join('\n'));
    }
    if (steps.length > 0) {
      extraParts.push(steps.join('\n'));
    }
    const fullAnswer = [answer.trim(), ...extraParts].filter(Boolean).join('\n\n');
    const primary = questions[0] || topic;
    const alts = questions.length > 0 ? questions.slice(1) : [];
    const parsed = finalize(primary, alts, fullAnswer);
    if (parsed) out.push(parsed);
  }
  return out;
}

function parseQAFormat(raw: string): ParsedQA[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const out: ParsedQA[] = [];

  let question = '';
  let alts: string[] = [];
  let answerLines: string[] = [];
  let mode: 'none' | 'alts' | 'answer' = 'none';

  const flush = () => {
    const parsed = finalize(question, alts, answerLines.join('\n'));
    if (parsed) out.push(parsed);
    question = '';
    alts = [];
    answerLines = [];
    mode = 'none';
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '---' || trimmed === '===') {
      flush();
      continue;
    }
    const qMatch = trimmed.match(/^(?:Q|Question)\s*:\s*(.+)$/i);
    if (qMatch) {
      if (question) flush();
      question = unquote(qMatch[1]);
      mode = 'none';
      continue;
    }
    const altMatch = trimmed.match(/^(?:Also|Alt|Variants?)\s*:\s*(.*)$/i);
    if (altMatch && question) {
      mode = 'alts';
      const rest = altMatch[1].trim();
      if (rest) {
        const sep = rest.includes('|') ? '|' : rest.includes('·') ? '·' : ',';
        alts.push(...rest.split(sep).map((s) => unquote(s)).filter(Boolean));
      }
      continue;
    }
    const aMatch = trimmed.match(/^(?:A|Answer)\s*:\s*(.*)$/i);
    if (aMatch && question) {
      mode = 'answer';
      if (aMatch[1].trim()) answerLines.push(unquote(aMatch[1]));
      continue;
    }
    if (!question) continue;
    if (mode === 'alts') {
      if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
        alts.push(unquote(trimmed.slice(2)));
      } else if (trimmed) {
        alts.push(unquote(trimmed));
      }
    } else if (mode === 'answer') {
      answerLines.push(line.trimEnd());
    }
  }
  flush();
  return out;
}

/**
 * Parse pasted bulk Q&A text into structured items.
 * Supports JSON arrays, YAML `topics:` files (like help-knowledge-base.txt), and `Q:/Also:/A:` blocks.
 */
export function parseQaBulk(raw: string): ParsedQA[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const fromJson = parseJsonBulk(trimmed);
    if (fromJson.length > 0) return fromJson;
  }
  if (/^\s*(?:topics\s*:|-\s+(?:id|topic|questions)\s*:)/m.test(trimmed)) {
    const fromYaml = parseYamlTopics(trimmed);
    if (fromYaml.length > 0) return fromYaml;
  }
  return parseQAFormat(trimmed);
}
