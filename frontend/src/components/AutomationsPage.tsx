import { useCallback, useState, type ReactNode } from 'react';
import { ChevronRight, Globe, Mail, Plus, Trash2, Workflow } from 'lucide-react';
import { InstagramGlyph, TelegramGlyph, WhatsAppGlyph } from './brandIcons';
import { ConfirmDialog } from './ConfirmDialog';
import { EmptyState } from './EmptyState';
import { ListBlocks } from './ListBlocks';
import { TemplatePicker } from './TemplatePicker';
import { BoneRows } from './Skeleton';
import { preloadFlow } from '../zoomTransition';
import { PageTour, TourButton, useTour, type TourStep } from './PageTour';

const FLOWS_TOUR: TourStep[] = [
  {
    title: 'Let the app do the repeat work',
    body: 'An automation is a list of steps that runs by itself. For example: someone asks about price, you ask for their email, send the answer, and open a ticket if there is none. You build it once by joining cards, no coding.',
  },
  {
    target: 'flow-channels',
    title: 'Pick a channel',
    body: 'Show only the automations for Instagram, WhatsApp, your website or email. A new automation made while a channel is open is set to that channel. One without a channel yet shows only under All.',
  },
  {
    target: 'flow-new',
    title: 'Create one here',
    body: 'Press New automation and pick a ready-made one, like “Collect email, then answer”, or start empty. It opens in the editor, where a second short tour shows you how to change it.',
  },
  {
    target: 'flow-list',
    title: 'Your automations',
    body: 'A colour logo means it is published and running. A grey logo means it is still a draft or paused, so it does nothing. Runs counts how many people went through it. Click one to open it.',
  },
];

export interface FlowItem {
  id: number;
  name: string;
  trigger_type: string;
  keyword: string | null;
  channels: string[];
  status: string;
  runs: number;
  sends: number;
}

const TRIGGERS: Record<string, string> = {
  message_contains: 'When a message contains certain words',
  first_message: 'When someone writes for the first time',
  ticket_raised: 'When a ticket is raised',
  comment: 'Instagram: when someone comments',
  dm_keyword: 'Instagram: when someone DMs a keyword',
  story_reply: 'Instagram: when someone replies to your story',
  story_mention: 'Instagram: when someone mentions you in a story',
  welcome: 'Instagram: when someone DMs for the first time',
};

/** The logo of the channel an automation runs on, or one for "several channels". */
const LOGOS: Record<string, { icon: ReactNode; tint: string }> = {
  instagram: { icon: <InstagramGlyph className="w-5 h-5" />, tint: 'bg-pink-500/15' },
  whatsapp: { icon: <WhatsAppGlyph className="w-5 h-5" />, tint: 'bg-emerald-500/15' },
  telegram: { icon: <TelegramGlyph className="w-5 h-5" />, tint: 'bg-sky-500/15' },
  web: { icon: <Globe className="w-5 h-5" />, tint: 'bg-sky-500/15 text-sky-300' },
  email: { icon: <Mail className="w-5 h-5" />, tint: 'bg-amber-500/15 text-amber-300' },
};
const SEVERAL = { icon: <Workflow className="w-5 h-5" />, tint: 'bg-violet-500/15 text-violet-300' };
const CHANNEL_NAMES: Record<string, string> = {
  instagram: 'Instagram', whatsapp: 'WhatsApp', telegram: 'Telegram', web: 'Website', email: 'Email',
};

const NOT_LIVE = 'bg-white/[0.06] text-zinc-500 [&>svg]:grayscale [&>svg]:opacity-60 in-data-[theme=dark]:[&>svg]:brightness-200';
const STATUS: Record<string, { label: string; pill: string; text: string }> = {
  published: { label: 'Published', pill: 'bg-emerald-500/15 text-emerald-300', text: 'text-emerald-300' },
  draft: { label: 'Draft', pill: 'bg-white/[0.06] text-zinc-300', text: 'text-zinc-300' },
  paused: { label: 'Paused', pill: 'bg-amber-500/15 text-amber-300', text: 'text-amber-300' },
};

const CHANNEL_TABS: { id: string; label: string; icon?: ReactNode }[] = [
  { id: 'all', label: 'All' },
  { id: 'instagram', label: 'Instagram', icon: <InstagramGlyph className="w-3.5 h-3.5" /> },
  { id: 'whatsapp', label: 'WhatsApp', icon: <WhatsAppGlyph className="w-3.5 h-3.5" /> },
  { id: 'web', label: 'Website', icon: <Globe className="w-3.5 h-3.5" /> },
  { id: 'email', label: 'Email', icon: <Mail className="w-3.5 h-3.5" /> },
];
const TAB_KEY = 'instaflow.flowChannel'; // still on the same tab after closing the editor

/** Step-by-step automations for every channel: one list, the trigger in plain words. */
const flowId = (f: { id: number }) => f.id;

