import { useState, type ReactNode } from 'react';
import { AtSign, ChevronRight, CircleDot, Hand, MessageCircle, MessageSquareText, Plus, Send, Ticket, Trash2, Workflow } from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog';

export interface FlowItem {
  id: number;
  name: string;
  trigger_type: string;
  keyword: string | null;
  status: string;
  runs: number;
  sends: number;
}

const TRIGGERS: Record<string, { label: string; icon: ReactNode; tint: string }> = {
  message_contains: {
    label: 'When a message contains certain words',
    icon: <MessageSquareText className="w-4 h-4" />,
    tint: 'bg-emerald-500/15 text-emerald-300',
  },
  first_message: {
    label: 'When someone writes for the first time',
    icon: <Hand className="w-4 h-4" />,
    tint: 'bg-emerald-500/15 text-emerald-300',
  },
  ticket_raised: {
    label: 'When a ticket is raised',
    icon: <Ticket className="w-4 h-4" />,
    tint: 'bg-sky-500/15 text-sky-300',
  },
  comment: {
    label: 'Instagram: when someone comments',
    icon: <MessageCircle className="w-4 h-4" />,
    tint: 'bg-sky-500/15 text-sky-300',
  },
  dm_keyword: {
    label: 'Instagram: when someone DMs a keyword',
    icon: <Send className="w-4 h-4" />,
    tint: 'bg-violet-500/15 text-violet-300',
  },
  story_reply: {
    label: 'Instagram: when someone replies to your story',
    icon: <CircleDot className="w-4 h-4" />,
    tint: 'bg-pink-500/15 text-pink-300',
  },
  story_mention: {
    label: 'Instagram: when someone mentions you in a story',
    icon: <AtSign className="w-4 h-4" />,
    tint: 'bg-amber-500/15 text-amber-300',
  },
  welcome: {
    label: 'Instagram: when someone DMs for the first time',
    icon: <Hand className="w-4 h-4" />,
    tint: 'bg-emerald-500/15 text-emerald-300',
  },
};

const STATUS: Record<string, { label: string; dot: string }> = {
  published: { label: 'Published', dot: 'bg-emerald-400' },
  draft: { label: 'Draft', dot: 'bg-zinc-500' },
  paused: { label: 'Paused', dot: 'bg-amber-400' },
};

/** Step-by-step automations for every channel: one list, the trigger in plain words. */
export function AutomationsPage({
  flows,
  onCreate,
  onOpen,
  onDelete,
}: {
  flows: FlowItem[];
  onCreate: () => void;
  onOpen: (id: number) => void;
  onDelete: (flow: FlowItem) => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<FlowItem | null>(null);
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
      <header className="flex items-center justify-between gap-3">
        <h2 className="text-2xl font-semibold tracking-[-0.025em] text-white">Flow builder</h2>
        <button
          onClick={onCreate}
          className="apple-press shrink-0 inline-flex items-center gap-1.5 bg-white hover:bg-zinc-200 text-[#0a0a0a] font-medium text-sm pl-3 pr-3.5 py-1.5 rounded-full"
        >
          <Plus className="w-4 h-4" /> New automation
        </button>
      </header>

      {flows.length === 0 ? (
        <div className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] px-5 py-12 text-center">
          <Workflow className="w-6 h-6 text-zinc-600 mx-auto" />
          <div className="text-sm text-zinc-200 mt-2">No automations yet</div>
          <div className="text-xs text-zinc-500 mt-1">
            Reply, ask, tag, assign and follow up step by step, on your website, WhatsApp, email, Instagram and more.
          </div>
        </div>
      ) : (
        <ul className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden">
          {flows.map((f) => {
            const trigger = TRIGGERS[f.trigger_type] ?? {
              label: f.trigger_type,
              icon: <Workflow className="w-4 h-4" />,
              tint: 'bg-white/[0.06] text-zinc-300',
            };
            const status = STATUS[f.status] ?? { label: f.status, dot: 'bg-zinc-500' };
            return (
              <li key={f.id} className="group border-t border-white/[0.05] first:border-t-0">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpen(f.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpen(f.id);
                    }
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 text-left cursor-pointer hover:bg-white/[0.04] active:bg-white/[0.06] transition-colors"
                >
                  <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${trigger.tint}`}>
                    {trigger.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-white truncate">{f.name}</span>
                    <span className="block text-xs text-zinc-500 truncate">
                      <span className="md:hidden text-zinc-300">
                        <span className={`inline-block align-middle w-1.5 h-1.5 mr-1 rounded-full ${status.dot}`} />
                        {status.label} ·{' '}
                      </span>
                      {trigger.label}
                      {f.keyword ? ` · keyword “${f.keyword}”` : ''}
                    </span>
                  </span>
                  <span className="hidden sm:inline text-xs text-zinc-500 tabular-nums shrink-0">
                    {f.runs} {f.runs === 1 ? 'run' : 'runs'}
                  </span>
                  <span className="max-md:hidden inline-flex items-center gap-1.5 text-xs text-zinc-300 shrink-0 w-[5.5rem]">
                    <span className={`w-1.5 h-1.5 rounded-full ${status.dot}`} />
                    {status.label}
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
          })}
        </ul>
      )}
    </div>
  );
}
