import { useEffect, useState } from 'react';
import {
  Bell,
  Camera,
  Check,
  Clock,
  FlaskConical,
  MessageSquare,
  Plus,
  Sparkles,
  Trash2,
  UserPlus,
  Workflow,
} from 'lucide-react';
import {
  api,
  jsonBody,
  type ChatbotRule,
  type ChatbotTrigger,
  type ProjectDetail,
  type SlaSettings,
} from '../api';
import { InfoTip, SectionTitle, Switch } from './SettingsUi';

interface AgentOption {
  username: string;
  display_name?: string;
  role: string;
}

export type AutomationsSection = 'chatbot' | 'instagram';

const DEFAULT_SLA: SlaSettings = {
  enabled: false,
  minutes: 120,
  add_tag: 'sla-overdue',
  notify_team: true,
};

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
  const [rules, setRules] = useState<ChatbotRule[]>([]);
  const [sla, setSla] = useState<SlaSettings>(DEFAULT_SLA);
  const [saved, setSaved] = useState<'rules' | 'sla' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Live simulator
  const [testTrigger, setTestTrigger] = useState<ChatbotTrigger>('message_contains');
  const [testMessage, setTestMessage] = useState('Hi, I want a refund for my last order');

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
          setSla({
            ...DEFAULT_SLA,
            ...(ws.sla_settings || {}),
          });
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

  const saveSettings = async (kind: 'rules' | 'sla') => {
    if (!project) return;
    setError(null);
    const res = await api(`/api/projects/${projectId}`, {
      method: 'PATCH',
      ...jsonBody({
        widget_settings: {
          ...project.widget_settings,
          ...(kind === 'rules' ? { chatbot_rules: rules } : { sla_settings: sla }),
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
    if (kind === 'rules') setRules(Array.isArray(ws.chatbot_rules) ? ws.chatbot_rules : []);
    if (kind === 'sla') setSla({ ...DEFAULT_SLA, ...(ws.sla_settings || {}) });
    setSaved(kind);
    setTimeout(() => setSaved((cur) => (cur === kind ? null : cur)), 2500);
  };

  const savedRules = Array.isArray(project?.widget_settings?.chatbot_rules)
    ? project.widget_settings.chatbot_rules
    : [];
  const rulesDirty = JSON.stringify(rules) !== JSON.stringify(savedRules);

  const savedSla: SlaSettings = {
    ...DEFAULT_SLA,
    ...(project?.widget_settings?.sla_settings || {}),
  };
  const slaDirty = JSON.stringify(sla) !== JSON.stringify(savedSla);

  const matchedPreview = rules.filter((r) => {
    if (!r.enabled || r.trigger !== testTrigger) return false;
    if (testTrigger !== 'message_contains') return true;
    const terms = r.keywords
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (!terms.length) return false;
    const lower = testMessage.toLowerCase();
    return r.match_mode === 'all' ? terms.every((t) => lower.includes(t)) : terms.some((t) => lower.includes(t));
  });

  if (!project) {
    return error ? (
      <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 px-3.5 py-2.5 rounded-xl">
        {error}
      </div>
    ) : (
      <p className="text-sm text-zinc-500">Loading chatbot automations…</p>
    );
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div className="md:hidden inline-flex items-center gap-1 rounded-full bg-white/[0.04] border border-white/[0.08] p-1">
        <button
          type="button"
          onClick={() => onSectionChange('chatbot')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${
            section === 'chatbot' ? 'bg-white/[0.12] text-white' : 'text-zinc-400'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" /> Chatbot
        </button>
        <button
          type="button"
          onClick={() => onSectionChange('instagram')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${
            section === 'instagram' ? 'bg-white/[0.12] text-white' : 'text-zinc-400'
          }`}
        >
          <Camera className="w-3.5 h-3.5" /> Instagram
        </button>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">Chatbot Automations</h2>
          <p className="text-xs text-zinc-400 mt-1">
            Auto-tag, route to teammates, reply instantly, and trigger SLA alerts on live website chats.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setRules((cur) => [...cur, newRule()])}
          className="apple-press inline-flex items-center gap-1.5 rounded-full bg-white text-zinc-950 font-semibold px-4 py-2 text-xs hover:bg-zinc-200"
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
        info="Runs immediately when a website visitor sends a message or raises a ticket"
      />
      <div className={card}>
        {rules.length === 0 ? (
          <div className="py-6 text-center space-y-2">
            <p className="text-sm text-zinc-300">No chatbot rules yet</p>
            <p className="text-xs text-zinc-500">
              Create rules like “if message mentions refund → tag refund, assign to teammate, and hand off”.
            </p>
          </div>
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

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/[0.06]">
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
                    <select
                      value={rule.assign_to}
                      onChange={(e) =>
                        setRules((cur) => cur.map((r, i) => (i === idx ? { ...r, assign_to: e.target.value } : r)))
                      }
                      className={inputCls}
                    >
                      <option value="" className="bg-[#18181b]">
                        Do not assign
                      </option>
                      {agents.map((a) => (
                        <option key={a.username} value={a.username} className="bg-[#18181b]">
                          {a.display_name || a.username} ({a.role})
                        </option>
                      ))}
                    </select>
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
          <button disabled={!rulesDirty} onClick={() => saveSettings('rules')} className={primaryBtn}>
            Save rules
          </button>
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
        info="Preview which rules will fire before testing in the widget"
      />
      <div className={card}>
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
                {r.add_tag && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">Tag: {r.add_tag}</span>}
                {r.assign_to && (
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">Assign: @{r.assign_to}</span>
                )}
                {r.hand_off && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">Hand off</span>}
                {r.auto_reply && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px]">Auto-reply</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      <SectionTitle
        icon={<Clock className="w-4 h-4 text-amber-300" />}
        tint="bg-amber-500/15"
        title="SLA Unanswered Alerts"
        info="Automatically flag open website chats that have no team reply within your target time"
      />
      <div className={card}>
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium text-white">Enable SLA alerts</div>
            <p className="text-xs text-zinc-400 mt-0.5">
              Checked every minute by the background worker for open website conversations.
            </p>
          </div>
          <Switch
            checked={sla.enabled}
            onChange={(val) => setSla((cur) => ({ ...cur, enabled: val }))}
            label="Enable SLA alerts"
          />
        </div>
        {sla.enabled && (
          <div className="space-y-3 pt-2 border-t border-white/[0.06]">
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">Alert after unanswered for (minutes)</label>
              <div className="flex flex-wrap items-center gap-2">
                {[2, 15, 60, 120, 240].map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => setSla((cur) => ({ ...cur, minutes: mins }))}
                    className={chipBtn(sla.minutes === mins)}
                  >
                    {mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={10080}
                  value={sla.minutes}
                  onChange={(e) => setSla((cur) => ({ ...cur, minutes: Math.max(1, Number(e.target.value) || 1) }))}
                  className="w-24 rounded-xl bg-white/[0.04] border border-white/[0.08] px-3 py-1.5 text-sm text-white"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Tag to apply on breach</label>
                <input
                  value={sla.add_tag}
                  onChange={(e) => setSla((cur) => ({ ...cur, add_tag: e.target.value }))}
                  placeholder="sla-overdue"
                  maxLength={48}
                  className={inputCls}
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-2.5">
                <span className="inline-flex items-center gap-1.5 text-xs text-zinc-300">
                  <Bell className="w-3.5 h-3.5 text-amber-300" /> Add SLA internal note
                </span>
                <Switch
                  checked={sla.notify_team}
                  onChange={(val) => setSla((cur) => ({ ...cur, notify_team: val }))}
                  label="Add SLA internal note"
                />
              </div>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/[0.06]">
          <button disabled={!slaDirty} onClick={() => saveSettings('sla')} className={primaryBtn}>
            Save SLA
          </button>
          {saved === 'sla' && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
              <Check className="w-3.5 h-3.5" /> Saved
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