export function AutomationsPage({
  flows,
  loading,
  onCreate,
  onOpen,
  onDelete,
}: {
  flows: FlowItem[];
  /** Not known yet whether there are any. */
  loading: boolean;
  onCreate: (channels: string[], template: { id: string; name: string } | null) => Promise<boolean>;
  onOpen: (id: number) => void;
  onDelete: (flow: FlowItem) => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<FlowItem | null>(null);
  const [tab, setTab] = useState(() => {
    const saved = sessionStorage.getItem(TAB_KEY);
    return CHANNEL_TABS.find((t) => t.id === saved) ?? CHANNEL_TABS[0];
  });
  const [picking, setPicking] = useState(false);
  const closePicker = useCallback(() => setPicking(false), []);
  const tour = useTour('flow-builder', true);
  const shown = tab.id === 'all' ? flows : flows.filter((f) => f.channels.includes(tab.id));
  return (
    <div className="space-y-5">
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete automation?"
        message={pendingDelete ? `“${pendingDelete.name}” will be deleted. This can't be undone.` : undefined}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) onDelete(pendingDelete);
          setPendingDelete(null);
        }}
      />
      {picking && (
        <TemplatePicker
          channel={tab.id === 'all' ? null : tab.id}
          onPick={(template) => onCreate(tab.id === 'all' ? [] : [tab.id], template)}
          onClose={closePicker}
        />
      )}
      <PageTour steps={FLOWS_TOUR} open={tour.open} onClose={tour.close} />
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="page-title whitespace-nowrap text-white">Flow builder</h2>
          <TourButton compact onClick={tour.start} />
        </div>
        <button
          data-tour="flow-new"
          onClick={() => setPicking(true)}
          className="apple-press shrink-0 inline-flex items-center gap-1.5 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm pl-3 pr-3.5 py-1.5 rounded-full"
        >
          <Plus className="w-4 h-4" /> New automation
        </button>
      </header>

      <div role="group" aria-label="Channel" data-tour="flow-channels" className="flex flex-wrap gap-1.5">
        {CHANNEL_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={t.id === tab.id}
            onClick={() => {
              setTab(t);
              sessionStorage.setItem(TAB_KEY, t.id);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 max-md:min-h-9 rounded-full text-xs font-medium border transition-colors ${
              t.id === tab.id
                ? 'bg-white/[0.12] border-white/[0.12] text-white'
                : 'border-white/[0.08] text-zinc-400 hover:text-white'
            }`}
          >
            {t.icon}
            {/* Phones: only the logos, and the name of the chosen one, so it all fits one line. */}
            <span className={t.icon && t.id !== tab.id ? 'max-md:sr-only' : ''}>{t.label}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <BoneRows lead="square" label="Loading automations" />
      ) : shown.length === 0 ? (
        <div data-tour="flow-list">
          <EmptyState
            boxed
            icon={Workflow}
            title={tab.id === 'all' ? 'No automations yet' : `No ${tab.label} automations yet`}
            text="Reply, ask, tag, assign and follow up step by step, on your website, WhatsApp, Instagram and email."
            action={{ label: 'New automation', onClick: () => setPicking(true) }}
          />
        </div>
      ) : (
        <ul data-tour="flow-list" className="flow-list lined arrive bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden">
          <ListBlocks name="flows" items={shown} idOf={flowId} list={tab.id} row={(f) => {
            const logo = (f.channels.length === 1 && LOGOS[f.channels[0]]) || SEVERAL;
            const where = f.channels.map((c) => CHANNEL_NAMES[c] ?? c).join(', ');
            const status = STATUS[f.status] ?? { ...STATUS.draft, label: f.status };
            return (
              <li key={f.id} className="group border-t border-white/[0.05]">
                <div
                  role="button"
                  tabIndex={0}
                  data-zoom-id={`f:${f.id}`}
                  onPointerDown={(e) => e.button === 0 && preloadFlow(f.id)}
                  onClick={() => onOpen(f.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpen(f.id);
                    }
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 text-left cursor-pointer hover:bg-white/[0.04] active:bg-white/[0.06] transition-colors"
                >
                  <span title={where || undefined} className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${f.status === 'published' ? logo.tint : NOT_LIVE}`}>
                    {logo.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-white truncate">
                      <span data-vt="name">{f.name}</span>
                    </span>
                    <span className="block text-xs text-zinc-500 truncate">
                      <span className={`md:hidden font-medium ${status.text}`}>{status.label}</span>
                      <span className="md:hidden"> · </span>
                      {TRIGGERS[f.trigger_type] ?? f.trigger_type}
                      {f.keyword ? ` · keyword “${f.keyword}”` : ''}
                      {f.channels.length === 0 && ' · no channel yet'}
                    </span>
                  </span>
                  <span className="hidden sm:inline text-xs text-zinc-500 tabular-nums shrink-0">
                    {f.runs} {f.runs === 1 ? 'run' : 'runs'}
                  </span>
                  <span className="max-md:hidden shrink-0 w-[5.5rem] flex">
                    <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${status.pill}`}>{status.label}</span>
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPendingDelete(f);
                    }}
                    aria-label={`Delete ${f.name}`}
                    title="Delete"
                    className="p-2 rounded-full text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition-opacity md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                  <ChevronRight className="w-4 h-4 text-zinc-600 group-hover:text-zinc-400 shrink-0" />
                </div>
              </li>
            );
          }} />
        </ul>
      )}
    </div>
  );
}
