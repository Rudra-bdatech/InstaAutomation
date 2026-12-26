import { useEffect, useRef, useState } from 'react';
import { EmptyState } from './EmptyState';
import { SlidingPill } from './SlidingPill';
import { DarkSelect } from './DarkSelect';
import {
  MessagesSquare,
  Check,
  FlaskConical,
  MessageSquare,
  Plus,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  Workflow,
} from 'lucide-react';
import { BonePage } from './Skeleton';
import {
  api,
  jsonBody,
  type ChatbotRule,
  type ChatbotTrigger,
  type ProjectDetail,
} from '../api';
import { useLiveReload } from '../live';
import { InfoTip, SectionTitle, Switch } from './SettingsUi';
import { PageTour, TourButton, useTour, type TourStep } from './PageTour';
import { useInboxTeams } from './InboxTeams';
import { SWIPE_ROW } from './swipeRow';
import { ago } from './tickets';

const AUTOMATIONS_TOUR: TourStep[] = [
  {
    title: '“If this, then that” rules for your chats',
    body: 'Each rule watches new customer messages on your website chat and email, and acts the moment one matches, before the AI bot answers. Rules can tag the chat, give it to a teammate or a team, reply instantly, leave a private note or hand the chat to your team. They do not run on Instagram DMs.',
  },
  {
    target: 'examples',
    title: 'Start from an example',
    body: 'Click any example to add a ready-made rule. You can change every part of it before saving. This is the quickest way to show how rules work.',
  },
  {
    target: 'add-rule',
    title: 'Or build your own',
    body: 'Add rule creates a new rule for you to fill in. Give it a name so your team knows what it does.',
  },
  {
    target: 'rules',
    title: 'When… then…',
    body: 'Pick When the rule runs and On which conversations (website chat, email or both): a message contains your keywords (comma-separated; Any word or All words), the first message of a new chat, or when the bot raises a ticket. Then pick what happens: add a tag, assign to a teammate, give it to a team (anyone in it can pick it up), send an instant auto-reply, leave an internal note, or hand off to a human (the bot stops and the chat shows “Needs reply”). Keywords match whole words (plurals count), so “price” won’t match “priceless”. Under each saved rule you can see how often it fired in the last 30 days. Each rule acts once per conversation, never takes a chat from a teammate, and sends no auto-reply while a teammate is chatting. An auto-reply or hand-off means the AI bot will not answer that message.',
  },
  {
    target: 'save',
    title: 'Save to switch rules on',
    body: 'Rules only work after you click Save rules. Use the switch next to a rule’s name to turn it off without deleting it.',
  },
  {
    target: 'test',
    title: 'Try it safely',
    body: 'Type a sample customer message here to see which rules would fire and what would happen. Nothing is sent and no chat changes.',
  },
  {
    title: 'Test it for real',
    body: 'Open your website chat in a private (incognito) window and send a message with your keywords. You should get the auto-reply straight away, and in the Inbox the chat shows the tag, the teammate, the note and “Needs reply”. Send a message without the keywords and the AI bot answers as usual.',
  },
];

/** Ready-made rules the team can add with one click (and edit before saving). */
const EXAMPLE_RULES: { label: string; rule: Omit<ChatbotRule, 'id'> }[] = [
  {
    label: 'Refund requests → team',
    rule: {
      name: 'Refund requests',
      enabled: true,
      trigger: 'message_contains',
      keywords: 'refund, money back, chargeback',
      match_mode: 'any',
      add_tag: 'refund',
      assign_to: '',
      hand_off: true,
      auto_reply: 'Sorry about that! A teammate will look at your refund shortly.',
      internal_note: 'Check the order before refunding.',
    },
  },
  {
    label: 'Upset customers → urgent',
    rule: {
      name: 'Upset customers',
      enabled: true,
      trigger: 'message_contains',
      keywords: 'urgent, complaint, angry, not working, worst',
      match_mode: 'any',
      add_tag: 'urgent',
      assign_to: '',
      hand_off: true,
      auto_reply: '',
      internal_note: 'Customer may be upset: please reply quickly.',
    },
  },
  {
    label: 'Pricing questions → sales tag',
    rule: {
      name: 'Pricing questions',
      enabled: true,
      trigger: 'message_contains',
      keywords: 'price, pricing, cost, discount',
      match_mode: 'any',
      add_tag: 'sales-lead',
      assign_to: '',
      hand_off: false,
      auto_reply: '',
      internal_note: '',
    },
  },
  {
    label: 'Tag every new chat',
    rule: {
      name: 'New chats',
      enabled: true,
      trigger: 'first_message',
      keywords: '',
      match_mode: 'any',
      add_tag: 'new-visitor',
      assign_to: '',
      hand_off: false,
      auto_reply: '',
      internal_note: '',
    },
  },
  {
    label: 'Ticket raised → note',
    rule: {
      name: 'Ticket follow-up',
      enabled: true,
      trigger: 'ticket_raised',
      keywords: '',
      match_mode: 'any',
      add_tag: 'ticket',
      assign_to: '',
      hand_off: false,
      auto_reply: '',
      internal_note: 'The bot raised a ticket for this customer: please follow up.',
    },
  },
];

