import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Handle, Position, useNodeConnections, useUpdateNodeInternals } from '@xyflow/react';
import {
  Bell,
  BookOpen,
  Clock,
  GitBranch,
  Hand,
  MessageCircleQuestion,
  MessageSquare,
  StickyNote,
  Tag,
  Ticket,
  UserPen,
  UserPlus,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import { DarkSelect } from './DarkSelect';
import { Switch } from './SettingsUi';

/** Every step an automation can have: its name, colour and icon, wherever it shows. */
export type StepType =
  | 'message' | 'ask' | 'answer' | 'delay' | 'condition' | 'action' | 'contact'
  | 'assign' | 'ticket' | 'note' | 'notify' | 'handoff';

type Data = Record<string, unknown>;

interface StepInfo {
  name: string;
  hint: string;
  Icon: typeof Tag;
  text: string;
  border: string;
  dot: string;
  defaults: Data;
}

const tone = {
  emerald: { text: 'text-emerald-400', border: 'border-emerald-500/70', dot: '!bg-emerald-400' },
  amber: { text: 'text-amber-400', border: 'border-amber-500/70', dot: '!bg-amber-400' },
  cyan: { text: 'text-cyan-400', border: 'border-cyan-500/70', dot: '!bg-cyan-400' },
  purple: { text: 'text-purple-400', border: 'border-purple-500/70', dot: '!bg-purple-400' },
  sky: { text: 'text-sky-400', border: 'border-sky-500/70', dot: '!bg-sky-400' },
  rose: { text: 'text-rose-400', border: 'border-rose-500/70', dot: '!bg-rose-400' },
};

export const STEPS: Record<StepType, StepInfo> = {
  message: { name: 'Send message', hint: 'Text, buttons and quick replies', Icon: MessageSquare, ...tone.emerald, defaults: { text: 'Hi {{first_name}}!', buttons: [], quickReplies: [] } },
  ask: { name: 'Ask a question', hint: 'Wait for the answer and save it', Icon: MessageCircleQuestion, ...tone.emerald, defaults: { text: 'What is your email address?', save: 'email', timeout: 3600 } },
  answer: { name: 'Answer from Knowledge', hint: 'Reply with your saved answers', Icon: BookOpen, ...tone.emerald, defaults: { about: 'start', use_ai: false } },
  delay: { name: 'Wait', hint: 'Minutes, hours or days', Icon: Clock, ...tone.amber, defaults: { seconds: 60 } },
  condition: { name: 'Check', hint: 'Yes or no, then two paths', Icon: GitBranch, ...tone.cyan, defaults: { check: 'tag', tag: '' } },
  action: { name: 'Tag', hint: 'Add or remove a tag', Icon: Tag, ...tone.purple, defaults: { action: 'add_tag', value: '' } },
  contact: { name: 'Update contact', hint: 'Save an email, phone or field', Icon: UserPen, ...tone.purple, defaults: { field: 'email', value: '{{message}}' } },
  assign: { name: 'Assign', hint: 'Give the chat to a person or team', Icon: UserPlus, ...tone.sky, defaults: { assign_to: '', team_id: null } },
  ticket: { name: 'Create ticket', hint: 'Open a support ticket', Icon: Ticket, ...tone.sky, defaults: { subject: '{{question}}', category: 'other' } },
  note: { name: 'Add note', hint: 'Only your team sees it', Icon: StickyNote, ...tone.sky, defaults: { text: '' } },
  notify: { name: 'Notify team', hint: 'Ring the bell for your team', Icon: Bell, ...tone.sky, defaults: { to: 'everyone', text: '' } },
  handoff: { name: 'Hand to human', hint: 'The bot stops, a person replies', Icon: Hand, ...tone.rose, defaults: {} },
};

/** The order and groups in "Add step", the same on computer and phone. */
export const STEP_GROUPS: { title: string; steps: StepType[] }[] = [
  { title: 'Talk', steps: ['message', 'ask', 'answer', 'delay', 'condition'] },
  { title: 'Contact', steps: ['action', 'contact'] },
  { title: 'Team', steps: ['assign', 'ticket', 'note', 'notify', 'handoff'] },
];

export function StepIcon({ type }: { type: StepType }) {
  const { Icon, text } = STEPS[type];
  return <Icon className={`w-[18px] h-[18px] ${text}`} />;
}

/** The dots of a step with two paths, first the one to join a new step to. */
export const TWO_WAYS: Partial<Record<string, { id: string; label: string; good: boolean }[]>> = {
  condition: [{ id: 'yes', label: 'Yes', good: true }, { id: 'no', label: 'No', good: false }],
  ask: [{ id: 'next', label: 'Answered', good: true }, { id: 'no', label: 'No answer', good: false }],
  answer: [{ id: 'next', label: 'Answered', good: true }, { id: 'no', label: 'Not found', good: false }],
};

/** The name of a step already in the flow: what it does, not only its kind. */
export function stepName(type: string | undefined, data: Data): string {
  if (type === 'action') {
    if (data.action === 'set_stage') return 'Set stage'; // only in older automations
    return data.action === 'remove_tag' ? 'Remove tag' : 'Add tag';
  }
  return STEPS[type as StepType]?.name ?? 'Trigger';
}

// --- Triggers ---------------------------------------------------------------------------------

export const TRIGGER_LABELS: Record<string, string> = {
  message_contains: 'Message contains words',
  first_message: 'First message from someone',
  ticket_raised: 'New ticket',
  comment: 'Instagram: comment on a post or reel',
  dm_keyword: 'Instagram: DM with a keyword',
  welcome: 'Instagram: first DM',
  story_reply: 'Instagram: reply to a story',
  story_mention: 'Instagram: story mention',
};
export const CHAT_TRIGGERS = ['message_contains', 'first_message', 'ticket_raised'];
const NEEDS_WORDS = ['message_contains', 'comment', 'dm_keyword'];
const TAKES_WORDS = [...NEEDS_WORDS, 'story_reply'];

const CHANNELS: [string, string][] = [
  ['web', 'Website'],
  ['whatsapp', 'WhatsApp'],
  ['telegram', 'Telegram'],
  ['email', 'Email'],
  ['instagram', 'Instagram'],
];
/** Telegram is not offered for now; an automation that already uses it still shows it. */
const channelChoices = (picked: unknown) =>
  CHANNELS.filter(([id]) => id !== 'telegram' || ((picked as string[]) || []).includes(id));
const channelNames = (ids: unknown) =>
  CHANNELS.filter(([id]) => ((ids as string[]) || []).includes(id)).map(([, label]) => label).join(', ');

// --- Choices for the dropdowns ----------------------------------------------------------------

export interface FlowOptions {
  people: { username: string; name: string }[];
  teams: { id: number; name: string }[];
  tags: string[];
  fields: { id: string; label: string }[];
  categories: string[];
}

let cachedOptions: FlowOptions | null = null; // the cards show names from it too

export function useFlowOptions(): FlowOptions | null {
  const [options, setOptions] = useState<FlowOptions | null>(null);
  useEffect(() => {
    let live = true;
    cachedOptions = null; // another project has other people and tags
    void api('/api/flows/options').then(async (r) => {
      if (!r.ok || !live) return;
      cachedOptions = await r.json();
      setOptions(cachedOptions);
    });
    return () => {
      live = false;
    };
  }, []);
  return options;
}

// --- Cards on the canvas ----------------------------------------------------------------------

export function waitLabel(seconds: number): string {
  const units: [number, string][] = [[86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
  const [size, unit] = units.find(([n]) => seconds >= n && seconds % n === 0) ?? [1, 'second'];
  const n = seconds / size;
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

const CHECKS: [string, string][] = [
  ['tag', 'Has a tag'],
  ['message', 'Last message contains words'],
  ['channel', 'Came from a channel'],
  ['replied', 'Replied to this automation'],
  ['email', 'Email is known'],
  ['phone', 'Phone is known'],
  ['field', 'Contact field'],
  ['assigned', 'Someone has the chat'],
  ['hours', 'Inside working hours'],
];

const CONTACT_FIELDS: [string, string][] = [
  ['first_name', 'Name'],
  ['email', 'Email'],
  ['phone', 'Phone'],
];
const fieldLabel = (id: string) =>
  CONTACT_FIELDS.find(([f]) => f === id)?.[1] ??
  cachedOptions?.fields.find((f) => f.id === id.replace('field:', ''))?.label ??
  'Field';

/** One line on the card: what this step will do. Empty when it isn't filled in yet. */
function summary(type: StepType, d: Data): string {
  const s = (key: string) => String(d[key] ?? '').trim();
  switch (type) {
    case 'delay':
      return waitLabel(Number(d.seconds) || 60);
    case 'action':
      return s('value');
    case 'condition': {
      const check = s('check') || 'tag';
      if (check === 'tag') return s('tag') && `Has tag: ${s('tag')}`;
      if (check === 'message') return s('words') && `Message contains: ${s('words')}`;
      if (check === 'channel') return channelNames(d.channels) && `Came from ${channelNames(d.channels)}`;
      if (check === 'field') {
        if (!s('field')) return '';
        return `${fieldLabel(s('field'))} ${s('value') ? `is ${s('value')}` : 'is filled in'}`;
      }
      return CHECKS.find(([id]) => id === check)?.[1] ?? '';
    }
    case 'ask':
      return s('text');
    case 'answer':
      return d.use_ai ? 'Saved answers, then Gemini' : 'Saved answers only';
    case 'contact':
      return s('value') && `${fieldLabel(s('field'))}: ${s('value')}`;
    case 'assign': {
      const person = cachedOptions?.people.find((p) => p.username === d.assign_to)?.name ?? s('assign_to');
      const team = cachedOptions?.teams.find((t) => t.id === d.team_id)?.name ?? (d.team_id ? 'a team' : '');
      return [person, team].filter(Boolean).join(' · ');
    }
    case 'ticket':
      return s('subject') || 'Support request';
    case 'notify':
      return s('text') || 'Needs your attention';
    case 'handoff':
      return 'The bot stops for 24 hours';
    default:
      return s('text');
  }
}

function Head({ type, name }: { type: StepType; name: string }) {
  const { Icon, text } = STEPS[type];
  return (
    <div className={`flex items-center gap-2 ${text} text-xs font-semibold uppercase`}>
      <Icon className="w-3.5 h-3.5" /> {name}
    </div>
  );
}

function StepCard({ type, data }: { type: StepType; data: Data }) {
  const { border, dot } = STEPS[type];
  const line = summary(type, data);
  return (
    <div className={`bg-[#141416] border-2 ${border} rounded-xl p-3 min-w-[180px] max-w-[260px] shadow-lg`}>
      <Handle type="target" position={Position.Left} className={dot} />
      <Head type={type} name={stepName(type, data)} />
      <div className={`text-xs mt-1 line-clamp-2 break-words ${line ? 'text-zinc-200' : 'text-amber-400'}`}>
        {line || 'Not filled in yet'}
      </div>
      <Handle type="source" position={Position.Right} id="next" className={dot} />
    </div>
  );
}

function TriggerNode({ data }: { data: Data }) {
  const type = String(data.triggerType || 'comment');
  const channels = channelNames(data.channels);
  return (
    <div data-tour="flow-trigger" className="bg-[#141416] border-2 border-zinc-500 rounded-xl p-3 min-w-[210px] max-w-[260px] shadow-lg">
      <div className="flex items-center gap-2 text-zinc-300 text-xs font-semibold uppercase">
        <Zap className="w-3.5 h-3.5" /> Trigger
      </div>
      <div className="text-sm font-medium text-white mt-1">{TRIGGER_LABELS[type] ?? type}</div>
      {TAKES_WORDS.includes(type) && Boolean(data.keyword) && (
        <div className="mt-1 inline-block max-w-full truncate bg-[#262629] text-zinc-200 text-xs px-2 py-0.5 rounded">
          {String(data.keyword) === '*' ? 'Any message' : String(data.keyword)}
        </div>
      )}
      {NEEDS_WORDS.includes(type) && !data.keyword && (
        <div className="text-xs text-amber-400 mt-1">Add the words to look for</div>
      )}
      {CHAT_TRIGGERS.includes(type) && (
        <div className={`text-xs mt-1 ${channels ? 'text-zinc-400' : 'text-amber-400'}`}>{channels || 'Pick a channel'}</div>
      )}
      <Handle type="source" position={Position.Right} id="next" className="!bg-zinc-400" data-tour="flow-dot" />
    </div>
  );
}

export interface FlowButton {
  id: string;
  title: string;
  url?: string;
}
export interface QuickReply {
  id: string;
  title: string;
}

/** The choices of a message that lead somewhere: buttons without a link, and quick replies. */
export function messageChoices(data: Data): { id: string; title: string }[] {
  const buttons = ((data.buttons as FlowButton[]) || []).filter((b) => !b.url);
  return [...buttons, ...((data.quickReplies as QuickReply[]) || [])];
}

function MessageNode({ id, data }: { id: string; data: Data }) {
  const links = ((data.buttons as FlowButton[]) || []).filter((b) => b.url);
  const choices = messageChoices(data);
  // Automations made before each choice had its own dot are joined by one shared dot.
  const shared = useNodeConnections({ id, handleType: 'source', handleId: 'next' }).length > 0;
  const update = useUpdateNodeInternals();
  const ids = choices.map((c) => c.id).join();
  useEffect(() => update(id), [id, ids, shared, update]); // the dots moved
  return (
    <div data-tour="flow-message" className="bg-[#141416] border-2 border-emerald-500/70 rounded-xl p-3 min-w-[230px] max-w-[260px] shadow-lg">
      <Handle type="target" position={Position.Left} className="!bg-emerald-400" />
      <Head type="message" name={STEPS.message.name} />
      <div className="text-xs text-zinc-200 mt-1.5 line-clamp-3 break-words">
        {String(data.text || 'Write your message...')}
      </div>
      {Boolean(data.mediaUrl) && <div className="text-[11px] text-zinc-400 mt-1">+ file</div>}
      {links.length > 0 && (
        <div className="mt-2 space-y-1">
          {links.map((b) => (
            <div key={b.id} className="text-center text-xs bg-[#1c1c1f] border border-[#262629] text-zinc-200 py-1 px-2 truncate rounded">
              {b.title}
            </div>
          ))}
        </div>
      )}
      {choices.length > 0 && (
        <div className="mt-2 -mr-3 space-y-1 max-md:space-y-2">
          {choices.map((c) => (
            <div key={c.id} className="relative pr-3">
              <div className="text-xs text-right bg-emerald-500/10 text-emerald-300 px-2.5 py-1 truncate rounded-full">
                {c.title}
              </div>
              <Handle type="source" position={Position.Right} id={c.id} className="!bg-emerald-400" />
            </div>
          ))}
        </div>
      )}
      {(choices.length === 0 || shared) && (
        <Handle
          type="source"
          position={Position.Right}
          id="next"
          style={choices.length > 0 ? { top: 20 } : undefined}
          className="!bg-emerald-400"
        />
      )}
    </div>
  );
}

/** A step that ends in one of two ways, each with its own dot. */
function TwoWayCard({ type, data }: { type: StepType; data: Data }) {
  const { border, dot } = STEPS[type];
  const line = summary(type, data);
  return (
    <div className={`bg-[#141416] border-2 ${border} rounded-xl p-3 min-w-[190px] max-w-[260px] shadow-lg`}>
      <Handle type="target" position={Position.Left} className={dot} />
      <Head type={type} name={STEPS[type].name} />
      <div className={`text-xs mt-1 line-clamp-2 break-words ${line ? 'text-zinc-200' : 'text-amber-400'}`}>
        {line || 'Not filled in yet'}
      </div>
      <div className="mt-2 -mr-3 space-y-1 max-md:space-y-4 text-xs text-right">
        {TWO_WAYS[type]?.map((way) => (
          <div key={way.id} className={`relative pr-4 ${way.good ? 'text-emerald-400' : 'text-rose-400'}`}>
            {way.label}
            <Handle type="source" position={Position.Right} id={way.id} className={way.good ? '!bg-emerald-400' : '!bg-rose-400'} />
          </div>
        ))}
      </div>
    </div>
  );
}

const card = (type: StepType) =>
  function Card({ data }: { data: Data }) {
    return TWO_WAYS[type] ? <TwoWayCard type={type} data={data} /> : <StepCard type={type} data={data} />;
  };

export const nodeTypes = {
  trigger: TriggerNode,
  message: MessageNode,
  ask: card('ask'),
  answer: card('answer'),
  condition: card('condition'),
  delay: card('delay'),
  action: card('action'),
  contact: card('contact'),
  assign: card('assign'),
  ticket: card('ticket'),
  note: card('note'),
  notify: card('notify'),
  handoff: card('handoff'),
};

// --- The edit panel ---------------------------------------------------------------------------

export const fieldCls =
  'w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white placeholder:text-zinc-500';

export function Labeled({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="text-xs text-zinc-400 mb-1">{label}</div>
      {children}
      {hint && <p className="text-[11px] text-zinc-500 mt-1">{hint}</p>}
    </div>
  );
}

const VARIABLES_HINT = 'You can use {{first_name}}, {{email}}, {{phone}}, {{question}} (what they first asked), {{message}} (their last message), {{ticket}} or a contact field like {{Order ID}}.';

export function VariablesHint() {
  return <p className="text-[11px] text-zinc-500 mt-1">{VARIABLES_HINT}</p>;
}

function Chips({ value, options, onChange }: { value: string[]; options: [string, string][]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map(([id, label]) => {
        const on = value.includes(id);
        return (
          <button
            key={id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== id) : [...value, id])}
            className={`px-3 py-1.5 rounded-full text-xs border transition-colors ${
              on ? 'border-sky-400/50 bg-sky-500/15 text-sky-300 font-medium' : 'border-white/[0.08] text-zinc-400 hover:text-white'
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function TagInput({ value, tags, onChange }: { value: string; tags: string[]; onChange: (v: string) => void }) {
  const typed = value.trim().toLowerCase();
  const shown = tags.filter((t) => t !== value && (tags.includes(value) || t.toLowerCase().includes(typed))).slice(0, 8);
  return (
    <>
      <input value={value} maxLength={48} onChange={(e) => onChange(e.target.value)} placeholder="Pick one below or type a new tag" aria-label="Tag" className={fieldCls} />
      {shown.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mt-2">
          {shown.map((t) => (
            <button key={t} type="button" onClick={() => onChange(t)} className="px-2.5 py-1 rounded-full text-xs bg-white/[0.06] text-zinc-300 hover:text-white">
              {t}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

const WAIT_UNITS: [number, string][] = [[1, 'seconds'], [60, 'minutes'], [3600, 'hours'], [86400, 'days']];

function WaitFields({
  label = 'How long',
  hint,
  seconds,
  minSeconds = 1,
  maxDays,
  onChange,
}: {
  label?: string;
  hint: string;
  seconds: number;
  minSeconds?: number;
  maxDays: number;
  onChange: (s: number) => void;
}) {
  const units = WAIT_UNITS.filter(([n]) => n >= minSeconds);
  const [unit, setUnit] = useState(() => [...units].reverse().find(([n]) => seconds >= n && seconds % n === 0)?.[0] ?? units[0][0]);
  const [amount, setAmount] = useState(String(seconds / unit));
  const save = (a: string, u: number) => {
    setAmount(a);
    setUnit(u);
    if (Number(a) > 0) onChange(Math.min(maxDays * 86400, Math.max(minSeconds, Math.round(Number(a) * u))));
  };
  return (
    <Labeled label={label} hint={hint}>
      <div className="flex gap-2">
        <input type="number" min={1} inputMode="numeric" value={amount} aria-label={label} onChange={(e) => save(e.target.value, unit)} className={`${fieldCls} !w-24`} />
        <DarkSelect size="md" className="flex-1" ariaLabel="Unit" value={String(unit)} onChange={(v) => save(amount, Number(v))} options={units.map(([n, l]) => ({ value: String(n), label: l }))} />
      </div>
    </Labeled>
  );
}

/** Settings of the trigger that aren't Instagram-only (those stay in the editor). */
export function TriggerFields({
  type, keyword, data, onType, onKeyword, onChange,
}: {
  type: string;
  keyword: string;
  data: Data;
  onType: (v: string) => void;
  onKeyword: (v: string) => void;
  onChange: (patch: Data) => void;
}) {
  const picked = (data.channels as string[]) || [];
  const noInstagram = CHAT_TRIGGERS.includes(type) && picked.length > 0 && !picked.includes('instagram');
  const triggers = Object.entries(TRIGGER_LABELS).filter(([value]) => !noInstagram || CHAT_TRIGGERS.includes(value));
  return (
    <div className="space-y-3">
      <Labeled label="Start when">
        <DarkSelect size="md" ariaLabel="Start when" value={type} onChange={onType} options={triggers.map(([value, label]) => ({ value, label }))} />
      </Labeled>
      {TAKES_WORDS.includes(type) && (
        <Labeled label="Words to look for" hint="Separate words with commas. Use * for any message.">
          <input value={keyword} onChange={(e) => onKeyword(e.target.value)} placeholder="e.g. price, cost, plans" aria-label="Words to look for" className={fieldCls} />
        </Labeled>
      )}
      {CHAT_TRIGGERS.includes(type) && (
        <Labeled label="Channels" hint="It runs only on the channels you pick. On Email, newsletters and automatic replies can start it too, so use exact words there.">
          <Chips value={picked} options={channelChoices(picked)} onChange={(channels) => onChange({ channels })} />
          {picked.length === 0 && <p className="mt-1.5 text-xs text-amber-400">Pick at least one channel before you publish.</p>}
        </Labeled>
      )}
      <div className="flex items-center justify-between gap-3 pt-1">
        <div>
          <div className="text-sm text-zinc-200">Run again for the same person</div>
          <p className="text-[11px] text-zinc-500 mt-0.5">Off: each person goes through once.</p>
        </div>
        <Switch checked={Boolean(data.repeat)} onChange={(repeat) => onChange({ repeat })} label="Run again for the same person" />
      </div>
    </div>
  );
}

/** Settings of every step except "Send message" (which has its own, longer panel). */
export function StepFields({ type, data, options, onChange }: { type: StepType; data: Data; options: FlowOptions | null; onChange: (patch: Data) => void }) {
  const s = (key: string) => String(data[key] ?? '');
  const firstId = useRef(options?.fields[0]?.id);
  firstId.current = options?.fields[0]?.id;
  const tags = options?.tags ?? [];

  if (type === 'delay')
    return (
      <WaitFields
        seconds={Number(data.seconds) || 60}
        maxDays={30}
        hint="Up to 30 days. If a teammate takes over the chat meanwhile, the next message isn't sent. Website visitors who left their email get it by email if they don't see it in the chat."
        onChange={(seconds) => onChange({ seconds })}
      />
    );

  if (type === 'ask')
    return (
      <div className="space-y-3">
        <Labeled label="Question">
          <textarea rows={3} value={s('text')} maxLength={1000} onChange={(e) => onChange({ text: e.target.value })} aria-label="Question" className={fieldCls} />
        </Labeled>
        <Labeled label="Save the answer to" hint="Emails, phone numbers and field types are checked. If the answer doesn't fit, they are asked again, 3 tries in all.">
          <DarkSelect
            size="md"
            ariaLabel="Save the answer to"
            value={s('save')}
            onChange={(save) => onChange({ save })}
            options={[
              ...CONTACT_FIELDS.map(([value, label]) => ({ value, label })),
              ...(options?.fields ?? []).map((f) => ({ value: `field:${f.id}`, label: f.label })),
              { value: '', label: "Don't save, any answer is fine" },
            ]}
          />
        </Labeled>
        {s('save') && (
          <Labeled label="If it doesn't fit, say">
            <input value={s('retry')} maxLength={500} onChange={(e) => onChange({ retry: e.target.value })} placeholder="Leave empty for our own wording" aria-label="If it doesn't fit, say" className={fieldCls} />
          </Labeled>
        )}
        <WaitFields
          label="Stop waiting after"
          hint="Then it goes on from the “No answer” dot. Up to 7 days."
          seconds={Number(data.timeout) || 3600}
          minSeconds={60}
          maxDays={7}
          onChange={(timeout) => onChange({ timeout })}
        />
      </div>
    );

  if (type === 'answer')
    return (
      <div className="space-y-3">
        <Labeled label="What to answer">
          <DarkSelect
            size="md"
            ariaLabel="What to answer"
            value={s('about') || 'start'}
            onChange={(about) => onChange({ about })}
            options={[
              { value: 'start', label: 'The message that started this' },
              { value: 'last', label: 'Their last message' },
            ]}
          />
        </Labeled>
        <p className="text-[11px] text-zinc-500">
          Sends the answer you saved in Knowledge when the question clearly matches. If it isn't sure, it shows up to 3 close questions to choose from. This is free and has no limit.
        </p>
        <div className="flex items-center justify-between gap-3 pt-1">
          <div>
            <div className="text-sm text-zinc-200">Use Gemini if no saved answer fits</div>
            <p className="text-[11px] text-zinc-500 mt-0.5">Uses your free Gemini limit, which is small. When it runs out, this step carries on without it.</p>
          </div>
          <Switch checked={Boolean(data.use_ai)} onChange={(use_ai) => onChange({ use_ai })} label="Use Gemini if no saved answer fits" />
        </div>
        <p className="text-[11px] text-zinc-500">
          Join the “Not found” dot to Create ticket or Hand to human. With nothing joined, the chat is marked “Needs reply”.
        </p>
      </div>
    );

  if (type === 'action') {
    if (data.action === 'set_stage')
      return (
        <Labeled label="Stage">
          <input value={s('value')} onChange={(e) => onChange({ value: e.target.value })} aria-label="Stage" className={fieldCls} />
        </Labeled>
      );
    return (
      <div className="space-y-3">
        <Labeled label="What to do">
          <DarkSelect size="md" ariaLabel="What to do" value={s('action') || 'add_tag'} onChange={(action) => onChange({ action })} options={[{ value: 'add_tag', label: 'Add a tag' }, { value: 'remove_tag', label: 'Remove a tag' }]} />
        </Labeled>
        <Labeled label="Tag">
          <TagInput value={s('value')} tags={tags} onChange={(value) => onChange({ value })} />
        </Labeled>
      </div>
    );
  }

  if (type === 'condition') {
    const check = s('check') || 'tag';
    return (
      <div className="space-y-3">
        <Labeled label="Check if">
          <DarkSelect
            size="md"
            ariaLabel="Check if"
            value={check}
            onChange={(v) => onChange(v === 'field' ? { check: v, field: s('field') || firstId.current || '' } : { check: v })}
            options={CHECKS.map(([value, label]) => ({ value, label }))}
          />
        </Labeled>
        {check === 'tag' && (
          <Labeled label="Tag">
            <TagInput value={s('tag')} tags={tags} onChange={(tag) => onChange({ tag })} />
          </Labeled>
        )}
        {check === 'message' && (
          <Labeled label="Words" hint="Separate words with commas. Any one of them is enough.">
            <input value={s('words')} onChange={(e) => onChange({ words: e.target.value })} placeholder="e.g. refund, money back" aria-label="Words" className={fieldCls} />
          </Labeled>
        )}
        {check === 'channel' && (
          <Labeled label="Channels">
            <Chips value={(data.channels as string[]) || []} options={channelChoices(data.channels)} onChange={(channels) => onChange({ channels })} />
          </Labeled>
        )}
        {check === 'field' &&
          (options && options.fields.length === 0 ? (
            <p className="text-xs text-zinc-400">You have no contact fields yet. Add some in Settings.</p>
          ) : (
            <>
              <Labeled label="Field">
                <DarkSelect size="md" ariaLabel="Field" value={s('field')} onChange={(field) => onChange({ field })} options={(options?.fields ?? []).map((f) => ({ value: f.id, label: f.label }))} />
              </Labeled>
              <Labeled label="Is" hint="Leave empty to check that it's filled in.">
                <input value={s('value')} onChange={(e) => onChange({ value: e.target.value })} aria-label="Value" className={fieldCls} />
              </Labeled>
            </>
          ))}
        {check === 'replied' && <p className="text-[11px] text-zinc-500">Yes if they wrote after this automation's last message. Put a Wait before it.</p>}
        {check === 'hours' && <p className="text-[11px] text-zinc-500">Uses the working hours in your ticket settings. Always yes when working hours are off.</p>}
      </div>
    );
  }

  if (type === 'contact')
    return (
      <div className="space-y-3">
        <Labeled label="Save to">
          <DarkSelect
            size="md"
            ariaLabel="Save to"
            value={s('field')}
            onChange={(field) => onChange({ field })}
            options={[
              ...CONTACT_FIELDS.map(([value, label]) => ({ value, label })),
              ...(options?.fields ?? []).map((f) => ({ value: `field:${f.id}`, label: f.label })),
            ]}
          />
        </Labeled>
        <Labeled label="Value" hint="{{message}} is what they last wrote. An email or phone that isn't valid is skipped.">
          <input value={s('value')} onChange={(e) => onChange({ value: e.target.value })} aria-label="Value" className={fieldCls} />
        </Labeled>
      </div>
    );

  if (type === 'assign')
    return (
      <div className="space-y-3">
        <Labeled label="Person">
          <DarkSelect size="md" ariaLabel="Person" value={s('assign_to')} onChange={(assign_to) => onChange({ assign_to })} options={[{ value: '', label: 'Nobody in particular' }, ...(options?.people ?? []).map((p) => ({ value: p.username, label: p.name }))]} />
        </Labeled>
        <Labeled label="Team">
          <DarkSelect size="md" ariaLabel="Team" value={data.team_id ? String(data.team_id) : ''} onChange={(v) => onChange({ team_id: v ? Number(v) : null })} options={[{ value: '', label: 'No team' }, ...(options?.teams ?? []).map((t) => ({ value: String(t.id), label: t.name }))]} />
        </Labeled>
        <p className="text-[11px] text-zinc-500">A chat that already belongs to someone is never taken away.</p>
      </div>
    );

  if (type === 'ticket')
    return (
      <div className="space-y-3">
        <Labeled label="Subject">
          <input value={s('subject')} maxLength={300} onChange={(e) => onChange({ subject: e.target.value })} aria-label="Subject" className={fieldCls} />
          <VariablesHint />
        </Labeled>
        <Labeled label="Category">
          <DarkSelect size="md" ariaLabel="Category" value={s('category') || 'other'} onChange={(category) => onChange({ category })} options={(options?.categories ?? ['other']).map((c) => ({ value: c, label: c[0].toUpperCase() + c.slice(1) }))} />
        </Labeled>
        <p className="text-[11px] text-zinc-500">
          If they already have an open ticket, no second one is made. Send a message after this step with {'{{ticket}}'} to tell them the number.
        </p>
      </div>
    );

  if (type === 'note' || type === 'notify')
    return (
      <div className="space-y-3">
        {type === 'notify' && (
          <Labeled label="Who">
            <DarkSelect
              size="md"
              ariaLabel="Who"
              value={s('to') || 'everyone'}
              onChange={(to) => onChange({ to })}
              options={[
                { value: 'everyone', label: 'Everyone on the project' },
                ...(options?.teams ?? []).map((t) => ({ value: `team:${t.id}`, label: `Team: ${t.name}` })),
                ...(options?.people ?? []).map((p) => ({ value: `user:${p.username}`, label: p.name })),
              ]}
            />
          </Labeled>
        )}
        <Labeled label={type === 'note' ? 'Note' : 'Message in the bell'}>
          <textarea rows={3} value={s('text')} maxLength={type === 'note' ? 2000 : 200} onChange={(e) => onChange({ text: e.target.value })} aria-label="Text" className={fieldCls} />
          <VariablesHint />
        </Labeled>
      </div>
    );

  return (
    <p className="text-sm text-zinc-300">
      The chat is marked “Needs reply” and the bot stays quiet for 24 hours so a person can answer. Steps after this one still run.
    </p>
  );
}