interface AgentOption {
  username: string;
  display_name?: string;
  role: string;
}

export type AutomationsSection = 'chatbot' | 'instagram';

/** Phone-size switcher between the Automations sections (the sidebar has them on computers). */
export function AutomationsTabs({
  section,
  onChange,
}: {
  section: AutomationsSection;
  onChange: (s: AutomationsSection) => void;
}) {
  const tabs: [AutomationsSection, string, typeof MessageSquare][] = [
    ['chatbot', 'Chatbot', MessageSquare],
    ['instagram', 'Flow builder', Workflow],
  ];
  return (
    <div className="relative md:hidden mb-4 inline-flex items-center gap-1 rounded-full bg-white/[0.04] border border-white/[0.08] p-1">
      <SlidingPill activeKey={section} className="bg-white/[0.14] shadow-sm" />
      {tabs.map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          onClick={() => onChange(id)}
          data-active={section === id}
          className={`relative z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors duration-200 ${
            section === id ? 'text-white' : 'text-zinc-400'
          }`}
        >
          <Icon className="w-3.5 h-3.5" /> {label}
        </button>
      ))}
    </div>
  );
}

const card = 'bg-[#1a1a1d] border border-white/[0.06] rounded-2xl p-5 space-y-4';
const inputCls =
  'w-full rounded-xl bg-white/[0.04] border border-white/[0.08] px-3.5 py-2.5 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/25';
const primaryBtn =
  'apple-press rounded-full bg-white text-zinc-950 font-semibold px-5 py-2 text-sm hover:bg-zinc-200 disabled:opacity-40 disabled:pointer-events-none';
const chipBtn = (active: boolean) =>
  `px-3 py-1.5 rounded-full text-xs border transition-colors ${
    active
      ? 'border-white/25 bg-white/[0.1] text-white font-medium'
      : 'border-white/[0.08] text-zinc-400 hover:text-white'
  }`;

/** Same as the server: whole words only (plurals count), so "price" doesn't match "priceless". */
function hasWord(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?:s|es)?(?![\\p{L}\\p{N}_])`, 'u').test(text);
}

/** "Fired 23 times in the last 30 days · last fired 2h ago", or a hint when it never has. */
function RuleStatsLine({ stat }: { stat?: { fires_30d: number; last_at_ms: number } }) {
  const now = Date.now();
  if (!stat || !stat.last_at_ms) {
    return (
      <p className="text-[11.5px] text-zinc-500">
        Hasn’t fired yet. If it stays at zero, check the keywords match how customers really write.
      </p>
    );
  }
  const n = stat.fires_30d;
  return (
    <p className="text-[11.5px] text-zinc-400">
      <span className="font-medium text-zinc-200">
        Fired {n} {n === 1 ? 'time' : 'times'}
      </span>{' '}
      in the last 30 days · last fired {ago(stat.last_at_ms, now)}
    </p>
  );
}

function newRule(): ChatbotRule {
  return {
    id: Math.random().toString(36).slice(2, 10),
    name: 'Refund escalation',
    enabled: true,
    trigger: 'message_contains',
    keywords: 'refund, cancel',
    match_mode: 'any',
    add_tag: 'refund',
    assign_to: '',
    hand_off: true,
    auto_reply: '',
    internal_note: '',
  };
}

export function ChatbotAutomationsPage({
  projectId,
  section,
  onSectionChange,
}: {
  projectId: number;
  section: AutomationsSection;
  onSectionChange: (s: AutomationsSection) => void;
}) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const { teams } = useInboxTeams(projectId);
  // How often each saved rule fired (last 30 days) and when it last did.
  const [stats, setStats] = useState<Record<string, { fires_30d: number; last_at_ms: number }>>({});
  useEffect(() => {
    let cancelled = false;
    setStats({});
    api(`/api/projects/${projectId}/chatbot-rule-stats`)
      .then((r) => (r.ok ? r.json() : {}))
      .then((data) => {
        if (!cancelled && data && typeof data === 'object') setStats(data as Record<string, { fires_30d: number; last_at_ms: number }>);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  const statsOf = useRef(projectId);
  statsOf.current = projectId;
  useLiveReload(
    () =>
      api(`/api/projects/${projectId}/chatbot-rule-stats`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => data && statsOf.current === projectId && setStats(data))
        .catch(() => undefined),
    { gap: 10_000 },
  );
  const [rules, setRules] = useState<ChatbotRule[]>([]);
  const [saved, setSaved] = useState<'rules' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Live simulator
  const [testTrigger, setTestTrigger] = useState<ChatbotTrigger>('message_contains');
  const [testChannel, setTestChannel] = useState<'web' | 'email'>('web');
  const [testMessage, setTestMessage] = useState('Hi, I want a refund for my last order');
  const tour = useTour('chatbot-automations', project != null);
  const addExample = (rule: Omit<ChatbotRule, 'id'>) =>
    setRules((cur) => [...cur, { ...rule, id: Math.random().toString(36).slice(2, 10) }]);

  useEffect(() => {
    let cancelled = false;
    setProject(null);
    setError(null);
    Promise.all([
      api(`/api/projects/${projectId}`).then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      }),
      api('/api/inbox/team')
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []),
    ])
      .then(([proj, agentList]) => {
        if (cancelled) return;
        if (proj) {
          setProject(proj);
          const ws = proj.widget_settings || {};
          setRules(Array.isArray(ws.chatbot_rules) ? ws.chatbot_rules : []);
        } else {
          setError('Could not load chatbot automation settings.');
        }
        if (Array.isArray(agentList)) setAgents(agentList);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load chatbot automation settings.');
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const saveSettings = async (kind: 'rules') => {
    if (!project) return;
    setError(null);
    const res = await api(`/api/projects/${projectId}`, {
      method: 'PATCH',
      ...jsonBody({
        widget_settings: {
          ...project.widget_settings,
          chatbot_rules: rules,
        },
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(typeof data?.detail === 'string' ? data.detail : 'Could not save settings.');
      return;
    }
    const updated: ProjectDetail = await res.json();
    setProject(updated);
    const ws = updated.widget_settings || {};
    setRules(Array.isArray(ws.chatbot_rules) ? ws.chatbot_rules : []);
    setSaved(kind);
    setTimeout(() => setSaved((cur) => (cur === kind ? null : cur)), 2500);
  };

  const savedRules = Array.isArray(project?.widget_settings?.chatbot_rules)
    ? project.widget_settings.chatbot_rules
    : [];
  const rulesDirty = JSON.stringify(rules) !== JSON.stringify(savedRules);

  const hasAction = (r: ChatbotRule) =>
    Boolean(
      r.add_tag?.trim() ||
        r.assign_to?.trim() ||
        r.assign_team ||
        r.auto_reply?.trim() ||
        r.internal_note?.trim() ||
        r.hand_off,
    );

  const matchedPreview = rules.filter((r) => {
    if (!r.enabled || !hasAction(r) || r.trigger !== testTrigger) return false;
    if ((r.channel ?? 'both') !== 'both' && r.channel !== testChannel) return false;
    if (testTrigger !== 'message_contains') return true;
    const terms = r.keywords
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (!terms.length) return false;
    const lower = testMessage.toLowerCase();
    return r.match_mode === 'all' ? terms.every((t) => hasWord(lower, t)) : terms.some((t) => hasWord(lower, t));
  });

  if (!project) {
    return error ? (
      <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 px-3.5 py-2.5 rounded-xl">
        {error}
      </div>
    ) : (
      <BonePage tiles={0} label="Loading chatbot automations" />
    );
  }

  return (
    <div className="w-full space-y-6">
      <AutomationsTabs section={section} onChange={onSectionChange} />

      <PageTour steps={AUTOMATIONS_TOUR} open={tour.open} onClose={tour.close} />
      <div className="flex md:flex-wrap items-center justify-between gap-2 md:gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="page-title whitespace-nowrap text-white">Chatbot Automations</h2>
            <TourButton compact={tour.seen} onClick={tour.start} />
          </div>
        </div>
        <button
          type="button"
          data-tour="add-rule"
          onClick={() => setRules((cur) => [...cur, newRule()])}
          className="apple-press shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-full bg-white text-zinc-950 font-semibold px-3 md:px-4 py-2 text-xs hover:bg-zinc-200"
        >
          <Plus className="w-3.5 h-3.5" /> Add rule
        </button>
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 px-3.5 py-2.5 rounded-xl">
          {error}
        </div>
      )}

      <SectionTitle
        icon={<Workflow className="w-4 h-4 text-sky-300" />}
        tint="bg-sky-500/15"
        title="Routing & Auto-reply Rules"
        info="Runs the moment a customer sends a message on website chat or email (not Instagram), or when the bot raises a ticket"
      />
      <div className={`flex flex-wrap items-center gap-1.5 ${SWIPE_ROW}`} data-tour="examples">
        <span className="max-md:hidden text-xs text-zinc-500 mr-1">Add an example:</span>
        {EXAMPLE_RULES.map((ex) => (
          <button
            key={ex.label}
            type="button"
            onClick={() => addExample(ex.rule)}
            className="apple-press shrink-0 whitespace-nowrap inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs bg-white/[0.05] border border-white/[0.08] text-zinc-300 hover:text-white hover:bg-white/[0.1]"
          >
            <Plus className="w-3 h-3" /> {ex.label}
          </button>
        ))}
      </div>
      <div className={card} data-tour="rules">
        {rules.length === 0 ? (
          <EmptyState
            small
            icon={MessagesSquare}
            title="No chatbot rules yet"
            text="Pick an example above. Then click Save rules and try it in Test Rules Live below."
          />
        ) : (
          <div className="space-y-4">
            {rules.map((rule, idx) => (
              <div key={rule.id} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <Switch
                      checked={rule.enabled}
                      onChange={(val) =>
                        setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, enabled: val } : r)))
                      }
                      label={`Enable ${rule.name}`}
                    />
                    <input
                      value={rule.name}
                      onChange={(e) =>
                        setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))
                      }
                      placeholder="Rule name"
                      maxLength={80}
                      className="min-w-0 flex-1 rounded-lg bg-white/[0.04] border border-white/[0.08] px-3 py-1.5 text-sm font-medium text-white focus:outline-none focus:border-white/25"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setRules((cur) => cur.filter((_, i) => i !== idx))}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Remove
                  </button>
                </div>
                {savedRules.some((s: ChatbotRule) => s.id === rule.id) && (
                  <RuleStatsLine stat={stats[rule.id]} />
                )}

                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5">When</label>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ['message_contains', 'Message contains keywords'],
                        ['first_message', 'First message in chat'],
                        ['ticket_raised', 'Ticket raised'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() =>
                          setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, trigger: id } : r)))
                        }
                        className={chipBtn(rule.trigger === id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5">
                    <span className="inline-flex items-center gap-1">
                      On
                      <InfoTip text="Which conversations this rule runs on. Useful when wording only fits one, like an auto-reply that says “a teammate will join this chat”." />
                    </span>
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ['both', 'Website chat and email'],
                        ['web', 'Website chat only'],
                        ['email', 'Email only'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() =>
                          setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, channel: id } : r)))
                        }
                        className={chipBtn((rule.channel ?? 'both') === id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {rule.trigger === 'message_contains' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      value={rule.keywords}
                      onChange={(e) =>
                        setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, keywords: e.target.value } : r)))
                      }
                      placeholder="refund, cancel, chargeback"
                      maxLength={240}
                      className={`${inputCls} sm:col-span-2`}
                    />
                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          ['any', 'Any word'],
                          ['all', 'All words'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() =>
                            setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, match_mode: mode } : r)))
                          }
                          className={`${chipBtn(rule.match_mode === mode)} flex-1`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-white/[0.06]">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Add tag (optional)</label>
                    <input
                      value={rule.add_tag}
                      onChange={(e) =>
                        setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, add_tag: e.target.value } : r)))
                      }
                      placeholder="e.g. refund"
                      maxLength={48}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">
                      <span className="inline-flex items-center gap-1">
                        <UserPlus className="w-3 h-3" /> Assign to teammate
                      </span>
                    </label>
                    <DarkSelect
                      size="md"
                      ariaLabel="Assign to"
                      value={rule.assign_to}
                      onChange={(v) =>
                        setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, assign_to: v } : r)))
                      }
                      options={[
                        { value: '', label: 'Do not assign' },
                        ...agents.map((a) => ({
                          value: a.username,
                          label: `${a.display_name || a.username} (${a.role})`,
                        })),
                      ]}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">
                      <span className="inline-flex items-center gap-1">
                        <Users className="w-3 h-3" /> Give to team
                        <InfoTip text="The chat goes to this team, so anyone in it can pick it up, and everyone in the team gets a bell. A chat that already has a team keeps it. Make teams in Settings → General → Teams." />
                      </span>
                    </label>
                    <DarkSelect
                      size="md"
                      ariaLabel="Give to team"
                      value={rule.assign_team ? String(rule.assign_team) : ''}
                      onChange={(v) =>
                        setRules((cur) =>
                          cur.map((r, i) => (i === idx ? { ...r, assign_team: v ? Number(v) : null } : r)),
                        )
                      }
                      options={[
                        { value: '', label: teams.length ? 'No team' : 'No teams yet' },
                        ...teams.map((t) => ({ value: String(t.id), label: t.name })),
                      ]}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Instant auto-reply (optional)</label>
                    <input
                      value={rule.auto_reply}
                      onChange={(e) =>
                        setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, auto_reply: e.target.value } : r)))
                      }
                      placeholder="Sent straight to the visitor"
                      maxLength={500}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Internal note for team (optional)</label>
                    <input
                      value={rule.internal_note}
                      onChange={(e) =>
                        setRules((cur) =>
                          cur.map((r, i) => (i === idx ? { ...r, internal_note: e.target.value } : r)),
                        )
                      }
                      placeholder="Private note shown in Inbox"
                      maxLength={300}
                      className={inputCls}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 pt-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-zinc-300">Hand off to human (pause AI bot)</span>
                    <InfoTip text="Marks the conversation Needs reply and pauses automatic bot replies so your team can take over." />
                  </div>
                  <Switch
                    checked={rule.hand_off}
                    onChange={(val) =>
                      setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, hand_off: val } : r)))
                    }
                    label="Hand off to human"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/[0.06]">
          <button
            data-tour="save"
            disabled={!rulesDirty}
            onClick={() => saveSettings('rules')}
            className={primaryBtn}
          >
            Save rules
          </button>
          {rulesDirty && <span className="text-xs text-amber-300">Unsaved changes: rules only work after saving.</span>}
          {saved === 'rules' && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
              <Check className="w-3.5 h-3.5" /> Saved
            </span>
          )}
        </div>
      </div>

      <SectionTitle
        icon={<FlaskConical className="w-4 h-4 text-violet-300" />}
        tint="bg-violet-500/15"
        title="Test Rules Live"
        info="Type a sample customer message to see which rules would fire and what would happen. Nothing is sent."
      />
      <div className={card} data-tour="test">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-zinc-500 mr-1">Customer writes on</span>
          {(
            [
              ['web', 'Website chat'],
              ['email', 'Email'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setTestChannel(id)} className={chipBtn(testChannel === id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['message_contains', 'Message contains'],
              ['first_message', 'First message'],
              ['ticket_raised', 'Ticket raised'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setTestTrigger(id)} className={chipBtn(testTrigger === id)}>
              {label}
            </button>
          ))}
        </div>
        {testTrigger === 'message_contains' && (
          <input
            value={testMessage}
            onChange={(e) => setTestMessage(e.target.value)}
            placeholder="Type a sample visitor message…"
            className={inputCls}
          />
        )}
        {matchedPreview.length === 0 ? (
          <p className="text-xs text-zinc-500">No enabled rules match this input — the AI bot will answer normally.</p>
        ) : (
          <div className="space-y-1.5">
            {matchedPreview.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.07] px-3 py-2 text-xs text-emerald-200"
              >
                <Sparkles className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                <span className="font-medium">{r.name}</span>
                {r.channel && r.channel !== 'both' && (
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">
                    {r.channel === 'web' ? 'Website only' : 'Email only'}
                  </span>
                )}
                {r.add_tag && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">Tag: {r.add_tag}</span>}
                {r.assign_to && (
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">Assign: @{r.assign_to}</span>
                )}
                {r.assign_team && (
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">
                    Team: {teams.find((t) => t.id === r.assign_team)?.name ?? 'deleted team'}
                  </span>
                )}
                {r.hand_off && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">Hand off</span>}
                {r.auto_reply && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">Auto-reply</span>}
                {r.internal_note && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">Note</span>}
              </div>
            ))}
            {matchedPreview
              .filter((r) => r.auto_reply)
              .map((r) => (
                <p key={`reply-${r.id}`} className="text-xs text-zinc-400">
                  Customer gets instantly: <span className="text-zinc-200">“{r.auto_reply}”</span>
                </p>
              ))}
            <p className="text-xs text-zinc-500">
              {matchedPreview.some((r) => r.auto_reply || r.hand_off)
                ? 'The AI bot will not answer this message.'
                : 'The AI bot will still answer this message as usual.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
